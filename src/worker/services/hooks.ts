import { z } from "zod";
import { MAX_INBOUND_HOOKS } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { INBOUND_ADAPTERS, type InboundAdapter, type InboundHook } from "../../shared/types";
import { hmacSha256Hex, randomSecret, timingSafeEqual } from "../auth/crypto";
import type { Ctx } from "../context";
import { badRequest, notFound, unauthenticated } from "../errors";
import { sql } from "../platform/sql";
import { activityInsert, auditInsert } from "./activity-log";
import { emit } from "./events";
import { findOrCreatePerson } from "./intake";
import { defineService, parseInput } from "./service";
import { authoredQuery, timelineFromRow } from "./timeline";
import { zId, zOptEmail, zText } from "./zod";

/**
 * Inbound webhooks: another product sends an event to the CRM. See docs/decisions.md D-104 to D-107.
 *
 * Each adapter knows one product. It says which header holds the signature and what an event means.
 * The receiver checks the HMAC-SHA256 signature of the raw body before it reads the body as JSON.
 */

const SECRET_PREFIX = "hook_";

export interface HookResult {
  ok: true;
  /** What the adapter did, for example `meeting_created` or `ignored`. */
  result: string;
}

interface Adapter {
  label: string;
  /** Names of the headers that can hold the signature, in lowercase. */
  signatureHeaders: string[];
  handle(ctx: Ctx, hook: { id: string; name: string }, payload: unknown): Promise<string>;
}

const email = zOptEmail.refine((v) => v !== null, "An email address is necessary");
const text = (max: number) => z.string().max(20_000).transform((v) => v.trim().slice(0, max)).nullish(); // prettier-ignore

// ---------------------------------------------------------------------------------------------------
// Cal.com. Source of the format: https://cal.com/docs/developing/guides/automation/webhooks
// ---------------------------------------------------------------------------------------------------

const calPerson = z.object({ email: z.string().max(254).nullish(), name: text(240) });
const calEvent = z.object({
  triggerEvent: z.string().max(80),
  payload: z
    .object({
      uid: z.string().min(1).max(200).nullish(),
      title: text(200),
      startTime: z.string().max(60).nullish(),
      endTime: z.string().max(60).nullish(),
      additionalNotes: text(5000),
      description: text(5000),
      location: text(500),
      organizer: calPerson.nullish(),
      attendees: z.array(calPerson).max(100).nullish(),
      rescheduleUid: z.string().max(200).nullish(),
      cancellationReason: text(1000),
    })
    .nullish(),
});

const calId = (uid: string) => `cal:${uid}`;

function calTimes(start: string | null | undefined, end: string | null | undefined) {
  const startMs = Date.parse(start ?? "");
  const endMs = Date.parse(end ?? "");
  if (Number.isNaN(startMs)) throw badRequest("The booking has no start time");
  const minutes = Number.isNaN(endMs) ? null : Math.round((endMs - startMs) / 60_000);
  return { startMs, durationMin: minutes !== null && minutes >= 0 && minutes <= 24 * 60 ? minutes : null };
}

const calcom: Adapter = {
  label: "Cal.com",
  signatureHeaders: ["x-cal-signature-256"],
  async handle(ctx, _hook, raw) {
    const event = parseInput(calEvent, raw);
    const booking = event.payload;
    const uid = booking?.uid;
    if (!booking || !uid) return "ignored";

    if (event.triggerEvent === "BOOKING_CANCELLED") {
      const reason = booking.cancellationReason ?? null;
      const done = await ctx.db.run(
        sql`UPDATE activity SET data = json_set(COALESCE(data, '{}'), '$.status', 'cancelled', '$.cancellationReason', ${reason})
            WHERE externalId = ${calId(uid)}`,
      );
      return done.changes > 0 ? "meeting_cancelled" : "ignored";
    }
    if (event.triggerEvent !== "BOOKING_CREATED" && event.triggerEvent !== "BOOKING_RESCHEDULED") {
      return "ignored";
    }

    const { startMs, durationMin } = calTimes(booking.startTime, booking.endTime);
    const attendees = (booking.attendees ?? []).flatMap((a) => {
      const parsed = zOptEmail.safeParse(a.email ?? "");
      return parsed.success && parsed.data ? [{ name: a.name ?? "", email: parsed.data }] : [];
    });
    const data = {
      source: "cal.com",
      status: "booked",
      ...(durationMin === null ? {} : { durationMin }),
      ...(booking.location ? { location: booking.location } : {}),
      attendees: attendees.slice(0, 10),
    };
    const title = booking.title || "Meeting";
    const body = booking.additionalNotes || booking.description || null;

    // A new booking after a change of time has a new ID. The entry of the old booking moves.
    if (event.triggerEvent === "BOOKING_RESCHEDULED" && booking.rescheduleUid) {
      const moved = await ctx.db.run(
        sql`UPDATE activity SET externalId = ${calId(uid)}, occurredAt = ${startMs}, title = ${title},
              data = json_set(${JSON.stringify(data)}, '$.rescheduledFrom', occurredAt)
            WHERE externalId = ${calId(booking.rescheduleUid)}
              AND NOT EXISTS (SELECT 1 FROM activity WHERE externalId = ${calId(uid)})`,
      );
      if (moved.changes > 0) return "meeting_rescheduled";
    }

    const guest = attendees[0];
    if (!guest) return "ignored";
    const organizerEmail = (booking.organizer?.email ?? "").trim().toLowerCase();
    const [existing, organizer] = await ctx.db.batch([
      sql`SELECT 1 AS found FROM activity WHERE externalId = ${calId(uid)}`,
      sql`SELECT id FROM users WHERE email = ${organizerEmail} AND status = 'active'`,
    ]);
    // Cal.com sends an event again when it gets no answer. The second copy changes nothing.
    if (existing?.rows[0]) return "duplicate";
    const ownerId = (organizer?.rows[0]?.id as string | undefined) ?? null;

    const person = await findOrCreatePerson(ctx, guest, { ownerId, tagIds: [] });
    const id = uuidv7(ctx.clock.now());
    const results = await ctx.db.batch([
      activityInsert(ctx, {
        id,
        kind: "meeting",
        occurredAt: startMs,
        personId: person.personId,
        companyId: person.companyId,
        title,
        body,
        data,
        externalId: calId(uid),
        actorId: ownerId,
      }),
      authoredQuery(id),
    ]);
    const row = results[1]?.rows[0];
    if (row) emit(ctx, "activity.created", { activity: timelineFromRow(row) });
    return "meeting_created";
  },
};

// ---------------------------------------------------------------------------------------------------
// Generic: a small format for automation tools. It finds or creates a person and can add a note.
// ---------------------------------------------------------------------------------------------------

const genericEvent = z.object({
  email,
  name: text(240),
  firstName: text(120),
  lastName: text(120),
  phone: text(60),
  company: text(200),
  title: text(160),
  /** The title of the note. */
  subject: text(200),
  note: text(5000),
  /** An ID from the sender. A second event with the same ID adds no second note. */
  externalId: z.string().min(1).max(200).nullish(),
});

const generic: Adapter = {
  label: "Generic",
  signatureHeaders: ["x-signature-256", "x-hub-signature-256"],
  async handle(ctx, hook, raw) {
    const input = parseInput(genericEvent, raw);
    const externalId = input.externalId ? `hook:${hook.id}:${input.externalId}` : null;
    if (externalId) {
      const seen = await ctx.db.first(sql`SELECT 1 AS found FROM activity WHERE externalId = ${externalId}`);
      if (seen) return "duplicate";
    }
    const person = await findOrCreatePerson(ctx, input);
    if (!input.note && !input.subject) return person.created ? "person_created" : "person_found";

    const id = uuidv7(ctx.clock.now());
    const results = await ctx.db.batch([
      activityInsert(ctx, {
        id,
        kind: "note",
        personId: person.personId,
        companyId: person.companyId,
        title: input.subject || `Webhook: ${hook.name}`,
        body: input.note || null,
        data: { source: "webhook", hookId: hook.id, hookName: hook.name },
        externalId,
        actorId: null,
      }),
      authoredQuery(id),
    ]);
    const row = results[1]?.rows[0];
    if (row) emit(ctx, "activity.created", { activity: timelineFromRow(row) });
    return "note_created";
  },
};

export const ADAPTERS: Record<InboundAdapter, Adapter> = { calcom, generic };

export interface HookRequest {
  adapter: string;
  hookId: string;
  /** The body as it came, before any parsing. The signature covers these characters. */
  rawBody: string;
  header(name: string): string | undefined;
}

/**
 * Handles one inbound webhook request. The caller is the public route; the signature is the
 * authorisation. An unknown address and an address that is switched off give the same answer.
 */
export async function receiveHook(ctx: Ctx, request: HookRequest): Promise<HookResult> {
  const adapter = (ADAPTERS as Record<string, Adapter | undefined>)[request.adapter];
  const idCheck = zId.safeParse(request.hookId);
  if (!adapter || !idCheck.success) throw notFound("The webhook address");
  const hook = await ctx.db.first<{
    id: string;
    adapter: string;
    name: string;
    secret: string;
    active: number;
  }>(sql`SELECT id, adapter, name, secret, active FROM inbound_hooks WHERE id = ${idCheck.data}`);
  if (!hook || hook.active !== 1 || hook.adapter !== request.adapter) throw notFound("The webhook address");

  const given = adapter.signatureHeaders
    .map((name) => request.header(name))
    .find((value) => value !== undefined && value !== "");
  const expected = await hmacSha256Hex(hook.secret, request.rawBody);
  const signature = (given ?? "")
    .trim()
    .toLowerCase()
    .replace(/^sha256=/, "");
  if (!timingSafeEqual(signature, expected)) throw unauthenticated("The signature is not valid");

  let payload: unknown;
  try {
    payload = JSON.parse(request.rawBody);
  } catch {
    throw badRequest("The request body is not valid JSON");
  }
  return { ok: true, result: await adapter.handle(ctx, hook, payload) };
}

function fromRow(row: Record<string, unknown>): InboundHook {
  return {
    id: row.id as string,
    adapter: row.adapter as InboundAdapter,
    name: row.name as string,
    active: row.active === 1,
    createdAt: row.createdAt as number,
  };
}

const COLUMNS = sql`id, adapter, name, active, createdAt`;

export const listHooks = defineService({
  name: "hooks.list",
  summary: "Lists the inbound webhook addresses. The secrets are not in the result.",
  permission: "integrations.manage",
  input: z.object({}),
  run: async (ctx) => ({
    items: (await ctx.db.all(sql`SELECT ${COLUMNS} FROM inbound_hooks ORDER BY createdAt, id`)).map(fromRow),
  }),
});

export const createHook = defineService({
  name: "hooks.create",
  summary:
    "Creates an inbound webhook address. The result has the signing secret. The secret cannot be read again.",
  permission: "integrations.manage",
  input: z.object({ id: zId.optional(), adapter: z.enum(INBOUND_ADAPTERS), name: zText(80) }),
  run: async (ctx, input): Promise<InboundHook & { secret: string }> => {
    const now = ctx.clock.now();
    const count = await ctx.db.first<{ n: number }>(sql`SELECT COUNT(*) AS n FROM inbound_hooks`);
    if ((count?.n ?? 0) >= MAX_INBOUND_HOOKS)
      throw badRequest(`A workspace can have ${MAX_INBOUND_HOOKS} inbound webhooks at most`);
    const id = input.id ?? uuidv7(now);
    const secret = SECRET_PREFIX + randomSecret();
    await ctx.db.batch([
      sql`INSERT INTO inbound_hooks (id, adapter, name, secret, active, createdAt)
          VALUES (${id}, ${input.adapter}, ${input.name}, ${secret}, 1, ${now})`,
      auditInsert(ctx, "inbound_hook_created", `Inbound webhook created: ${input.name}`, {
        hookId: id,
        adapter: input.adapter,
      }),
    ]);
    return { id, adapter: input.adapter, name: input.name, active: true, createdAt: now, secret };
  },
});

export const updateHook = defineService({
  name: "hooks.update",
  summary: "Renames an inbound webhook address, or switches it on or off.",
  permission: "integrations.manage",
  input: z.object({ id: zId, name: zText(80).optional(), active: z.boolean().optional() }),
  run: async (ctx, input): Promise<InboundHook> => {
    const row = await ctx.db.first(sql`SELECT ${COLUMNS} FROM inbound_hooks WHERE id = ${input.id}`);
    if (!row) throw notFound("The inbound webhook");
    const current = fromRow(row);
    const next = { ...current, name: input.name ?? current.name, active: input.active ?? current.active };
    await ctx.db.batch([
      sql`UPDATE inbound_hooks SET name = ${next.name}, active = ${next.active ? 1 : 0} WHERE id = ${current.id}`,
      auditInsert(ctx, "inbound_hook_updated", `Inbound webhook changed: ${next.name}`, {
        hookId: current.id,
        before: { name: current.name, active: current.active },
        after: { name: next.name, active: next.active },
      }),
    ]);
    return next;
  },
});

export const deleteHook = defineService({
  name: "hooks.delete",
  summary: "Deletes an inbound webhook address. The address stops to accept events.",
  permission: "integrations.manage",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const row = await ctx.db.first<{ name: string }>(sql`SELECT name FROM inbound_hooks WHERE id = ${id}`);
    if (!row) throw notFound("The inbound webhook");
    await ctx.db.batch([
      sql`DELETE FROM inbound_hooks WHERE id = ${id}`,
      auditInsert(ctx, "inbound_hook_deleted", `Inbound webhook deleted: ${row.name}`, { hookId: id }),
    ]);
    return { deleted: 1 };
  },
});
