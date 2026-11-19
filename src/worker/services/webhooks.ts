import { z } from "zod";
import { MAX_WEBHOOKS, WEBHOOK_EVENTS, WEBHOOK_HEADER_PREFIX } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { Webhook } from "../../shared/types";
import { hmacSha256Hex, randomSecret, timingSafeEqual } from "../auth/crypto";
import type { Ctx } from "../context";
import { badRequest, notFound } from "../errors";
import { registerJob } from "../jobs/run";
import { sql, type Sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { EMIT_JOB, type EventEnvelope } from "./events";
import { invalidField } from "./records/common";
import { parseJson } from "./records/custom";
import { defineService } from "./service";
import { zId } from "./zod";

/**
 * Outbound webhooks. See docs/decisions.md D-95 to D-99.
 *
 * A delivery is one POST with a signed JSON body. It is sent after the response of the request that
 * made the event. A successful delivery writes nothing. A failed delivery writes one retry row, and the
 * cron job sends it again later.
 */

export const SIGNATURE_HEADER = `${WEBHOOK_HEADER_PREFIX}-Signature`;
export const EVENT_HEADER = `${WEBHOOK_HEADER_PREFIX}-Event`;
export const DELIVERY_HEADER = `${WEBHOOK_HEADER_PREFIX}-Delivery`;

const TIMEOUT_MS = 5000;
/** Minutes to wait after the first, the second, … failed delivery. After the last one the event is dropped. */
export const RETRY_DELAYS_MIN = [1, 5, 30, 120, 720];
/** The cron job sends this number of retries in one run. The free plan allows 50 subrequests. */
const RETRY_BATCH = 10;
/** A webhook that fails this number of times in a row is switched off. */
export const DISABLE_AFTER = 20;
const SECRET_PREFIX = "whsec_";

/** The value of the signature header: `t=<unix seconds>,v1=<HMAC-SHA256 of "<t>.<body>" in hex>`. */
export async function signPayload(secret: string, body: string, nowMs: number): Promise<string> {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${body}`)}`;
}

/**
 * The check that a receiver does. The app does not call it; the tests and the documentation use it.
 * A signature older than `toleranceSec` is not valid, so a recorded request cannot be sent again later.
 */
export async function verifySignature(
  secret: string,
  header: string,
  body: string,
  nowMs: number,
  toleranceSec = 300,
): Promise<boolean> {
  const parts = new Map(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1");
  if (!Number.isInteger(t) || !v1) return false;
  if (Math.abs(nowMs / 1000 - t) > toleranceSec) return false;
  return timingSafeEqual(v1, await hmacSha256Hex(secret, `${t}.${body}`));
}

interface Target {
  url: string;
  secret: string;
}

/** Sends one delivery. Returns null on success, or a short error text. */
async function deliver(ctx: Ctx, target: Target, body: string): Promise<string | null> {
  const envelope = parseJson<{ id?: string; event?: string }>(body, {});
  try {
    const response = await ctx.http.fetch(target.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": `${WEBHOOK_HEADER_PREFIX.replace(/^X-/, "")}-Webhooks/1`,
        [SIGNATURE_HEADER]: await signPayload(target.secret, body, ctx.clock.now()),
        [EVENT_HEADER]: envelope.event ?? "",
        [DELIVERY_HEADER]: envelope.id ?? "",
      },
      body,
      // A redirect is a failure. The signed body goes only to the address that the admin gave.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status >= 200 && response.status < 300 ? null : `HTTP ${response.status}`;
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    return (/timeout|abort/i.test(text) ? "No answer in 5 seconds" : text).slice(0, 200);
  }
}

function failureUpdate(webhookId: string, error: string): Sql {
  return sql`UPDATE webhooks_out SET failureCount = failureCount + 1, lastError = ${error},
      active = CASE WHEN failureCount + 1 >= ${DISABLE_AFTER} THEN 0 ELSE active END
    WHERE id = ${webhookId}`;
}

const successUpdate = (webhookId: string) =>
  sql`UPDATE webhooks_out SET failureCount = 0, lastError = NULL WHERE id = ${webhookId}`;

const wants = (events: string[], event: string) => events.includes("*") || events.includes(event);

/** Sends one event to the webhooks that want it. Runs after the response. */
export async function sendEvent(ctx: Ctx, envelope: EventEnvelope): Promise<void> {
  const hooks = await ctx.db.all<{
    id: string;
    url: string;
    secret: string;
    events: string;
    failureCount: number;
  }>(sql`SELECT id, url, secret, events, failureCount FROM webhooks_out WHERE active = 1`);
  const targets = hooks.filter((hook) => wants(parseJson<string[]>(hook.events, []), envelope.event));
  if (targets.length === 0) return;

  const body = JSON.stringify(envelope);
  const results = await Promise.all(targets.map((hook) => deliver(ctx, hook, body)));
  const now = ctx.clock.now();
  const statements: Sql[] = [];
  results.forEach((error, i) => {
    const hook = targets[i];
    if (!hook) return;
    if (error === null) {
      if (hook.failureCount > 0) statements.push(successUpdate(hook.id));
      return;
    }
    statements.push(
      sql`INSERT INTO webhook_retries (id, webhookId, payload, attempt, nextAt, createdAt)
          VALUES (${uuidv7(now)}, ${hook.id}, ${body}, 1, ${now + (RETRY_DELAYS_MIN[0] ?? 1) * 60_000}, ${now})`,
      failureUpdate(hook.id, error),
    );
  });
  if (statements.length > 0) await ctx.db.batch(statements);
}

registerJob(EMIT_JOB, (ctx, payload) => sendEvent(ctx, payload as EventEnvelope));

/**
 * The cron job calls this. It sends the deliveries that wait for a retry. It reads one row when
 * nothing waits.
 */
export async function retryWebhooks(ctx: Ctx): Promise<{ sent: number; failed: number; dropped: number }> {
  const now = ctx.clock.now();
  const due = await ctx.db.all<{
    id: string;
    webhookId: string;
    payload: string;
    attempt: number;
    url: string | null;
    secret: string | null;
    active: number | null;
    failureCount: number | null;
  }>(
    sql`SELECT r.id, r.webhookId, r.payload, r.attempt, w.url, w.secret, w.active, w.failureCount
        FROM webhook_retries r LEFT JOIN webhooks_out w ON w.id = r.webhookId
        WHERE r.nextAt <= ${now} ORDER BY r.nextAt LIMIT ${RETRY_BATCH}`,
  );
  const counts = { sent: 0, failed: 0, dropped: 0 };
  if (due.length === 0) return counts;

  const results = await Promise.all(
    due.map((row) =>
      row.url && row.secret && row.active === 1
        ? deliver(ctx, { url: row.url, secret: row.secret }, row.payload)
        : Promise.resolve("gone"),
    ),
  );
  const statements: Sql[] = [];
  const reset = new Set<string>();
  results.forEach((error, i) => {
    const row = due[i];
    if (!row) return;
    const remove = sql`DELETE FROM webhook_retries WHERE id = ${row.id}`;
    if (error === "gone") {
      counts.dropped++;
      statements.push(remove);
    } else if (error === null) {
      counts.sent++;
      statements.push(remove);
      if ((row.failureCount ?? 0) > 0 && !reset.has(row.webhookId)) {
        reset.add(row.webhookId);
        statements.push(successUpdate(row.webhookId));
      }
    } else {
      counts.failed++;
      const delay = RETRY_DELAYS_MIN[row.attempt];
      statements.push(
        delay === undefined
          ? remove
          : sql`UPDATE webhook_retries SET attempt = ${row.attempt + 1}, nextAt = ${now + delay * 60_000} WHERE id = ${row.id}`,
        failureUpdate(row.webhookId, error),
      );
    }
  });
  await ctx.db.batch(statements);
  return counts;
}

function fromRow(row: Record<string, unknown>): Webhook {
  return {
    id: row.id as string,
    url: row.url as string,
    events: parseJson<string[]>(row.events, []),
    active: row.active === 1,
    failureCount: row.failureCount as number,
    lastError: (row.lastError as string | null) ?? null,
    createdAt: row.createdAt as number,
  };
}

const COLUMNS = sql`id, url, events, active, failureCount, lastError, createdAt`;

const PRIVATE_HOST =
  /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/i;

/** A webhook address must be a public HTTPS address. Development also allows a loopback address. */
function checkUrl(ctx: Ctx, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidField("url", "Must be a web address");
  }
  if (url.username || url.password) throw invalidField("url", "Must not contain a user name or a password");
  const loopback = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (ctx.config.environment === "development" && loopback && url.protocol === "http:") return url.href;
  if (url.protocol !== "https:") throw invalidField("url", "Must start with https://");
  if (PRIVATE_HOST.test(url.hostname)) throw invalidField("url", "Must be a public address");
  return url.href;
}

const urlInput = z.string().trim().min(1).max(500);
const eventsInput = z
  .array(z.enum(["*", ...WEBHOOK_EVENTS]))
  .min(1)
  .max(WEBHOOK_EVENTS.length)
  .transform((events) => (events.includes("*") ? ["*"] : [...new Set(events)]));

export const listWebhooks = defineService({
  name: "webhooks.list",
  summary: "Lists the outbound webhooks. The secrets are not in the result.",
  permission: "integrations.manage",
  input: z.object({}),
  run: async (ctx) => ({
    items: (await ctx.db.all(sql`SELECT ${COLUMNS} FROM webhooks_out ORDER BY createdAt, id`)).map(fromRow),
  }),
});

export const createWebhook = defineService({
  name: "webhooks.create",
  summary: "Creates an outbound webhook. The result has the signing secret. The secret cannot be read again.",
  permission: "integrations.manage",
  input: z.object({ id: zId.optional(), url: urlInput, events: eventsInput.default(["*"]) }),
  run: async (ctx, input): Promise<Webhook & { secret: string }> => {
    const now = ctx.clock.now();
    const url = checkUrl(ctx, input.url);
    const count = await ctx.db.first<{ n: number }>(sql`SELECT COUNT(*) AS n FROM webhooks_out`);
    if ((count?.n ?? 0) >= MAX_WEBHOOKS)
      throw badRequest(`A workspace can have ${MAX_WEBHOOKS} webhooks at most`);
    const id = input.id ?? uuidv7(now);
    const secret = SECRET_PREFIX + randomSecret();
    await ctx.db.batch([
      sql`INSERT INTO webhooks_out (id, url, secret, events, active, failureCount, createdAt)
          VALUES (${id}, ${url}, ${secret}, ${JSON.stringify(input.events)}, 1, 0, ${now})`,
      auditInsert(ctx, "webhook_created", `Webhook created: ${new URL(url).host}`, { webhookId: id, url }),
    ]);
    return { id, url, events: input.events, active: true, failureCount: 0, lastError: null, createdAt: now, secret }; // prettier-ignore
  },
});

export const updateWebhook = defineService({
  name: "webhooks.update",
  summary: "Changes the address, the events or the state of a webhook. Switching it on clears its errors.",
  permission: "integrations.manage",
  input: z.object({
    id: zId,
    url: urlInput.optional(),
    events: eventsInput.optional(),
    active: z.boolean().optional(),
  }),
  run: async (ctx, input): Promise<Webhook> => {
    const row = await ctx.db.first(sql`SELECT ${COLUMNS} FROM webhooks_out WHERE id = ${input.id}`);
    if (!row) throw notFound("The webhook");
    const current = fromRow(row);
    const next: Webhook = {
      ...current,
      url: input.url === undefined ? current.url : checkUrl(ctx, input.url),
      events: input.events ?? current.events,
      active: input.active ?? current.active,
    };
    if (input.active === true) {
      next.failureCount = 0;
      next.lastError = null;
    }
    await ctx.db.batch([
      sql`UPDATE webhooks_out SET url = ${next.url}, events = ${JSON.stringify(next.events)},
            active = ${next.active ? 1 : 0}, failureCount = ${next.failureCount}, lastError = ${next.lastError}
          WHERE id = ${current.id}`,
      auditInsert(ctx, "webhook_updated", `Webhook changed: ${new URL(next.url).host}`, {
        webhookId: current.id,
        before: { url: current.url, events: current.events, active: current.active },
        after: { url: next.url, events: next.events, active: next.active },
      }),
    ]);
    return next;
  },
});

export const deleteWebhook = defineService({
  name: "webhooks.delete",
  summary: "Deletes a webhook and the deliveries that wait for a retry.",
  permission: "integrations.manage",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const row = await ctx.db.first<{ url: string }>(sql`SELECT url FROM webhooks_out WHERE id = ${id}`);
    if (!row) throw notFound("The webhook");
    await ctx.db.batch([
      sql`DELETE FROM webhook_retries WHERE webhookId = ${id}`,
      sql`DELETE FROM webhooks_out WHERE id = ${id}`,
      auditInsert(ctx, "webhook_deleted", `Webhook deleted: ${new URL(row.url).host}`, { webhookId: id, url: row.url }), // prettier-ignore
    ]);
    return { deleted: 1 };
  },
});

export const testWebhook = defineService({
  name: "webhooks.test",
  summary: "Sends a `ping` event to a webhook now and returns the result. A failure is not sent again.",
  permission: "integrations.manage",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const row = await ctx.db.first<Target>(sql`SELECT url, secret FROM webhooks_out WHERE id = ${id}`);
    if (!row) throw notFound("The webhook");
    const now = ctx.clock.now();
    const envelope: EventEnvelope = {
      id: uuidv7(now),
      event: "ping",
      occurredAt: new Date(now).toISOString(),
      data: { message: "This is a test delivery." },
    };
    const error = await deliver(ctx, row, JSON.stringify(envelope));
    return { ok: error === null, error };
  },
});
