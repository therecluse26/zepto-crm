import { z } from "zod";
import { API_TOKEN_PREFIX, MAX_TOKENS_PER_USER } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { ApiToken } from "../../shared/types";
import { randomSecret, sha256Hex, timingSafeEqual } from "../auth/crypto";
import { isAdmin } from "../auth/policy";
import type { Principal, User } from "../auth/principal";
import { utcDay, type Ctx } from "../context";
import { conflict, forbidden, notFound, unauthenticated } from "../errors";
import type { Clock, Database } from "../platform/ports";
import { sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { defineService } from "./service";
import { zId, zText } from "./zod";

/**
 * API tokens for the REST API and the MCP server. See docs/decisions.md D-114 to D-117.
 *
 * A token is `crm_<32 hex digits>_<43 characters>`. The first part is the ID of the token row, so the
 * check reads one row by its primary key. The second part is 32 random bytes. The database holds only
 * the SHA-256 hash of the second part: a copy of the database gives no working token.
 */
const TOKEN_PATTERN = new RegExp(`^${API_TOKEN_PREFIX}_([0-9a-f]{32})_([A-Za-z0-9_-]{43})$`);
const NOT_VALID = "The API token is not valid";

const idToHex = (id: string) => id.replaceAll("-", "");
const hexToId = (hex: string) =>
  `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

interface TokenRow {
  id: string;
  userId: string;
  name: string;
  scope: "full" | "read";
  createdAt: number;
  lastUsedDay: string | null;
  revokedAt: number | null;
}
const COLUMNS = sql`id, userId, name, scope, createdAt, lastUsedDay, revokedAt`;

/**
 * Finds the user of an `Authorization: Bearer` header. Every failure gives the same error, so the
 * answer does not tell if the token ID exists. A header with a wrong format costs no database query.
 */
export async function authenticateToken(
  db: Database,
  clock: Clock,
  header: string,
): Promise<{ principal: Principal; touch: () => Promise<void> }> {
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  const parts = match ? TOKEN_PATTERN.exec(match[1] ?? "") : null;
  if (!parts) throw unauthenticated(match ? NOT_VALID : "An API token is required");
  const id = hexToId(parts[1] ?? "");
  const row = await db.first<
    User & { hash: string; scope: "full" | "read"; revokedAt: number | null; lastUsedDay: string | null; userCreatedAt: number; tokenId: string } // prettier-ignore
  >(sql`
    SELECT t.id AS tokenId, t.hash, t.scope, t.revokedAt, t.lastUsedDay,
           u.id, u.email, u.name, u.role, u.status, u.createdAt, u.lastSeenDay
    FROM api_tokens t JOIN users u ON u.id = t.userId
    WHERE t.id = ${id}`);
  // The hash is computed also when no row exists, so the two cases take about the same time.
  const given = await sha256Hex(parts[2] ?? "");
  const same = timingSafeEqual(given, row?.hash ?? "0".repeat(64));
  if (!row || !same || row.revokedAt !== null || row.status !== "active") throw unauthenticated(NOT_VALID);

  const user: User = {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
    lastSeenDay: row.lastSeenDay,
  };
  const today = utcDay(clock.now());
  return {
    principal: { kind: "user", user, via: "token", scope: row.scope },
    // One write for each token for each day, not one for each request.
    touch: async () => {
      if (row.lastUsedDay === today) return;
      await db.run(
        sql`UPDATE api_tokens SET lastUsedDay = ${today} WHERE id = ${id} AND lastUsedDay IS NOT ${today}`,
      );
    },
  };
}

/** A token must not make or revoke tokens: a leaked token could then make itself permanent. */
function assertInteractive(ctx: Ctx): void {
  if (ctx.principal.kind === "user" && ctx.principal.via === "token") {
    throw forbidden("An API token cannot manage API tokens. Sign in to the app.");
  }
}

const fromRow = (row: TokenRow): ApiToken => ({
  id: row.id,
  userId: row.userId,
  name: row.name,
  scope: row.scope,
  createdAt: row.createdAt,
  lastUsedDay: row.lastUsedDay,
});

export const listTokens = defineService({
  name: "tokens.list",
  summary:
    "Lists the API tokens of the caller that are not revoked. With `all=true`, an admin gets the tokens of all users. The secrets are not in the result.",
  permission: "tokens.self",
  input: z.object({ all: z.enum(["true", "false"]).optional() }),
  run: async (ctx, input): Promise<{ items: ApiToken[] }> => {
    assertInteractive(ctx);
    const all = input.all === "true";
    if (all && !isAdmin(ctx.principal)) throw forbidden();
    const userId = ctx.principal.kind === "user" ? ctx.principal.user.id : "";
    const mine = all ? sql`1 = 1` : sql`userId = ${userId}`;
    const rows = await ctx.db.all<TokenRow>(
      sql`SELECT ${COLUMNS} FROM api_tokens WHERE ${mine} AND revokedAt IS NULL ORDER BY id DESC LIMIT 200`,
    );
    return { items: rows.map(fromRow) };
  },
});

export const createToken = defineService({
  name: "tokens.create",
  summary:
    "Creates an API token for the caller. The result has the token. The token cannot be read again. A token with the scope `read` cannot change data.",
  permission: "tokens.self",
  input: z.object({ name: zText(80), scope: z.enum(["full", "read"]).default("full") }),
  run: async (ctx, input): Promise<ApiToken & { token: string }> => {
    assertInteractive(ctx);
    if (ctx.principal.kind !== "user") throw forbidden();
    const userId = ctx.principal.user.id;
    const count = await ctx.db.first<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM api_tokens WHERE userId = ${userId} AND revokedAt IS NULL`,
    );
    if ((count?.n ?? 0) >= MAX_TOKENS_PER_USER) {
      throw conflict(`You have ${MAX_TOKENS_PER_USER} API tokens. Revoke one first.`);
    }
    const now = ctx.clock.now();
    const id = uuidv7(now);
    const secret = randomSecret(32);
    await ctx.db.batch([
      sql`INSERT INTO api_tokens (id, userId, name, hash, scope, createdAt)
          VALUES (${id}, ${userId}, ${input.name}, ${await sha256Hex(secret)}, ${input.scope}, ${now})`,
      auditInsert(ctx, "token_created", `Created the API token ${input.name}`, {
        tokenId: id,
        scope: input.scope,
      }),
    ]);
    return {
      id,
      userId,
      name: input.name,
      scope: input.scope,
      createdAt: now,
      lastUsedDay: null,
      token: `${API_TOKEN_PREFIX}_${idToHex(id)}_${secret}`,
    };
  },
});

export const revokeToken = defineService({
  name: "tokens.revoke",
  summary:
    "Revokes an API token. The token stops at once. A member revokes own tokens; an admin revokes any token.",
  permission: "tokens.self",
  input: z.object({ id: zId }),
  run: async (ctx, { id }): Promise<{ ok: true }> => {
    assertInteractive(ctx);
    const row = await ctx.db.first<TokenRow>(
      sql`SELECT ${COLUMNS} FROM api_tokens WHERE id = ${id} AND revokedAt IS NULL`,
    );
    const userId = ctx.principal.kind === "user" ? ctx.principal.user.id : null;
    // A token of another user looks like a token that does not exist.
    if (!row || (row.userId !== userId && !isAdmin(ctx.principal))) throw notFound("The API token");
    await ctx.db.batch([
      sql`UPDATE api_tokens SET revokedAt = ${ctx.clock.now()} WHERE id = ${id}`,
      auditInsert(ctx, "token_revoked", `Revoked the API token ${row.name}`, {
        tokenId: id,
        userId: row.userId,
      }),
    ]);
    return { ok: true };
  },
});
