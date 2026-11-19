import { z } from "zod";
import { uuidv7 } from "../../shared/id";
import type { User } from "../auth/principal";
import { utcDay } from "../context";
import type { AppConfig } from "../env";
import { badRequest, conflict, forbidden, notFound } from "../errors";
import type { Clock, Database } from "../platform/ports";
import { sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { defineService } from "./service";

const USER_COLUMNS = sql`id, email, name, role, status, createdAt, lastSeenDay`;

/**
 * Finds the account of an address that passed sign-in, or makes it.
 * The role is decided inside one INSERT statement, so two first sign-ins at the same time cannot both
 * become admin through the "first user" rule.
 */
export async function resolveUser(
  db: Database,
  clock: Clock,
  config: AppConfig,
  email: string,
  name: string | null,
): Promise<User> {
  const found = await db.first<User>(sql`SELECT ${USER_COLUMNS} FROM users WHERE email = ${email}`);
  if (found) return found;

  const now = clock.now();
  const listed = config.adminEmails.includes(email);
  // With ADMIN_EMAILS, only the listed addresses become admin. Without it, the first user does.
  const firstUserRule = config.adminEmails.length === 0;
  await db.run(sql`
    INSERT INTO users (id, email, name, role, status, createdAt)
    SELECT ${uuidv7(now)}, ${email}, ${name ?? defaultName(email)},
      CASE WHEN ${listed} OR (${firstUserRule} AND NOT EXISTS (SELECT 1 FROM users)) THEN 'admin' ELSE 'member' END,
      'active', ${now}
    WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ${email})`);
  const created = await db.first<User>(sql`SELECT ${USER_COLUMNS} FROM users WHERE email = ${email}`);
  if (!created) throw new Error("The user account was not created");
  return created;
}

function defaultName(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Writes the day of the last visit. One write per user per day. */
export async function touchLastSeen(db: Database, clock: Clock, user: User): Promise<void> {
  const today = utcDay(clock.now());
  if (user.lastSeenDay === today) return;
  user.lastSeenDay = today;
  await db.run(sql`UPDATE users SET lastSeenDay = ${today} WHERE id = ${user.id}`);
}

export const me = defineService({
  name: "me.get",
  summary: "Returns the signed-in user.",
  permission: "me.read",
  input: z.object({}),
  run: (ctx) => {
    if (ctx.principal.kind !== "user") throw forbidden();
    const { user, via, scope } = ctx.principal;
    return Promise.resolve({
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
      via,
      scope,
      environment: ctx.config.environment,
    });
  },
});

/** The team is small (the Access free plan has a seat limit), so the list has no pages. */
export const listUsers = defineService({
  name: "users.list",
  summary: "Lists all users of the workspace.",
  permission: "config.read",
  input: z.object({}),
  run: async (ctx) => ({
    items: await ctx.db.all<User>(sql`SELECT ${USER_COLUMNS} FROM users ORDER BY name LIMIT 500`),
  }),
});

export const updateUser = defineService({
  name: "users.update",
  summary: "Changes the name, role or status of a user. Admin only.",
  permission: "users.manage",
  input: z.object({
    id: z.string(),
    name: z.string().trim().min(1).max(120).optional(),
    role: z.enum(["admin", "member"]).optional(),
    status: z.enum(["active", "disabled"]).optional(),
  }),
  run: async (ctx, input) => {
    const user = await ctx.db.first<User>(sql`SELECT ${USER_COLUMNS} FROM users WHERE id = ${input.id}`);
    if (!user) throw notFound("User");

    const next = {
      name: input.name ?? user.name,
      role: input.role ?? user.role,
      status: input.status ?? user.status,
    };
    const losesAdmin =
      user.role === "admin" &&
      user.status === "active" &&
      (next.role !== "admin" || next.status !== "active");
    if (losesAdmin) {
      const others = await ctx.db.first<{ n: number }>(
        sql`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active' AND id != ${user.id}`,
      );
      if (!others || others.n === 0) throw conflict("The workspace must keep one active admin");
    }
    if (ctx.principal.kind === "user" && ctx.principal.user.id === user.id && next.status === "disabled") {
      throw badRequest("You cannot disable your own account");
    }

    await ctx.db.batch([
      sql`UPDATE users SET name = ${next.name}, role = ${next.role}, status = ${next.status} WHERE id = ${user.id}`,
      auditInsert(ctx, "user_updated", `Changed user ${user.email}`, {
        userId: user.id,
        from: { name: user.name, role: user.role, status: user.status },
        to: next,
      }),
    ]);
    return { ...user, ...next };
  },
});
