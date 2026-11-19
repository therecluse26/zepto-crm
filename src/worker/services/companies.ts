import { z } from "zod";
import { uuidv7 } from "../../shared/id";
import { normDomain, normName } from "../../shared/normalize";
import type { Company, CustomValues, FieldChange } from "../../shared/types";
import { actorId } from "../auth/principal";
import type { Ctx } from "../context";
import { notFound } from "../errors";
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
import { zId, zOptText, zText } from "./zod";

const SELECT = sql`t.id, t.name, t.domain, t.phone, t.address, t.ownerId, t.custom, t.tagIds, t.createdAt, t.updatedAt`;

function fromRow(row: Record<string, unknown>): Company {
  return {
    id: row.id as string,
    name: row.name as string,
    domain: (row.domain as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    address: (row.address as string | null) ?? null,
    ownerId: (row.ownerId as string | null) ?? null,
    custom: parseJson<CustomValues>(row.custom, {}),
    tagIds: parseJson<string[]>(row.tagIds, []),
    createdAt: row.createdAt as number,
    updatedAt: row.updatedAt as number,
  };
}

export const companyDef: EntityDef<Company> = {
  entity: "company",
  table: "companies",
  select: SELECT,
  fields: {
    name: { expr: sql`t.name`, type: "text", sortKey: "nameNorm", sortExpr: sql`t.nameNorm` },
    domain: { expr: sql`t.domain`, type: "text" },
    phone: { expr: sql`t.phone`, type: "text" },
    address: { expr: sql`t.address`, type: "text" },
    ownerId: { expr: sql`t.ownerId`, type: "ref" },
    createdAt: { expr: sql`t.createdAt`, type: "time", sortKey: "id" },
    updatedAt: { expr: sql`t.updatedAt`, type: "time" },
  },
  defaultSort: { field: "name", dir: "asc" },
  fromRow,
};

const LABELS = {
  name: "Name",
  domain: "Website",
  phone: "Phone",
  address: "Address",
  ownerId: "Owner",
} as const;
const COLUMNS = ["name", "domain", "phone", "address", "ownerId"] as const;

const domainInput = z
  .string()
  .trim()
  .max(255)
  .nullable()
  .transform((v) => normDomain(v));
const customInput = z.record(z.string().max(60), z.unknown());
const tagIdsInput = z.array(zId).max(50);

export const listCompanies = defineService({
  name: "companies.list",
  summary: "Lists companies. Supports a filter, a sort and a cursor.",
  permission: "records.read",
  input: listInput,
  run: (ctx, input) => listRecords(ctx, companyDef, input),
});

export async function findCompany(ctx: Ctx, id: string): Promise<Company | null> {
  const row = await ctx.db.first(sql`SELECT ${SELECT} FROM companies AS t WHERE t.id = ${id}`);
  return row ? fromRow(row) : null;
}

export const getCompany = defineService({
  name: "companies.get",
  summary: "Returns one company.",
  permission: "records.read",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const company = await findCompany(ctx, id);
    if (!company) throw notFound("The company");
    return company;
  },
});

export const createCompany = defineService({
  name: "companies.create",
  summary:
    "Creates a company. The client may set the ID (UUIDv7); a second request with the same ID returns the first result.",
  permission: "records.write",
  input: z.object({
    id: zId.optional(),
    name: zText(200),
    domain: domainInput.default(null),
    phone: zOptText(60).default(null),
    address: zOptText(500).default(null),
    ownerId: zId.nullable().optional(),
    custom: customInput.default({}),
    tagIds: tagIdsInput.default([]),
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const ownerId = input.ownerId === undefined ? actorId(ctx.principal) : input.ownerId;
    const fields = Object.keys(input.custom).length > 0 ? await loadFields(ctx.db, "company") : [];
    const custom = mergeCustom({}, checkCustom(fields, input.custom));

    const [existing, owner, tagCount] = await ctx.db.batch([
      sql`SELECT ${SELECT} FROM companies AS t WHERE t.id = ${id}`,
      existsQuery("users", ownerId),
      tagsExistQuery(input.tagIds),
    ]);
    if (existing?.rows[0]) return fromRow(existing.rows[0]);
    if (ownerId && !owner?.rows[0]) throw invalidField("ownerId", "This user does not exist");
    if ((tagCount?.rows[0]?.n as number) !== input.tagIds.length)
      throw invalidField("tagIds", "A tag does not exist");

    const statements: Sql[] = [
      sql`INSERT INTO companies (id, name, nameNorm, domain, phone, address, ownerId, custom, tagIds, createdAt, updatedAt)
          VALUES (${id}, ${input.name}, ${normName(input.name)}, ${input.domain}, ${input.phone}, ${input.address},
            ${ownerId}, ${JSON.stringify(custom)}, ${JSON.stringify(input.tagIds)}, ${now}, ${now})`,
    ];
    if (input.tagIds.length > 0) statements.push(...tagStatements("company", id, input.tagIds));
    statements.push(activityInsert(ctx, { kind: "created", companyId: id, data: { entity: "company" } }));
    await ctx.db.batch(statements);

    const created = fromRow({
      ...input,
      id,
      ownerId,
      custom: JSON.stringify(custom),
      tagIds: JSON.stringify(input.tagIds),
      createdAt: now,
      updatedAt: now,
    });
    emit(ctx, "company.created", { company: created });
    return created;
  },
});

export const updateCompany = defineService({
  name: "companies.update",
  summary: "Changes fields of a company. Only the given fields change. The timeline gets one entry.",
  permission: "records.write",
  input: z.object({
    id: zId,
    name: zText(200).optional(),
    domain: domainInput.optional(),
    phone: zOptText(60).optional(),
    address: zOptText(500).optional(),
    ownerId: zId.nullable().optional(),
    custom: customInput.optional(),
    tagIds: tagIdsInput.optional(),
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const current = await findCompany(ctx, input.id);
    if (!current) throw notFound("The company");
    const changed = changedKeys(current as unknown as Record<string, unknown>, input, COLUMNS);

    const fields =
      input.custom && Object.keys(input.custom).length > 0 ? await loadFields(ctx.db, "company") : [];
    const customPatch = input.custom ? checkCustom(fields, input.custom) : {};
    const customDiff = customChanges(fields, current.custom, customPatch);
    const tagsChanged =
      input.tagIds !== undefined &&
      JSON.stringify([...input.tagIds].sort()) !== JSON.stringify([...current.tagIds].sort());

    if (changed.includes("ownerId") || tagsChanged) {
      const [owner, tagCount] = await ctx.db.batch([
        existsQuery("users", changed.includes("ownerId") ? input.ownerId : null),
        tagsExistQuery(tagsChanged ? (input.tagIds ?? []) : []),
      ]);
      if (changed.includes("ownerId") && input.ownerId && !owner?.rows[0]) {
        throw invalidField("ownerId", "This user does not exist");
      }
      if (tagsChanged && (tagCount?.rows[0]?.n as number) !== input.tagIds?.length) {
        throw invalidField("tagIds", "A tag does not exist");
      }
    }

    const next = { ...current };
    const set: Record<string, unknown> = {};
    const changes: FieldChange[] = [];
    for (const key of changed) {
      const value = input[key] as string | null;
      set[key] = value;
      (next as Record<string, unknown>)[key] = value;
      changes.push({ field: key, label: LABELS[key], from: current[key], to: value });
    }
    if (changed.includes("name")) set.nameNorm = normName(next.name);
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
    set.updatedAt = now;
    next.updatedAt = now;

    const statements: Sql[] = [updateStatement("companies", current.id, set)];
    if (tagsChanged) statements.push(...tagStatements("company", current.id, next.tagIds));
    if (changes.length > 0) {
      statements.push(activityInsert(ctx, { kind: "updated", companyId: current.id, data: { changes } }));
    }
    await ctx.db.batch(statements);
    emit(ctx, "company.updated", { company: next });
    return next;
  },
});

/**
 * Statements that delete companies. People and deals of the company stay, without a company.
 * Timeline entries that belong only to the company go; entries of a person or a deal stay there.
 */
export function deleteCompaniesStatements(ids: string, now: number): Sql[] {
  const inList = sql`IN (SELECT value FROM json_each(${ids}))`;
  return [
    sql`UPDATE people SET companyId = NULL, updatedAt = ${now} WHERE companyId ${inList}`,
    sql`UPDATE deals SET companyId = NULL, updatedAt = ${now} WHERE companyId ${inList}`,
    sql`DELETE FROM activity WHERE companyId ${inList} AND personId IS NULL AND dealId IS NULL`,
    sql`UPDATE activity SET companyId = NULL WHERE companyId ${inList}`,
    ...detachStatements("company", ids),
    sql`DELETE FROM companies WHERE id ${inList}`,
  ];
}

export const deleteCompanies = defineService({
  name: "companies.delete",
  summary: "Deletes companies. Their people and deals stay, without a company. This cannot be undone.",
  permission: "records.delete",
  input: z.object({ ids: z.array(zId).min(1).max(100) }),
  run: async (ctx, { ids }) => {
    const rows = await ctx.db.all<{ id: string; name: string }>(
      sql`SELECT id, name FROM companies WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
    );
    if (rows.length === 0) return { deleted: 0 };
    await ctx.db.batch([
      ...deleteCompaniesStatements(JSON.stringify(rows.map((r) => r.id)), ctx.clock.now()),
      deletedAudit(ctx, "company", rows),
    ]);
    emit(ctx, "company.deleted", { ids: rows.map((r) => r.id) });
    return { deleted: rows.length };
  },
});

export const deleteCompany = defineService({
  name: "companies.deleteOne",
  summary: "Deletes one company. Its people and deals stay, without a company. This cannot be undone.",
  permission: "records.delete",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const result = await deleteCompanies(ctx, { ids: [id] });
    if (result.deleted === 0) throw notFound("The company");
    return result;
  },
});
