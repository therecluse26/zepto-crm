import { z } from "zod";
import { uuidv7 } from "../../shared/id";
import { personName, sortName } from "../../shared/normalize";
import type { CustomValues, FieldChange, Person } from "../../shared/types";
import { actorId } from "../auth/principal";
import type { Ctx } from "../context";
import { conflict, notFound } from "../errors";
import { sql, type Sql } from "../platform/sql";
import { activityInsert } from "./activity-log";
import {
  changedKeys,
  customChanges,
  deletedAudit,
  detachStatements,
  existsQuery,
  invalidField,
  updateStatement,
} from "./records/common";
import {
  checkCustom,
  loadFields,
  mergeCustom,
  parseJson,
  tagsExistQuery,
  tagStatements,
} from "./records/custom";
import { listInput, listRecords, type EntityDef } from "./records/list";
import { emit } from "./events";
import { defineService } from "./service";
import { zId, zOptEmail, zOptText } from "./zod";

const SELECT = sql`t.id, t.firstName, t.lastName, t.email, t.phone, t.title, t.companyId, t.ownerId, t.custom,
  t.tagIds, t.createdAt, t.updatedAt, (SELECT c.name FROM companies c WHERE c.id = t.companyId) AS companyName`;

function fromRow(row: Record<string, unknown>): Person {
  const firstName = row.firstName as string;
  const lastName = row.lastName as string;
  const email = (row.email as string | null) ?? null;
  return {
    id: row.id as string,
    firstName,
    lastName,
    name: personName({ firstName, lastName, email }),
    email,
    phone: (row.phone as string | null) ?? null,
    title: (row.title as string | null) ?? null,
    companyId: (row.companyId as string | null) ?? null,
    companyName: (row.companyName as string | null) ?? null,
    ownerId: (row.ownerId as string | null) ?? null,
    custom: parseJson<CustomValues>(row.custom, {}),
    tagIds: parseJson<string[]>(row.tagIds, []),
    createdAt: row.createdAt as number,
    updatedAt: row.updatedAt as number,
  };
}

export const personDef: EntityDef<Person> = {
  entity: "person",
  table: "people",
  select: SELECT,
  fields: {
    name: {
      expr: sql`(t.firstName || ' ' || t.lastName)`,
      type: "text",
      sortKey: "sortName",
      sortExpr: sql`t.sortName`,
    },
    firstName: { expr: sql`t.firstName`, type: "text" },
    lastName: { expr: sql`t.lastName`, type: "text" },
    email: { expr: sql`t.email`, type: "text" },
    phone: { expr: sql`t.phone`, type: "text" },
    title: { expr: sql`t.title`, type: "text" },
    companyId: { expr: sql`t.companyId`, type: "ref", narrow: true },
    ownerId: { expr: sql`t.ownerId`, type: "ref" },
    createdAt: { expr: sql`t.createdAt`, type: "time", sortKey: "id" },
    updatedAt: { expr: sql`t.updatedAt`, type: "time" },
  },
  defaultSort: { field: "name", dir: "asc" },
  fromRow,
};

const LABELS = {
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  phone: "Phone",
  title: "Job title",
  companyId: "Company",
  ownerId: "Owner",
} as const;
const COLUMNS = ["firstName", "lastName", "email", "phone", "title", "companyId", "ownerId"] as const;

const nameText = z.string().trim().max(120);
const customInput = z.record(z.string().max(60), z.unknown());
const tagIdsInput = z.array(zId).max(50);

export const listPeople = defineService({
  name: "people.list",
  summary: "Lists people. Supports a filter, a sort and a cursor.",
  permission: "records.read",
  input: listInput,
  run: (ctx, input) => listRecords(ctx, personDef, input),
});

/**
 * A statement for a read batch: the person who has this address, as the primary address or as an extra
 * address. Each part is one lookup in an index.
 */
export function emailOwnerQuery(email: string | null): Sql {
  return sql`SELECT id AS personId FROM people WHERE email = ${email}
    UNION ALL SELECT personId FROM person_emails WHERE email = ${email}`;
}

export async function findPerson(ctx: Ctx, id: string): Promise<Person | null> {
  const row = await ctx.db.first(sql`SELECT ${SELECT} FROM people AS t WHERE t.id = ${id}`);
  return row ? fromRow(row) : null;
}

export const getPerson = defineService({
  name: "people.get",
  summary: "Returns one person.",
  permission: "records.read",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const person = await findPerson(ctx, id);
    if (!person) throw notFound("The person");
    return person;
  },
});

export const createPerson = defineService({
  name: "people.create",
  summary:
    "Creates a person. The client may set the ID (UUIDv7); a second request with the same ID returns the first result.",
  permission: "records.write",
  input: z
    .object({
      id: zId.optional(),
      firstName: nameText.default(""),
      lastName: nameText.default(""),
      email: zOptEmail.default(null),
      phone: zOptText(60).default(null),
      title: zOptText(160).default(null),
      companyId: zId.nullable().default(null),
      ownerId: zId.nullable().optional(),
      custom: customInput.default({}),
      tagIds: tagIdsInput.default([]),
    })
    .refine((v) => v.firstName !== "" || v.lastName !== "" || v.email !== null, {
      message: "A person needs a name or an email",
      path: ["firstName"],
    }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const ownerId = input.ownerId === undefined ? actorId(ctx.principal) : input.ownerId;
    const fields = Object.keys(input.custom).length > 0 ? await loadFields(ctx.db, "person") : [];
    const custom = mergeCustom({}, checkCustom(fields, input.custom));

    const [existing, emailOwner, company, owner, tagCount] = await ctx.db.batch([
      sql`SELECT ${SELECT} FROM people AS t WHERE t.id = ${id}`,
      emailOwnerQuery(input.email),
      existsQuery("companies", input.companyId),
      existsQuery("users", ownerId),
      tagsExistQuery(input.tagIds),
    ]);
    if (existing?.rows[0]) return fromRow(existing.rows[0]);
    const taken = emailOwner?.rows[0]?.personId as string | undefined;
    if (taken) throw conflict("A person with this email exists", { field: "email", existingId: taken });
    if (input.companyId && !company?.rows[0]) throw invalidField("companyId", "This company does not exist");
    if (ownerId && !owner?.rows[0]) throw invalidField("ownerId", "This user does not exist");
    if ((tagCount?.rows[0]?.n as number) !== input.tagIds.length)
      throw invalidField("tagIds", "A tag does not exist");

    const statements: Sql[] = [
      sql`INSERT INTO people (id, firstName, lastName, sortName, email, phone, title, companyId, ownerId, custom, tagIds, createdAt, updatedAt)
          VALUES (${id}, ${input.firstName}, ${input.lastName}, ${sortName(input.firstName, input.lastName, input.email)},
            ${input.email}, ${input.phone}, ${input.title}, ${input.companyId}, ${ownerId},
            ${JSON.stringify(custom)}, ${JSON.stringify(input.tagIds)}, ${now}, ${now})`,
    ];
    if (input.tagIds.length > 0) statements.push(...tagStatements("person", id, input.tagIds));
    statements.push(
      activityInsert(ctx, {
        kind: "created",
        personId: id,
        companyId: input.companyId,
        data: { entity: "person" },
      }),
    );
    await ctx.db.batch(statements);

    const created = fromRow({
      ...input,
      id,
      ownerId,
      custom: JSON.stringify(custom),
      tagIds: JSON.stringify(input.tagIds),
      companyName: company?.rows[0]?.name ?? null,
      createdAt: now,
      updatedAt: now,
    });
    emit(ctx, "person.created", { person: created });
    return created;
  },
});

export const updatePerson = defineService({
  name: "people.update",
  summary: "Changes fields of a person. Only the given fields change. The timeline gets one entry.",
  permission: "records.write",
  input: z.object({
    id: zId,
    firstName: nameText.optional(),
    lastName: nameText.optional(),
    email: zOptEmail.optional(),
    phone: zOptText(60).optional(),
    title: zOptText(160).optional(),
    companyId: zId.nullable().optional(),
    ownerId: zId.nullable().optional(),
    custom: customInput.optional(),
    tagIds: tagIdsInput.optional(),
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const current = await findPerson(ctx, input.id);
    if (!current) throw notFound("The person");
    const changed = changedKeys(current as unknown as Record<string, unknown>, input, COLUMNS);
    const has = (key: (typeof COLUMNS)[number]) => changed.includes(key);

    const fields =
      input.custom && Object.keys(input.custom).length > 0 ? await loadFields(ctx.db, "person") : [];
    const customPatch = input.custom ? checkCustom(fields, input.custom) : {};
    const customDiff = customChanges(fields, current.custom, customPatch);
    const tagsChanged =
      input.tagIds !== undefined &&
      JSON.stringify([...input.tagIds].sort()) !== JSON.stringify([...current.tagIds].sort());

    const [emailOwner, company, owner, tagCount] = await ctx.db.batch([
      emailOwnerQuery(has("email") ? (input.email ?? null) : null),
      existsQuery("companies", has("companyId") ? input.companyId : null),
      existsQuery("users", has("ownerId") ? input.ownerId : null),
      tagsExistQuery(tagsChanged ? (input.tagIds ?? []) : []),
    ]);
    const taken = emailOwner?.rows[0]?.personId as string | undefined;
    if (taken && taken !== current.id) {
      throw conflict("A person with this email exists", { field: "email", existingId: taken });
    }
    if (has("companyId") && input.companyId && !company?.rows[0]) {
      throw invalidField("companyId", "This company does not exist");
    }
    if (has("ownerId") && input.ownerId && !owner?.rows[0])
      throw invalidField("ownerId", "This user does not exist");
    if (tagsChanged && (tagCount?.rows[0]?.n as number) !== input.tagIds?.length) {
      throw invalidField("tagIds", "A tag does not exist");
    }

    const next = { ...current };
    const set: Record<string, unknown> = {};
    const changes: FieldChange[] = [];
    for (const key of changed) {
      const value = input[key] as string | null;
      set[key] = value;
      (next as Record<string, unknown>)[key] = value;
      if (key === "companyId") {
        const name = (company?.rows[0]?.name as string | undefined) ?? null;
        changes.push({ field: key, label: LABELS[key], from: current.companyName, to: name });
        next.companyName = name;
      } else {
        changes.push({ field: key, label: LABELS[key], from: current[key], to: value });
      }
    }
    if (customDiff.length > 0) {
      next.custom = mergeCustom(current.custom, customPatch);
      set.custom = JSON.stringify(next.custom);
      changes.push(...customDiff);
    }
    if (tagsChanged) {
      next.tagIds = input.tagIds ?? [];
      set.tagIds = JSON.stringify(next.tagIds);
    }
    if (Object.keys(set).length === 0) return current;

    if (has("firstName") || has("lastName") || has("email")) {
      set.sortName = sortName(next.firstName, next.lastName, next.email);
      if (next.firstName === "" && next.lastName === "" && next.email === null) {
        throw invalidField("firstName", "A person needs a name or an email");
      }
    }
    set.updatedAt = now;
    next.updatedAt = now;
    next.name = personName(next);

    const statements: Sql[] = [updateStatement("people", current.id, set)];
    // An extra address of the person can become the primary address. It then leaves the extra addresses.
    if (has("email") && next.email) {
      statements.unshift(
        sql`DELETE FROM person_emails WHERE email = ${next.email} AND personId = ${current.id}`,
      );
    }
    if (tagsChanged) statements.push(...tagStatements("person", current.id, next.tagIds));
    if (changes.length > 0) {
      statements.push(
        activityInsert(ctx, {
          kind: "updated",
          personId: current.id,
          companyId: next.companyId,
          data: { changes },
        }),
      );
    }
    await ctx.db.batch(statements);
    emit(ctx, "person.updated", { person: next });
    return next;
  },
});

/**
 * Statements that delete people and all that belongs to them. `ids` is a JSON array of person IDs.
 * An inbox conversation is not part of the person: it stays, with its emails, and loses the link.
 */
export function deletePeopleStatements(ids: string): Sql[] {
  const inList = sql`IN (SELECT value FROM json_each(${ids}))`;
  return [
    sql`DELETE FROM person_emails WHERE personId ${inList}`,
    sql`DELETE FROM deal_people WHERE personId ${inList}`,
    sql`UPDATE activity SET personId = NULL, companyId = NULL WHERE personId ${inList} AND conversationId IS NOT NULL`,
    sql`DELETE FROM activity WHERE personId ${inList}`,
    sql`UPDATE conversations SET personId = NULL WHERE personId ${inList}`,
    ...detachStatements("person", ids),
    sql`DELETE FROM people WHERE id ${inList}`,
  ];
}

export const deletePeople = defineService({
  name: "people.delete",
  summary: "Deletes people with their timeline entries and tasks. This cannot be undone.",
  permission: "records.delete",
  input: z.object({ ids: z.array(zId).min(1).max(100) }),
  run: async (ctx, { ids }) => {
    const list = JSON.stringify(ids);
    const rows = await ctx.db.all<{ id: string; firstName: string; lastName: string; email: string | null }>(
      sql`SELECT id, firstName, lastName, email FROM people WHERE id IN (SELECT value FROM json_each(${list}))`,
    );
    if (rows.length === 0) return { deleted: 0 };
    const found = JSON.stringify(rows.map((r) => r.id));
    await ctx.db.batch([
      ...deletePeopleStatements(found),
      deletedAudit(
        ctx,
        "person",
        rows.map((r) => ({ id: r.id, name: personName(r) })),
      ),
    ]);
    emit(ctx, "person.deleted", { ids: rows.map((r) => r.id) });
    return { deleted: rows.length };
  },
});

export const deletePerson = defineService({
  name: "people.deleteOne",
  summary: "Deletes one person with the timeline entries and tasks. This cannot be undone.",
  permission: "records.delete",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const result = await deletePeople(ctx, { ids: [id] });
    if (result.deleted === 0) throw notFound("The person");
    return result;
  },
});
