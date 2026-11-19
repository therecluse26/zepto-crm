import { z } from "zod";
import { LEAD_DAILY_CAP, MAX_LEAD_FORMS } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { LeadForm } from "../../shared/types";
import { randomSecret, sha256Hex } from "../auth/crypto";
import { utcDay, type Ctx } from "../context";
import { AppError, badRequest, notFound } from "../errors";
import { sql } from "../platform/sql";
import { activityInsert, auditInsert } from "./activity-log";
import { emit } from "./events";
import { findOrCreatePerson } from "./intake";
import { existsQuery, invalidField } from "./records/common";
import { parseJson, tagsExistQuery } from "./records/custom";
import { defineService, parseInput } from "./service";
import { zId, zOptEmail, zOptText, zText } from "./zod";

/**
 * Lead capture: a public endpoint for the contact form of a website. See docs/decisions.md D-100 to
 * D-103. The form key is in the HTML of the website, so it is not a strong secret. The limits protect
 * the write budget: a limit per sender in the isolate, and a limit per form and day in the database.
 */

const KEY_PREFIX = "lf_";
/** Requests that one sender may make to one form in one minute. */
const PER_SENDER_PER_MINUTE = 5;
/** Requests that one isolate accepts for one form in one minute. */
const PER_FORM_PER_MINUTE = 60;

interface Window {
  start: number;
  count: number;
}
const windows = new Map<string, Window>();

/** A fixed window of one minute, in the memory of the isolate. Returns false when the limit is reached. */
export function allowRequest(key: string, limit: number, now: number): boolean {
  if (windows.size > 5000) {
    for (const [k, w] of windows) if (now - w.start >= 60_000) windows.delete(k);
  }
  const window = windows.get(key);
  if (!window || now - window.start >= 60_000) {
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  window.count++;
  return window.count <= limit;
}

/** For tests. */
export function resetRateLimits(): void {
  windows.clear();
}

const optional = (max: number) => zOptText(max).optional().default(null);

const leadInput = z.object({
  key: z.string().trim().min(1).max(200),
  email: zOptEmail.refine((v) => v !== null, "An email address is necessary"),
  name: optional(240),
  firstName: optional(120),
  lastName: optional(120),
  phone: optional(60),
  company: optional(200),
  title: optional(160),
  message: optional(5000),
});

export interface LeadRequest {
  formId: string;
  /** The address of the sender, for the rate limit. */
  sender: string;
  fields: Record<string, unknown>;
}

const tooMany = (message: string) => new AppError("rate_limited", 429, message);

/**
 * Accepts one lead. The answer does not tell if the person was known.
 * The caller is the public route; the form key is the authorisation.
 */
export async function captureLead(ctx: Ctx, request: LeadRequest): Promise<{ ok: true }> {
  // A person does not see the field `website`. A program that fills every field shows itself.
  const trap = request.fields.website;
  if (typeof trap === "string" && trap.trim() !== "") return { ok: true };

  const formId = parseInput(zId, request.formId);
  const now = ctx.clock.now();
  if (
    !allowRequest(`${formId}|${request.sender}`, PER_SENDER_PER_MINUTE, now) ||
    !allowRequest(formId, PER_FORM_PER_MINUTE, now)
  ) {
    throw tooMany("Too many requests. Try again in one minute.");
  }
  const input = parseInput(leadInput, request.fields);

  // One statement checks the key, checks the daily limit and counts the lead.
  const day = utcDay(now);
  const keyHash = await sha256Hex(input.key);
  const claimed = await ctx.db.first<{ name: string; ownerId: string | null; tagIds: string }>(
    sql`UPDATE lead_forms SET dayCount = CASE WHEN day = ${day} THEN dayCount + 1 ELSE 1 END, day = ${day}
        WHERE id = ${formId} AND keyHash = ${keyHash} AND active = 1
          AND (day IS NOT ${day} OR dayCount < dailyCap)
        RETURNING name, ownerId, tagIds`,
  );
  if (!claimed) {
    const form = await ctx.db.first<{ keyHash: string; active: number }>(
      sql`SELECT keyHash, active FROM lead_forms WHERE id = ${formId}`,
    );
    // The same answer for an unknown form, a wrong key and a form that is switched off.
    if (!form || form.active !== 1 || form.keyHash !== keyHash) throw notFound("The form");
    throw tooMany("This form reached its limit for today.");
  }

  const result = await findOrCreatePerson(ctx, input, {
    ownerId: claimed.ownerId,
    tagIds: parseJson<string[]>(claimed.tagIds, []),
  });
  const details = [
    input.company && `Company: ${input.company}`,
    input.title && `Job title: ${input.title}`,
    input.phone && `Phone: ${input.phone}`,
    !result.created && input.name && `Name: ${input.name}`,
  ].filter(Boolean);
  const body = [input.message, details.join("\n")].filter(Boolean).join("\n\n");
  await ctx.db.run(
    activityInsert(ctx, {
      kind: "note",
      personId: result.personId,
      companyId: result.companyId,
      title: `Lead form: ${claimed.name}`,
      body: body === "" ? "The form was sent without a message." : body,
      data: { source: "lead_form", formId },
      actorId: null,
    }),
  );
  emit(ctx, "lead.captured", {
    formId,
    formName: claimed.name,
    personId: result.personId,
    created: result.created,
    fields: { ...input, key: undefined },
  });
  return { ok: true };
}

function fromRow(row: Record<string, unknown>, today: string): LeadForm {
  return {
    id: row.id as string,
    name: row.name as string,
    active: row.active === 1,
    ownerId: (row.ownerId as string | null) ?? null,
    tagIds: parseJson<string[]>(row.tagIds, []),
    dailyCap: row.dailyCap as number,
    today: row.day === today ? (row.dayCount as number) : 0,
    createdAt: row.createdAt as number,
  };
}

const COLUMNS = sql`id, name, active, ownerId, tagIds, dailyCap, day, dayCount, createdAt`;
const capInput = z.number().int().min(1).max(10_000);
const tagIdsInput = z.array(zId).max(20);

async function checkLinks(ctx: Ctx, ownerId: string | null | undefined, tagIds: string[] | undefined) {
  const [owner, tagCount] = await ctx.db.batch([existsQuery("users", ownerId), tagsExistQuery(tagIds ?? [])]);
  if (ownerId && !owner?.rows[0]) throw invalidField("ownerId", "This user does not exist");
  if (tagIds && (tagCount?.rows[0]?.n as number) !== tagIds.length)
    throw invalidField("tagIds", "A tag does not exist");
}

export const listLeadForms = defineService({
  name: "leadForms.list",
  summary: "Lists the lead forms. The form keys are not in the result.",
  permission: "integrations.manage",
  input: z.object({}),
  run: async (ctx) => {
    const today = utcDay(ctx.clock.now());
    const rows = await ctx.db.all(sql`SELECT ${COLUMNS} FROM lead_forms ORDER BY createdAt, id`);
    return { items: rows.map((row) => fromRow(row, today)) };
  },
});

export const createLeadForm = defineService({
  name: "leadForms.create",
  summary: "Creates a lead form. The result has the form key. The key cannot be read again.",
  permission: "integrations.manage",
  input: z.object({
    id: zId.optional(),
    name: zText(80),
    ownerId: zId.nullable().default(null),
    tagIds: tagIdsInput.default([]),
    dailyCap: capInput.default(LEAD_DAILY_CAP),
  }),
  run: async (ctx, input): Promise<LeadForm & { key: string }> => {
    const now = ctx.clock.now();
    await checkLinks(ctx, input.ownerId, input.tagIds);
    const count = await ctx.db.first<{ n: number }>(sql`SELECT COUNT(*) AS n FROM lead_forms`);
    if ((count?.n ?? 0) >= MAX_LEAD_FORMS)
      throw badRequest(`A workspace can have ${MAX_LEAD_FORMS} lead forms at most`);
    const id = input.id ?? uuidv7(now);
    const key = KEY_PREFIX + randomSecret(18);
    await ctx.db.batch([
      sql`INSERT INTO lead_forms (id, name, keyHash, active, ownerId, tagIds, dailyCap, dayCount, createdAt)
          VALUES (${id}, ${input.name}, ${await sha256Hex(key)}, 1, ${input.ownerId},
            ${JSON.stringify(input.tagIds)}, ${input.dailyCap}, 0, ${now})`,
      auditInsert(ctx, "lead_form_created", `Lead form created: ${input.name}`, { formId: id }),
    ]);
    return { id, name: input.name, active: true, ownerId: input.ownerId, tagIds: input.tagIds, dailyCap: input.dailyCap, today: 0, createdAt: now, key }; // prettier-ignore
  },
});

export const updateLeadForm = defineService({
  name: "leadForms.update",
  summary: "Changes the name, the owner, the tags, the daily limit or the state of a lead form.",
  permission: "integrations.manage",
  input: z.object({
    id: zId,
    name: zText(80).optional(),
    ownerId: zId.nullable().optional(),
    tagIds: tagIdsInput.optional(),
    dailyCap: capInput.optional(),
    active: z.boolean().optional(),
  }),
  run: async (ctx, input): Promise<LeadForm> => {
    const row = await ctx.db.first(sql`SELECT ${COLUMNS} FROM lead_forms WHERE id = ${input.id}`);
    if (!row) throw notFound("The lead form");
    const current = fromRow(row, utcDay(ctx.clock.now()));
    await checkLinks(ctx, input.ownerId, input.tagIds);
    const next: LeadForm = {
      ...current,
      name: input.name ?? current.name,
      ownerId: input.ownerId === undefined ? current.ownerId : input.ownerId,
      tagIds: input.tagIds ?? current.tagIds,
      dailyCap: input.dailyCap ?? current.dailyCap,
      active: input.active ?? current.active,
    };
    await ctx.db.batch([
      sql`UPDATE lead_forms SET name = ${next.name}, ownerId = ${next.ownerId}, tagIds = ${JSON.stringify(next.tagIds)},
            dailyCap = ${next.dailyCap}, active = ${next.active ? 1 : 0} WHERE id = ${current.id}`,
      auditInsert(ctx, "lead_form_updated", `Lead form changed: ${next.name}`, {
        formId: current.id,
        before: { ...current, today: undefined },
        after: { ...next, today: undefined },
      }),
    ]);
    return next;
  },
});

export const deleteLeadForm = defineService({
  name: "leadForms.delete",
  summary: "Deletes a lead form. Its address stops to accept leads. The people that it created stay.",
  permission: "integrations.manage",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const row = await ctx.db.first<{ name: string }>(sql`SELECT name FROM lead_forms WHERE id = ${id}`);
    if (!row) throw notFound("The lead form");
    await ctx.db.batch([
      sql`DELETE FROM lead_forms WHERE id = ${id}`,
      auditInsert(ctx, "lead_form_deleted", `Lead form deleted: ${row.name}`, { formId: id }),
    ]);
    return { deleted: 1 };
  },
});
