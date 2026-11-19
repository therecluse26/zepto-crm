import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain script without types
import { WITHOUT_ROWID_TABLES } from "../scripts/without-rowid.mjs";
import { isUuidV7, uuidv7, uuidv7Floor, uuidv7Time } from "../src/shared/id";
import { can, PERMISSIONS, type Permission } from "../src/worker/auth/policy";
import type { Principal, User } from "../src/worker/auth/principal";
import { apiRoutes } from "../src/worker/http/routes";
import { d1Database } from "../src/worker/platform/cloudflare";
import { and, ident, join, sql } from "../src/worker/platform/sql";
import { updateUser } from "../src/worker/services/users";
import { asUser, makeUser, testCtx } from "./helpers";

describe("uuidv7", () => {
  it("makes valid, unique IDs that sort in the order of creation", () => {
    const ids = Array.from({ length: 5000 }, () => uuidv7(1_700_000_000_000));
    expect(ids.every(isUuidV7)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
  it("keeps the time", () => {
    const now = Date.now() + 60_000;
    expect(uuidv7Time(uuidv7(now))).toBe(now);
    expect(uuidv7Floor(now) < uuidv7(now + 1)).toBe(true);
    expect(uuidv7Floor(now) > uuidv7(now - 5)).toBe(false); // the clock of the generator never goes back
  });
  it("rejects other formats", () => {
    for (const bad of [
      "",
      "1",
      "0193A5E2-0000-7000-8000-000000000000",
      "550e8400-e29b-41d4-a716-446655440000",
      5,
      null,
    ]) {
      expect(isUuidV7(bad)).toBe(false);
    }
  });
});

describe("sql tag", () => {
  it("binds every value and never puts it in the text", () => {
    const evil = "'; DROP TABLE people; --";
    const q = sql`SELECT * FROM people WHERE email = ${evil} AND ${and([sql`a = ${1}`, sql`b = ${true}`])}`;
    expect(q.text).toBe("SELECT * FROM people WHERE email = ? AND (a = ? AND b = ?)");
    expect(q.params).toEqual([evil, 1, 1]);
    expect(join([sql`x = ${1}`, sql`y = ${2}`], sql` OR `).text).toBe("x = ? OR y = ?");
  });
  it("accepts only plain identifiers", () => {
    expect(ident("people.sortName").text).toBe("people.sortName");
    for (const bad of ["a b", "a;b", "a'b", "a--", "1a", "a.b.c", ""]) expect(() => ident(bad)).toThrow();
  });
});

describe("schema", () => {
  it("has WITHOUT ROWID on every table in the list", async () => {
    const rows = await d1Database(env.DB).all<{ name: string; sql: string }>(
      sql`SELECT name, sql FROM sqlite_master WHERE type = 'table'`,
    );
    const byName = new Map(rows.map((r) => [r.name, r.sql]));
    for (const table of WITHOUT_ROWID_TABLES as string[]) {
      expect(byName.get(table), table).toMatch(/WITHOUT ROWID/);
    }
    for (const table of ["people", "companies", "deals", "activity"]) {
      expect(byName.get(table), table).not.toMatch(/WITHOUT ROWID/);
    }
  });
});

describe("permissions", () => {
  const user = (role: "admin" | "member", status: "active" | "disabled" = "active"): User => ({
    id: uuidv7(),
    email: "x@example.com",
    name: "X",
    role,
    status,
    createdAt: 0,
    lastSeenDay: null,
  });
  const as = (u: User, scope: "full" | "read" = "full"): Principal => ({
    kind: "user",
    user: u,
    via: "access",
    scope,
  });
  const adminOnly: Permission[] = ["config.write", "users.manage", "integrations.manage", "audit.read"];

  it("gives an admin every permission", () => {
    for (const p of PERMISSIONS) expect(can(as(user("admin")), p), p).toBe(true);
  });
  it("gives a member everything but the admin permissions", () => {
    for (const p of PERMISSIONS) expect(can(as(user("member")), p), p).toBe(!adminOnly.includes(p));
  });
  it("gives a disabled user nothing", () => {
    for (const p of PERMISSIONS) expect(can(as(user("admin", "disabled")), p), p).toBe(false);
  });
  it("limits a read token to read permissions", () => {
    const reader = as(user("admin"), "read");
    expect(can(reader, "records.read")).toBe(true);
    for (const p of [
      "records.write",
      "records.delete",
      "records.import",
      "tasks.write",
      "config.write",
      "users.manage",
      "tokens.self",
    ] as const) {
      expect(can(reader, p), p).toBe(false);
    }
  });

  it("every route has a service with a known permission", () => {
    expect(apiRoutes.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const route of apiRoutes) {
      const key = `${route.method} ${route.path}`;
      expect(seen.has(key), `duplicate route ${key}`).toBe(false);
      seen.add(key);
      expect(PERMISSIONS, key).toContain(route.service.permission);
      expect(route.service.serviceName, key).toBeTruthy();
    }
  });

  it("checks the permission on the server before the service runs", async () => {
    const admin = await testCtx("admin");
    const member = await makeUser("member");
    await expect(updateUser(asUser(admin, member), { id: member.id, role: "admin" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(updateUser(admin, { id: member.id, role: "admin" })).resolves.toMatchObject({
      role: "admin",
    });
  });

  it("keeps one active admin", async () => {
    const admin = await testCtx("admin");
    if (admin.principal.kind !== "user") throw new Error("expected a user");
    await expect(updateUser(admin, { id: admin.principal.user.id, role: "member" })).rejects.toMatchObject({
      code: "conflict",
    });
  });
});
