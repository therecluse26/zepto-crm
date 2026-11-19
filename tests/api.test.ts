import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/worker/http/app";
import { apiRoutes } from "../src/worker/http/routes";
import { MCP_TOOLS } from "../src/worker/mcp/server";
import { listAudit } from "../src/worker/services/audit";
import { createPerson } from "../src/worker/services/people";
import { createTag } from "../src/worker/services/tags";
import { createActivity } from "../src/worker/services/timeline";
import { createPipeline } from "../src/worker/services/pipelines";
import { authenticateToken, createToken, listTokens, revokeToken } from "../src/worker/services/tokens";
import { asUser, cost, fakeClock, fakeExecution, makeUser, testCtx, testDeps } from "./helpers";

const BASE = "https://crm.example.com";

async function setup(scope: "full" | "read" = "full", role: "admin" | "member" = "member") {
  const ctx = await testCtx(role);
  const user = ctx.principal.kind === "user" ? ctx.principal.user : null;
  if (!user) throw new Error("no user");
  const created = await createToken(ctx, { name: "Script", scope });
  const clock = fakeClock();
  const app = createApp(testDeps({ clock }));
  const call = async (method: string, path: string, body?: unknown, token: string | null = created.token) => {
    const execution = fakeExecution();
    const res = await app.fetch(
      new Request(BASE + path, {
        method,
        headers: {
          ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      execution,
    );
    await execution.settle();
    return res;
  };
  return { ctx, user, created, app, call, clock };
}

describe("API tokens", () => {
  it("stores only the hash of a token and shows the token one time", async () => {
    const { ctx, created } = await setup();
    expect(created.token).toMatch(/^crm_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
    const row = await env.DB.prepare("SELECT * FROM api_tokens").first<Record<string, string>>();
    expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
    const secret = created.token.split("_").slice(2).join("_");
    expect(JSON.stringify(row)).not.toContain(secret);
    const listed = await listTokens(ctx, {});
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(listed.items[0]).toMatchObject({ name: "Script", scope: "full", lastUsedDay: null });
    const audit = await env.DB.prepare("SELECT data FROM activity WHERE kind = 'audit.token_created'").first<{
      data: string;
    }>();
    expect(audit?.data).not.toContain(secret);
  });

  it("refuses a missing, changed, unknown or badly formed token with the same answer", async () => {
    const { call, created, ctx } = await setup();
    expect((await call("GET", "/ext/api/v1/me")).status).toBe(200);

    const last = created.token.slice(-1) === "A" ? "B" : "A";
    const other = await createToken(ctx, { name: "Other" });
    const cases: (string | null)[] = [
      null,
      "",
      "crm_abc",
      created.token.slice(0, -1) + last,
      // The ID of one token with the secret of another token.
      created.token.split("_").slice(0, 2).join("_") + "_" + other.token.split("_").slice(2).join("_"),
      created.token.replace(/^crm_[0-9a-f]{8}/, "crm_00000000"),
      created.token.toUpperCase(),
    ];
    for (const token of cases) {
      const res = await call("GET", "/ext/api/v1/me", undefined, token);
      expect(res.status, String(token)).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
      const body = await res.json<{ error: { code: string; message: string } }>();
      expect(body.error.code).toBe("unauthenticated");
      expect(body.error.message).toBe(token ? "The API token is not valid" : "An API token is required");
    }
  });

  it("reads no row for a token with a wrong format and one row for a token", async () => {
    const { ctx, created } = await setup();
    const none = await cost(ctx, () =>
      authenticateToken(ctx.db, ctx.clock, "Bearer not-a-token").catch(() => undefined),
    );
    expect(none).toEqual({ read: 0, written: 0 });
    const one = await cost(ctx, () => authenticateToken(ctx.db, ctx.clock, `Bearer ${created.token}`));
    expect(one.read).toBeLessThanOrEqual(2);
    expect(one.written).toBe(0);
  });

  it("stops a revoked token at once", async () => {
    const { ctx, call, created } = await setup();
    expect((await call("GET", "/ext/api/v1/people")).status).toBe(200);
    await revokeToken(ctx, { id: created.id });
    expect((await call("GET", "/ext/api/v1/people")).status).toBe(401);
    expect((await listTokens(ctx, {})).items).toHaveLength(0);
    await expect(revokeToken(ctx, { id: created.id })).rejects.toMatchObject({ code: "not_found" });
  });

  it("stops the tokens of a disabled user", async () => {
    const { call, user } = await setup();
    await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(user.id).run();
    expect((await call("GET", "/ext/api/v1/me")).status).toBe(401);
  });

  it("lets a read token read and not write", async () => {
    const { call } = await setup("read");
    expect((await call("GET", "/ext/api/v1/people")).status).toBe(200);
    expect((await call("GET", "/ext/api/v1/search?q=ada")).status).toBe(200);
    const res = await call("POST", "/ext/api/v1/people", { firstName: "Ada" });
    expect(res.status).toBe(403);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM people").first()).toEqual({ n: 0 });
  });

  it("gives a token the role of its user: a member token cannot do admin work", async () => {
    const member = await setup("full", "member");
    expect((await member.call("POST", "/ext/api/v1/webhooks", { url: "https://a.example/x" })).status).toBe(
      403,
    );
    expect((await member.call("POST", "/ext/api/v1/pipelines", { name: "New" })).status).toBe(403);
    const admin = await setup("full", "admin");
    expect((await admin.call("POST", "/ext/api/v1/webhooks", { url: "https://a.example/x" })).status).toBe(
      201,
    );
  });

  it("does not let a token manage tokens", async () => {
    const { call, created } = await setup("full", "admin");
    expect((await call("GET", "/ext/api/v1/tokens")).status).toBe(403);
    expect((await call("POST", "/ext/api/v1/tokens", { name: "More" })).status).toBe(403);
    expect((await call("DELETE", `/ext/api/v1/tokens/${created.id}`)).status).toBe(403);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens").first()).toEqual({ n: 1 });
  });

  it("lets a member revoke only own tokens, and an admin all tokens", async () => {
    const { ctx, created } = await setup();
    const other = asUser(ctx, await makeUser("member"));
    await expect(revokeToken(other, { id: created.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(listTokens(other, { all: "true" })).rejects.toMatchObject({ code: "forbidden" });
    expect((await listTokens(other, {})).items).toHaveLength(0);
    const admin = asUser(ctx, await makeUser("admin"));
    expect((await listTokens(admin, { all: "true" })).items).toHaveLength(1);
    await expect(revokeToken(admin, { id: created.id })).resolves.toEqual({ ok: true });
  });

  it("limits the tokens of one user", async () => {
    const { ctx } = await setup();
    for (let i = 1; i < 10; i++) await createToken(ctx, { name: `Token ${i}` });
    await expect(createToken(ctx, { name: "Too many" })).rejects.toMatchObject({ code: "conflict" });
  });

  it("writes the day of the last use one time for each day", async () => {
    const { ctx, call, clock } = await setup();
    const writes = async () => {
      const before = ctx.db.meter.rowsWritten;
      const row = await env.DB.prepare("SELECT lastUsedDay FROM api_tokens").first<{ lastUsedDay: string }>();
      return { day: row?.lastUsedDay, before };
    };
    await call("GET", "/ext/api/v1/me");
    const first = await writes();
    expect(first.day).toBe(new Date(clock.now()).toISOString().slice(0, 10));
    const changes = async () => {
      const res = await env.DB.prepare("UPDATE api_tokens SET name = name WHERE lastUsedDay IS NOT ?")
        .bind(new Date(clock.now()).toISOString().slice(0, 10))
        .run();
      return res.meta.changes;
    };
    await call("GET", "/ext/api/v1/me");
    expect(await changes()).toBe(0);
    clock.advance(24 * 3_600_000);
    expect(await changes()).toBe(1);
    await call("GET", "/ext/api/v1/me");
    expect(await changes()).toBe(0);
  });
});

describe("REST API with a token", () => {
  it("serves every route of the browser API under /ext/api/v1, with the same rules", async () => {
    const { call, user } = await setup();
    const created = await call("POST", "/ext/api/v1/people", {
      firstName: "Grace",
      email: "grace@x.example",
    });
    expect(created.status).toBe(201);
    const person = await created.json<{ id: string; ownerId: string }>();
    expect(person.ownerId).toBe(user.id);

    const dup = await call("POST", "/ext/api/v1/people", { firstName: "G", email: "grace@x.example" });
    expect(dup.status).toBe(409);
    const bad = await call("POST", "/ext/api/v1/people", { email: "not an address" });
    expect(bad.status).toBe(422);
    expect((await bad.json<{ error: { code: string } }>()).error.code).toBe("validation_failed");

    const patched = await call("PATCH", `/ext/api/v1/people/${person.id}`, { title: "Rear Admiral" });
    expect(await patched.json()).toMatchObject({ title: "Rear Admiral" });
    // The timeline shows the user of the token as the author.
    const row = await env.DB.prepare("SELECT actorId FROM activity WHERE kind = 'created'").first();
    expect(row).toEqual({ actorId: user.id });
    const list = await call("GET", "/ext/api/v1/people?limit=10");
    expect((await list.json<{ items: unknown[] }>()).items).toHaveLength(1);
    expect((await call("DELETE", `/ext/api/v1/people/${person.id}`)).status).toBe(200);
    expect((await call("GET", `/ext/api/v1/people/${person.id}`)).status).toBe(404);
    expect((await call("GET", "/ext/api/v1/nothing")).status).toBe(404);
  });

  it("needs no Origin header, and a browser cookie alone gives nothing", async () => {
    const { call, app } = await setup();
    expect((await call("POST", "/ext/api/v1/people", { firstName: "NoOrigin" })).status).toBe(201);
    const res = await app.fetch(
      new Request(`${BASE}/ext/api/v1/people`, { headers: { Cookie: "CF_Authorization=abc" } }),
      env,
      fakeExecution(),
    );
    expect(res.status).toBe(401);
    // The browser API does not accept a token.
    const browser = await call("GET", "/api/me");
    expect(browser.status).toBe(401);
  });

  it("has a permission and a summary for every route", () => {
    for (const route of apiRoutes) {
      expect(route.service.permission, route.path).toBeTruthy();
      expect(route.service.summary.length, route.path).toBeGreaterThan(10);
    }
  });
});

describe("MCP server", () => {
  async function connect(scope: "full" | "read" = "full", token?: string) {
    const base = await setup(scope);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/ext/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token ?? base.created.token}` } },
      fetch: async (input, init) => {
        const execution = fakeExecution();
        const res = await base.app.fetch(new Request(input, init), env, execution);
        await execution.settle();
        return res;
      },
    });
    return { ...base, client, transport };
  }
  const text = (result: unknown) =>
    JSON.parse((result as { content: { text: string }[] }).content[0]?.text ?? "null") as Record<
      string,
      never
    >;

  it("lists the tools with an input schema", async () => {
    const { client, transport } = await connect();
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(MCP_TOOLS.map((tool) => tool.name).sort());
    const search = tools.find((tool) => tool.name === "search");
    expect(search?.inputSchema).toMatchObject({ type: "object", required: ["query"] });
    expect(search?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "create_person")?.annotations?.readOnlyHint).toBe(false);
    await client.close();
  });

  it("creates, finds, reads and changes records through tools", async () => {
    const { client, transport, user, ctx } = await connect();
    await createPipeline(asUser(ctx, await makeUser("admin")), {
      name: "Sales",
      stages: [{ name: "Lead" }, { name: "Proposal" }],
    });
    await client.connect(transport);
    const company = text(await client.callTool({ name: "create_company", arguments: { name: "Navy Yard" } }));
    const person = text(
      await client.callTool({
        name: "create_person",
        arguments: {
          firstName: "Grace",
          lastName: "Hopper",
          email: "grace@navy.example",
          companyId: company.id,
        },
      }),
    );
    expect(person).toMatchObject({ name: "Grace Hopper", ownerId: user.id, companyId: company.id });

    const pipelines = text(await client.callTool({ name: "list_pipelines", arguments: {} })) as unknown as {
      pipelines: { id: string; stages: { id: string }[] }[];
      me: string;
    };
    expect(pipelines.me).toBe(user.id);
    const pipeline = pipelines.pipelines[0];
    const deal = text(
      await client.callTool({
        name: "create_deal",
        arguments: {
          name: "Compiler licence",
          value: 150000,
          personIds: [person.id],
          pipelineId: pipeline?.id,
        },
      }),
    );
    expect(deal).toMatchObject({ name: "Compiler licence", value: 150000, status: "open" });
    const won = text(
      await client.callTool({
        name: "update_deal",
        arguments: { id: deal.id, status: "won", outcomeReason: "Price" },
      }),
    );
    expect(won).toMatchObject({ status: "won", outcomeReason: "Price" });

    await client.callTool({
      name: "add_note",
      arguments: { type: "person", recordId: person.id, body: "Met at the conference." },
    });
    const task = text(
      await client.callTool({
        name: "create_task",
        arguments: { title: "Send the offer", dueDate: "2026-12-01", type: "person", recordId: person.id },
      }),
    );
    const tasks = text(
      await client.callTool({ name: "list_tasks", arguments: { type: "person", recordId: person.id } }),
    );
    expect((tasks as unknown as { items: unknown[] }).items).toHaveLength(1);
    const done = text(await client.callTool({ name: "update_task", arguments: { id: task.id, done: true } }));
    expect((done as unknown as { doneAt: number | null }).doneAt).not.toBeNull();

    const hits = text(
      await client.callTool({ name: "search", arguments: { query: "hopper", types: ["person"] } }),
    );
    expect((hits as unknown as { hits: { id: string }[] }).hits.map((hit) => hit.id)).toEqual([person.id]);
    const full = text(
      await client.callTool({ name: "get_record", arguments: { type: "person", id: person.id } }),
    );
    expect(full).toMatchObject({ record: { id: person.id, email: "grace@navy.example" } });
    const kinds = (full as unknown as { timeline: { kind: string; body: string | null }[] }).timeline;
    expect(kinds.find((entry) => entry.kind === "note")?.body).toBe("Met at the conference.");
    await client.close();
  });

  it("gives the reason of an error to the model and writes nothing", async () => {
    const { client, transport, ctx } = await connect();
    await client.connect(transport);
    await createPerson(ctx, { firstName: "Grace", email: "grace@navy.example" });
    const dup = await client.callTool({
      name: "create_person",
      arguments: { firstName: "Grace", email: "grace@navy.example" },
    });
    expect(dup.isError).toBe(true);
    expect(text(dup)).toMatchObject({ error: { code: "conflict" } });
    const missing = await client.callTool({
      name: "get_record",
      arguments: { type: "deal", id: "0193a5e2-0000-7000-8000-000000000000" },
    });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toMatchObject({ error: { code: "not_found" } });
    const invalid = await client.callTool({
      name: "update_task",
      arguments: { id: "not-an-id", done: true },
    });
    expect(invalid.isError).toBe(true);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM people").first()).toEqual({ n: 1 });
    await client.close();
  });

  it("lets a read token call read tools only", async () => {
    const { client, transport } = await connect("read");
    await client.connect(transport);
    const ok = await client.callTool({ name: "search", arguments: { query: "grace" } });
    expect(ok.isError).toBeFalsy();
    const refused = await client.callTool({ name: "create_person", arguments: { firstName: "Grace" } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatchObject({ error: { code: "forbidden" } });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM people").first()).toEqual({ n: 0 });
    await client.close();
  });

  it("refuses a request without a valid token before the MCP code runs", async () => {
    const { app } = await setup();
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    for (const headers of [{}, { Authorization: "Bearer crm_wrong" }] as Record<string, string>[]) {
      const res = await app.fetch(
        new Request(`${BASE}/ext/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            ...headers,
          },
          body,
        }),
        env,
        fakeExecution(),
      );
      expect(res.status).toBe(401);
    }
    const { created } = await setup();
    const get = await app.fetch(
      new Request(`${BASE}/ext/mcp`, { headers: { Authorization: `Bearer ${created.token}` } }),
      env,
      fakeExecution(),
    );
    expect(get.status).toBe(405);
  });
});

describe("audit log", () => {
  it("lists every change, newest first, for an admin only", async () => {
    const ctx = await testCtx("admin");
    const person = await createPerson(ctx, { firstName: "Grace", lastName: "Hopper" });
    await createActivity(ctx, {
      kind: "note",
      entity: "person",
      recordId: person.id,
      body: "A private note.",
    });
    await createTag(ctx, { name: "VIP", color: "blue" });
    await createToken(ctx, { name: "Script" });

    const all = await listAudit(ctx, {});
    expect(all.items.map((item) => item.kind)).toEqual([
      "audit.token_created",
      "audit.tag_created",
      "note",
      "created",
    ]);
    expect(all.nextCursor).toBeNull();
    expect(all.items[0]?.title).toBe("API token created: Script");
    expect(all.items[2]).toMatchObject({ personId: person.id, personName: "Grace Hopper", body: null });
    // The text of a note and the secret of a token are not in the log.
    expect(JSON.stringify(all)).not.toContain("A private note.");
    expect(JSON.stringify(all)).not.toContain("crm_");

    const member = asUser(ctx, await makeUser("member"));
    await expect(listAudit(member, {})).rejects.toMatchObject({ code: "forbidden" });
  });

  it("reads one page at a time", async () => {
    const ctx = await testCtx("admin");
    for (let i = 0; i < 5; i++) await createPerson(ctx, { firstName: `P${i}` });
    const first = await listAudit(ctx, { limit: 2 });
    expect(first.items).toHaveLength(2);
    const second = await listAudit(ctx, { limit: 2, cursor: first.nextCursor ?? undefined });
    const third = await listAudit(ctx, { limit: 2, cursor: second.nextCursor ?? undefined });
    const names = [...first.items, ...second.items, ...third.items].map((item) => item.personName?.trim());
    expect(names).toEqual(["P4", "P3", "P2", "P1", "P0"]);
    expect(third.nextCursor).toBeNull();
    // A page of 2 entries reads 3 rows of the log and one person for each row.
    const used = await cost(ctx, () => listAudit(ctx, { limit: 2 }));
    expect(used.read).toBeLessThanOrEqual(6);
    expect(used.written).toBe(0);
  });

  it("is a route for an admin and not for a member", async () => {
    const admin = await setup("read", "admin");
    expect((await admin.call("GET", "/ext/api/v1/audit")).status).toBe(200);
    const member = await setup("full", "member");
    expect((await member.call("GET", "/ext/api/v1/audit")).status).toBe(403);
  });
});
