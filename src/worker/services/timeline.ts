import { z } from "zod";
import { ENTITIES, INBOX_PREVIEW_MAX, REPLY_SEND_WINDOW_MS, type Entity } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { Page, TimelineItem } from "../../shared/types";
import type { Ctx } from "../context";
import { decodeCursor, encodeCursor } from "../db/cursor";
import { AppError, notFound } from "../errors";
import { ident, sql, type Sql } from "../platform/sql";
import { activityInsert, auditInsert } from "./activity-log";
import { ENTITY_LINK, invalidField, updateStatement } from "./records/common";
import { parseJson } from "./records/custom";
import { emit } from "./events";
import { defineService } from "./service";
import { zCursor, zId, zLimit, zOptText, zTime } from "./zod";

/** A list shows the start of a long text. The full text comes from `activity.get`. */
const BODY_PREVIEW = 4000;

const SELECT = sql`a.pk, a.id, a.kind, a.occurredAt, a.createdAt, a.actorId, a.personId, a.companyId, a.dealId, a.conversationId, a.title,
  substr(a.body, 1, ${BODY_PREVIEW}) AS body, length(a.body) > ${BODY_PREVIEW} AS bodyTruncated,
  CASE WHEN a.kind = 'email' AND json_type(a.data, '$.html') IS NOT NULL
    THEN json_set(json_remove(a.data, '$.html'), '$.hasHtml', json('true')) ELSE a.data END AS data,
  (SELECT p.firstName || ' ' || p.lastName FROM people p WHERE p.id = a.personId) AS personName,
  (SELECT c.name FROM companies c WHERE c.id = a.companyId) AS companyName,
  (SELECT d.name FROM deals d WHERE d.id = a.dealId) AS dealName`;

const SELECT_FULL = sql`a.pk, a.id, a.kind, a.occurredAt, a.createdAt, a.actorId, a.personId, a.companyId, a.dealId, a.conversationId, a.title,
  a.body, 0 AS bodyTruncated, a.data,
  (SELECT p.firstName || ' ' || p.lastName FROM people p WHERE p.id = a.personId) AS personName,
  (SELECT c.name FROM companies c WHERE c.id = a.companyId) AS companyName,
  (SELECT d.name FROM deals d WHERE d.id = a.dealId) AS dealName`;

/** A statement for a batch: one note, call, meeting or email with its full text. */
export function authoredQuery(id: string): Sql {
  return sql`SELECT ${SELECT_FULL} FROM activity a WHERE a.id = ${id} AND a.kind IN ('note', 'call', 'meeting', 'email')`;
}

/**
 * The newest messages of an inbox conversation, in the order of arrival, newest first, without the HTML.
 * The index `activity_conversation` serves it.
 */
export function conversationMessagesQuery(conversationId: string, limit: number): Sql {
  return sql`SELECT ${SELECT} FROM activity a WHERE a.conversationId = ${conversationId}
    ORDER BY a.pk DESC LIMIT ${limit}`;
}

/** The partial index on `activity.id` covers only these kinds. A lookup by ID must name them. */
const AUTHORED = sql`a.kind IN ('note', 'call', 'meeting', 'email')`;

export function timelineFromRow(row: Record<string, unknown>): TimelineItem {
  const name = (row.personName as string | null)?.trim();
  return {
    id: row.id as string,
    kind: row.kind as string,
    occurredAt: row.occurredAt as number,
    createdAt: row.createdAt as number,
    actorId: (row.actorId as string | null) ?? null,
    personId: (row.personId as string | null) ?? null,
    personName: row.personId ? name || "Unnamed person" : null,
    companyId: (row.companyId as string | null) ?? null,
    companyName: (row.companyName as string | null) ?? null,
    dealId: (row.dealId as string | null) ?? null,
    dealName: (row.dealName as string | null) ?? null,
    conversationId: (row.conversationId as string | null) ?? null,
    title: (row.title as string | null) ?? null,
    body: (row.body as string | null) ?? null,
    bodyTruncated: row.bodyTruncated === 1,
    data: parseJson<Record<string, unknown> | null>(row.data, null),
  };
}

const cursorSchema = z.object({ t: z.number(), pk: z.number() });

export const listTimeline = defineService({
  name: "timeline.list",
  summary: "Lists the timeline of a person, a company or a deal, newest first.",
  permission: "records.read",
  input: z.object({ entity: z.enum(ENTITIES), id: zId, cursor: zCursor, limit: zLimit }),
  run: async (ctx, input): Promise<Page<TimelineItem>> => {
    const cursor = decodeCursor(input.cursor, cursorSchema);
    const link = ident(`a.${ENTITY_LINK[input.entity]}`);
    const after = cursor ? sql`AND (a.occurredAt, a.pk) < (${cursor.t}, ${cursor.pk})` : sql``;
    const rows = await ctx.db.all(
      sql`SELECT ${SELECT} FROM activity a WHERE ${link} = ${input.id} ${after}
          ORDER BY a.occurredAt DESC, a.pk DESC LIMIT ${input.limit + 1}`,
    );
    const page = rows.slice(0, input.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(timelineFromRow),
      nextCursor:
        rows.length > input.limit && last ? encodeCursor({ t: last.occurredAt, pk: last.pk }) : null,
    };
  },
});

export const recentActivity = defineService({
  name: "timeline.recent",
  summary: "Lists the newest timeline entries of the workspace.",
  permission: "records.read",
  input: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }),
  run: async (ctx, { limit }) => {
    // The integer key follows the order of creation, so this reads only the newest rows.
    const rows = await ctx.db.all(
      sql`SELECT ${SELECT} FROM activity a
          WHERE (a.personId IS NOT NULL OR a.companyId IS NOT NULL OR a.dealId IS NOT NULL) AND a.kind <> 'updated'
          ORDER BY a.pk DESC LIMIT ${limit}`,
    );
    return { items: rows.map(timelineFromRow) };
  },
});

async function findAuthored(ctx: Ctx, id: string): Promise<TimelineItem | null> {
  const row = await ctx.db.first(
    sql`SELECT ${SELECT_FULL} FROM activity a WHERE a.id = ${id} AND ${AUTHORED}`,
  );
  return row ? timelineFromRow(row) : null;
}

/** What the audit log keeps of an entry before a member changes or deletes it. */
function snapshot(item: TimelineItem): Record<string, unknown> {
  return {
    id: item.id,
    kind: item.kind,
    authorId: item.actorId,
    personId: item.personId,
    companyId: item.companyId,
    dealId: item.dealId,
    occurredAt: item.occurredAt,
    title: item.title,
    body: item.body === null ? null : item.body.slice(0, 4000),
  };
}

export const getActivity = defineService({
  name: "activity.get",
  summary: "Returns one note, call, meeting or email with its full text.",
  permission: "records.read",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const item = await findAuthored(ctx, id);
    if (!item) throw notFound("The timeline entry");
    return item;
  },
});

/** The record links of a new entry. An entry on a person or a deal also shows on their company. */
export async function resolveLinks(
  ctx: Ctx,
  entity: Entity,
  recordId: string,
  /** The name of the input field, for the validation error. */
  field = "recordId",
): Promise<{ personId: string | null; companyId: string | null; dealId: string | null }> {
  if (entity === "company") {
    const row = await ctx.db.first(sql`SELECT id FROM companies WHERE id = ${recordId}`);
    if (!row) throw invalidField(field, "This company does not exist");
    return { personId: null, companyId: recordId, dealId: null };
  }
  const table = entity === "person" ? sql`people` : sql`deals`;
  const row = await ctx.db.first<{ companyId: string | null }>(
    sql`SELECT companyId FROM ${table} WHERE id = ${recordId}`,
  );
  if (!row) throw invalidField(field, `This ${entity} does not exist`);
  return entity === "person"
    ? { personId: recordId, companyId: row.companyId, dealId: null }
    : { personId: null, companyId: row.companyId, dealId: recordId };
}

const bodyText = z.string().trim().max(50_000);

export const createActivity = defineService({
  name: "activity.create",
  summary: "Adds a note, a call or a meeting to the timeline of a record.",
  permission: "records.write",
  input: z
    .object({
      id: zId.optional(),
      kind: z.enum(["note", "call", "meeting"]),
      entity: z.enum(ENTITIES),
      recordId: zId,
      title: zOptText(200).default(null),
      body: bodyText.default(""),
      occurredAt: zTime.optional(),
      durationMin: z.number().int().min(0).max(24 * 60).optional(), // prettier-ignore
    })
    .refine((v) => v.kind !== "note" || v.body !== "", { message: "A note needs text", path: ["body"] }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const existing = await findAuthored(ctx, id);
    if (existing) return existing;
    const links = await resolveLinks(ctx, input.entity, input.recordId);
    const results = await ctx.db.batch([
      activityInsert(ctx, {
        id,
        kind: input.kind,
        occurredAt: input.occurredAt ?? now,
        ...links,
        title: input.title,
        body: input.body === "" ? null : input.body,
        data: input.durationMin === undefined ? undefined : { durationMin: input.durationMin },
      }),
      sql`SELECT ${SELECT_FULL} FROM activity a WHERE a.id = ${id} AND ${AUTHORED}`,
    ]);
    const row = results[1]?.rows[0];
    if (!row) throw notFound("The timeline entry");
    const created = timelineFromRow(row);
    emit(ctx, "activity.created", { activity: created });
    return created;
  },
});

export const updateActivity = defineService({
  name: "activity.update",
  summary: "Changes a note, a call or a meeting. An email cannot change.",
  permission: "records.write",
  input: z.object({
    id: zId,
    title: zOptText(200).optional(),
    body: bodyText.optional(),
    occurredAt: zTime.optional(),
    durationMin: z.number().int().min(0).max(24 * 60).nullable().optional(), // prettier-ignore
  }),
  run: async (ctx, input) => {
    const current = await findAuthored(ctx, input.id);
    if (!current || current.kind === "email") throw notFound("The timeline entry");
    const set: Record<string, unknown> = {};
    if (input.title !== undefined) set.title = input.title;
    if (input.body !== undefined) {
      if (current.kind === "note" && input.body === "") throw invalidField("body", "A note needs text");
      set.body = input.body === "" ? null : input.body;
    }
    if (input.occurredAt !== undefined) set.occurredAt = input.occurredAt;
    if (input.durationMin !== undefined) {
      const data = { ...current.data };
      if (input.durationMin === null) delete data.durationMin;
      else data.durationMin = input.durationMin;
      set.data = Object.keys(data).length === 0 ? null : JSON.stringify(data);
    }
    if (Object.keys(set).length === 0) return current;
    const statement: Sql = updateStatement("activity", current.id, set);
    const results = await ctx.db.batch([
      // The kind test lets the database use the partial index on the ID.
      sql`${statement} AND kind IN ('note', 'call', 'meeting')`,
      sql`SELECT ${SELECT_FULL} FROM activity a WHERE a.id = ${current.id} AND ${AUTHORED}`,
      // Any member can change the entry of another member. The audit log keeps the text from before.
      auditInsert(ctx, "activity_updated", `Changed a ${current.kind}`, snapshot(current)),
    ]);
    const row = results[1]?.rows[0];
    if (!row) throw notFound("The timeline entry");
    return timelineFromRow(row);
  },
});

/**
 * The inbox list shows the last message of a conversation. After a delete, the newest message that is left
 * gives the time, the direction and the preview. Without a message, the preview is empty.
 */
function conversationAfterDelete(conversationId: string, deletedIn: boolean, now: number): Sql[] {
  const flat = sql`trim(replace(replace(replace(COALESCE(a.body, ''), char(13), ' '), char(10), ' '), char(9), ' '))`;
  const left = sql`EXISTS (SELECT 1 FROM activity WHERE conversationId = ${conversationId})`;
  return [
    sql`UPDATE conversations SET (lastMessageAt, lastDirection, preview) = (
          SELECT a.createdAt, COALESCE(json_extract(a.data, '$.direction'), 'in'), substr(${flat}, 1, ${INBOX_PREVIEW_MAX})
          FROM activity a WHERE a.conversationId = ${conversationId} ORDER BY a.pk DESC LIMIT 1),
          updatedAt = ${now}
        WHERE id = ${conversationId} AND ${left}`,
    // The deleted customer message was possibly the unread one. When a reply of a member is now the newest
    // message, nothing waits for the team. A flag that a member set by hand stays after other deletes.
    ...(deletedIn
      ? [sql`UPDATE conversations SET unread = 0 WHERE id = ${conversationId} AND lastDirection = 'out'`]
      : []),
    sql`UPDATE conversations SET preview = '', unread = 0, updatedAt = ${now}
        WHERE id = ${conversationId} AND NOT ${left}`,
  ];
}

export const deleteActivity = defineService({
  name: "activity.delete",
  summary: "Deletes a note, a call, a meeting or an email from the timeline.",
  permission: "records.write",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const current = await findAuthored(ctx, id);
    if (!current) throw notFound("The timeline entry");
    // A reply of the inbox that is being sent. Its request needs the row to finish (D-143).
    if (current.data?.sending === true && ctx.clock.now() - current.createdAt < REPLY_SEND_WINDOW_MS) {
      throw new AppError("conflict", 409, "This reply is being sent. Try again in a minute.");
    }
    await ctx.db.batch([
      sql`DELETE FROM activity WHERE id = ${id} AND kind IN ('note', 'call', 'meeting', 'email')`,
      auditInsert(ctx, "activity_deleted", `Deleted a ${current.kind}`, snapshot(current)),
      ...(current.conversationId
        ? conversationAfterDelete(current.conversationId, current.data?.direction === "in", ctx.clock.now())
        : []),
    ]);
    return { deleted: 1 };
  },
});

/** The index `activity_unmatched` has exactly this condition. */
const UNMATCHED = sql`a.kind = 'email' AND a.personId IS NULL AND a.companyId IS NULL AND a.dealId IS NULL
  AND a.conversationId IS NULL`;

export const listUnmatchedEmails = defineService({
  name: "emails.unmatched",
  summary: "Lists the logged emails that match no person, newest first.",
  permission: "records.read",
  input: z.object({ cursor: zCursor, limit: zLimit }),
  run: async (ctx, input): Promise<Page<TimelineItem>> => {
    const cursor = decodeCursor(input.cursor, cursorSchema);
    const after = cursor ? sql`AND (a.occurredAt, a.pk) < (${cursor.t}, ${cursor.pk})` : sql``;
    const rows = await ctx.db.all(
      sql`SELECT ${SELECT} FROM activity a WHERE ${UNMATCHED} ${after}
          ORDER BY a.occurredAt DESC, a.pk DESC LIMIT ${input.limit + 1}`,
    );
    const page = rows.slice(0, input.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(timelineFromRow),
      nextCursor:
        rows.length > input.limit && last ? encodeCursor({ t: last.occurredAt, pk: last.pk }) : null,
    };
  },
});

export const linkEmail = defineService({
  name: "emails.link",
  summary: "Puts an unmatched email on the timeline of a person.",
  permission: "records.write",
  input: z.object({ id: zId, personId: zId }),
  run: async (ctx, input) => {
    const links = await resolveLinks(ctx, "person", input.personId);
    const results = await ctx.db.batch([
      sql`UPDATE activity AS a SET personId = ${links.personId}, companyId = ${links.companyId}
          WHERE a.id = ${input.id} AND ${UNMATCHED}`,
      authoredQuery(input.id),
    ]);
    if (results[0]?.changes !== 1) throw notFound("The unmatched email");
    const row = results[1]?.rows[0];
    if (!row) throw notFound("The unmatched email");
    return timelineFromRow(row);
  },
});
