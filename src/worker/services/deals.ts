import { z } from "zod";
import { SCAN_LIMIT } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { personName } from "../../shared/normalize";
import type { Board, CustomValues, Deal, DealStatus, FieldChange } from "../../shared/types";
import { actorId } from "../auth/principal";
import type { Ctx } from "../context";
import { AppError, notFound } from "../errors";
import { sql, type Sql } from "../platform/sql";
import { activityInsert } from "./activity-log";
import { assemblePipelines, pipelineQueries, requireStage } from "./pipelines";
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
import { zId, zOptDate, zOptText, zText } from "./zod";

const SELECT = sql`t.id, t.name, t.pipelineId, t.stageId, t.status, t.value, t.ownerId, t.companyId, t.expectedCloseDate,
  t.outcomeReason, t.closedAt, t.position, t.stageEnteredAt, t.custom, t.tagIds, t.createdAt, t.updatedAt,
  (SELECT c.name FROM companies c WHERE c.id = t.companyId) AS companyName`;

function fromRow(row: Record<string, unknown>): Deal {
  return {
    id: row.id as string,
    name: row.name as string,
    pipelineId: row.pipelineId as string,
    stageId: row.stageId as string,
    status: row.status as DealStatus,
    value: row.value as number,
    ownerId: (row.ownerId as string | null) ?? null,
    companyId: (row.companyId as string | null) ?? null,
    companyName: (row.companyName as string | null) ?? null,
    expectedCloseDate: (row.expectedCloseDate as string | null) ?? null,
    outcomeReason: (row.outcomeReason as string | null) ?? null,
    closedAt: (row.closedAt as number | null) ?? null,
    position: row.position as number,
    stageEnteredAt: row.stageEnteredAt as number,
    custom: parseJson<CustomValues>(row.custom, {}),
    tagIds: parseJson<string[]>(row.tagIds, []),
    createdAt: row.createdAt as number,
    updatedAt: row.updatedAt as number,
  };
}

export const dealDef: EntityDef<Deal> = {
  entity: "deal",
  table: "deals",
  select: SELECT,
  fields: {
    name: { expr: sql`t.name`, type: "text" },
    pipelineId: { expr: sql`t.pipelineId`, type: "ref", narrow: true },
    stageId: { expr: sql`t.stageId`, type: "ref" },
    status: { expr: sql`t.status`, type: "enum" },
    value: { expr: sql`t.value`, type: "number" },
    ownerId: { expr: sql`t.ownerId`, type: "ref", narrow: true },
    companyId: { expr: sql`t.companyId`, type: "ref", narrow: true },
    expectedCloseDate: { expr: sql`t.expectedCloseDate`, type: "date" },
    closedAt: { expr: sql`t.closedAt`, type: "time" },
    createdAt: { expr: sql`t.createdAt`, type: "time", sortKey: "id" },
    updatedAt: { expr: sql`t.updatedAt`, type: "time" },
  },
  special: {
    // The deals of one person.
    personId: {
      compile(op, value) {
        if (op !== "eq" || typeof value !== "string") {
          throw new AppError(
            "validation_failed",
            422,
            'The field "personId" needs the operator "eq" and a person ID',
          );
        }
        return sql`t.id IN (SELECT dealId FROM deal_people WHERE personId = ${value})`;
      },
      narrow: () => true,
    },
  },
  defaultSort: { field: "createdAt", dir: "desc" },
  fromRow,
};

const LABELS = {
  name: "Name",
  value: "Value",
  ownerId: "Owner",
  companyId: "Company",
  expectedCloseDate: "Expected close date",
  outcomeReason: "Reason",
} as const;
const COLUMNS = ["name", "value", "ownerId", "companyId", "expectedCloseDate", "outcomeReason"] as const;

/** Up to 10 trillion minor units. The value stays an exact integer in JavaScript and in SQLite. */
const valueInput = z.number().int().min(0).max(10_000_000_000_000);
const customInput = z.record(z.string().max(60), z.unknown());
const tagIdsInput = z.array(zId).max(50);
const personIdsInput = z.array(zId).max(20);

export const listDeals = defineService({
  name: "deals.list",
  summary: "Lists deals. Supports a filter, a sort and a cursor.",
  permission: "records.read",
  input: listInput,
  run: (ctx, input) => listRecords(ctx, dealDef, input),
});

function peopleOfDealQuery(dealId: string): Sql {
  return sql`SELECT p.id, p.firstName, p.lastName, p.email FROM deal_people dp JOIN people p ON p.id = dp.personId
             WHERE dp.dealId = ${dealId} ORDER BY p.sortName`;
}

function toPeople(rows: Record<string, unknown>[]): { id: string; name: string }[] {
  return rows.map((r) => ({
    id: r.id as string,
    name: personName(r as { firstName: string; lastName: string; email: string | null }),
  }));
}

export async function findDeal(ctx: Ctx, id: string): Promise<Deal | null> {
  const [deal, people] = await ctx.db.batch([
    sql`SELECT ${SELECT} FROM deals AS t WHERE t.id = ${id}`,
    peopleOfDealQuery(id),
  ]);
  const row = deal?.rows[0];
  return row ? { ...fromRow(row), people: toPeople(people?.rows ?? []) } : null;
}

export const getDeal = defineService({
  name: "deals.get",
  summary: "Returns one deal with its people.",
  permission: "records.read",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const deal = await findDeal(ctx, id);
    if (!deal) throw notFound("The deal");
    return deal;
  },
});

/** The position after the last open deal of a stage. One drag or one create writes one row. */
function endOfStage(pipelineId: string, stageId: string): Sql {
  return sql`(SELECT COALESCE(MAX(position), 0) + 1 FROM deals WHERE pipelineId = ${pipelineId} AND status = 'open' AND stageId = ${stageId})`;
}

function personLinkStatements(dealId: string, personIds: string[]): Sql[] {
  const list = JSON.stringify(personIds);
  return [
    sql`DELETE FROM deal_people WHERE dealId = ${dealId} AND personId NOT IN (SELECT value FROM json_each(${list}))`,
    sql`INSERT OR IGNORE INTO deal_people (dealId, personId) SELECT ${dealId}, value FROM json_each(${list})`,
  ];
}

function peopleExistQuery(personIds: string[]): Sql {
  return sql`SELECT COUNT(*) AS n FROM people WHERE id IN (SELECT value FROM json_each(${JSON.stringify(personIds)}))`;
}

export const createDeal = defineService({
  name: "deals.create",
  summary:
    "Creates an open deal. Without a pipeline it goes to the first pipeline; without a stage, to the first stage. The client may set the ID (UUIDv7).",
  permission: "records.write",
  input: z.object({
    id: zId.optional(),
    name: zText(200),
    pipelineId: zId.optional(),
    stageId: zId.optional(),
    value: valueInput.default(0),
    ownerId: zId.nullable().optional(),
    companyId: zId.nullable().default(null),
    personIds: personIdsInput.default([]),
    expectedCloseDate: zOptDate.default(null),
    custom: customInput.default({}),
    tagIds: tagIdsInput.default([]),
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const ownerId = input.ownerId === undefined ? actorId(ctx.principal) : input.ownerId;
    const fields = Object.keys(input.custom).length > 0 ? await loadFields(ctx.db, "deal") : [];
    const custom = mergeCustom({}, checkCustom(fields, input.custom));

    const [existing, pipelineRows, stageRows, company, owner, tagCount, peopleCount] = await ctx.db.batch([
      sql`SELECT ${SELECT} FROM deals AS t WHERE t.id = ${id}`,
      ...pipelineQueries(),
      existsQuery("companies", input.companyId),
      existsQuery("users", ownerId),
      tagsExistQuery(input.tagIds),
      peopleExistQuery(input.personIds),
    ]);
    if (existing?.rows[0]) return fromRow(existing.rows[0]);
    const pipelines = assemblePipelines(pipelineRows?.rows ?? [], stageRows?.rows ?? []).filter(
      (p) => p.archivedAt === null,
    );
    const pipelineId = input.pipelineId ?? pipelines[0]?.id;
    if (!pipelineId) throw invalidField("pipelineId", "The workspace has no pipeline");
    const stage = requireStage(pipelines, pipelineId, input.stageId);
    if (input.companyId && !company?.rows[0]) throw invalidField("companyId", "This company does not exist");
    if (ownerId && !owner?.rows[0]) throw invalidField("ownerId", "This user does not exist");
    if ((tagCount?.rows[0]?.n as number) !== input.tagIds.length)
      throw invalidField("tagIds", "A tag does not exist");
    if ((peopleCount?.rows[0]?.n as number) !== new Set(input.personIds).size) {
      throw invalidField("personIds", "A person does not exist");
    }

    const statements: Sql[] = [
      sql`INSERT INTO deals (id, name, pipelineId, stageId, status, value, ownerId, companyId, expectedCloseDate,
            outcomeReason, closedAt, position, stageEnteredAt, custom, tagIds, createdAt, updatedAt)
          VALUES (${id}, ${input.name}, ${pipelineId}, ${stage.id}, 'open', ${input.value}, ${ownerId}, ${input.companyId},
            ${input.expectedCloseDate}, NULL, NULL, ${endOfStage(pipelineId, stage.id)}, ${now},
            ${JSON.stringify(custom)}, ${JSON.stringify(input.tagIds)}, ${now}, ${now})`,
    ];
    if (input.personIds.length > 0) statements.push(...personLinkStatements(id, input.personIds));
    if (input.tagIds.length > 0) statements.push(...tagStatements("deal", id, input.tagIds));
    statements.push(
      activityInsert(ctx, {
        kind: "created",
        dealId: id,
        companyId: input.companyId,
        data: { entity: "deal" },
      }),
      sql`SELECT ${SELECT} FROM deals AS t WHERE t.id = ${id}`,
      peopleOfDealQuery(id),
    );
    const results = await ctx.db.batch(statements);
    const row = results[results.length - 2]?.rows[0];
    if (!row) throw notFound("The deal");
    const deal = { ...fromRow(row), people: toPeople(results[results.length - 1]?.rows ?? []) };
    emit(ctx, "deal.created", { deal });
    return deal;
  },
});

export const updateDeal = defineService({
  name: "deals.update",
  summary:
    "Changes a deal. A new `stageId` moves it; `position` sets its place in the stage. `status` closes it as won or lost, or opens it again.",
  permission: "records.write",
  input: z.object({
    id: zId,
    name: zText(200).optional(),
    pipelineId: zId.optional(),
    stageId: zId.optional(),
    position: z.number().optional(),
    status: z.enum(["open", "won", "lost"]).optional(),
    outcomeReason: zOptText(500).optional(),
    value: valueInput.optional(),
    ownerId: zId.nullable().optional(),
    companyId: zId.nullable().optional(),
    personIds: personIdsInput.optional(),
    expectedCloseDate: zOptDate.optional(),
    custom: customInput.optional(),
    tagIds: tagIdsInput.optional(),
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const fields =
      input.custom && Object.keys(input.custom).length > 0 ? await loadFields(ctx.db, "deal") : [];

    const [dealRows, linkRows, pipelineRows, stageRows, company, owner, tagCount, peopleCount] =
      await ctx.db.batch([
        sql`SELECT ${SELECT} FROM deals AS t WHERE t.id = ${input.id}`,
        peopleOfDealQuery(input.id),
        ...pipelineQueries(),
        existsQuery("companies", input.companyId),
        existsQuery("users", input.ownerId),
        tagsExistQuery(input.tagIds ?? []),
        peopleExistQuery(input.personIds ?? []),
      ]);
    const row = dealRows?.rows[0];
    if (!row) throw notFound("The deal");
    const current = fromRow(row);
    const currentPeople = toPeople(linkRows?.rows ?? []);
    const pipelines = assemblePipelines(pipelineRows?.rows ?? [], stageRows?.rows ?? []);

    const changed = changedKeys(current as unknown as Record<string, unknown>, input, COLUMNS);
    if (changed.includes("companyId") && input.companyId && !company?.rows[0]) {
      throw invalidField("companyId", "This company does not exist");
    }
    if (changed.includes("ownerId") && input.ownerId && !owner?.rows[0]) {
      throw invalidField("ownerId", "This user does not exist");
    }
    const tagsChanged =
      input.tagIds !== undefined &&
      JSON.stringify([...input.tagIds].sort()) !== JSON.stringify([...current.tagIds].sort());
    if (tagsChanged && (tagCount?.rows[0]?.n as number) !== input.tagIds?.length) {
      throw invalidField("tagIds", "A tag does not exist");
    }
    const peopleChanged =
      input.personIds !== undefined &&
      JSON.stringify([...new Set(input.personIds)].sort()) !==
        JSON.stringify(currentPeople.map((p) => p.id).sort());
    if (peopleChanged && (peopleCount?.rows[0]?.n as number) !== new Set(input.personIds).size) {
      throw invalidField("personIds", "A person does not exist");
    }

    const next: Deal = { ...current };
    const set: Record<string, unknown> = {};
    const changes: FieldChange[] = [];
    const statements: Sql[] = [];
    const events: Sql[] = [];

    for (const key of changed) {
      const value = input[key] as string | number | null;
      set[key] = value;
      (next as unknown as Record<string, unknown>)[key] = value;
      if (key === "companyId") {
        const name = (company?.rows[0]?.name as string | undefined) ?? null;
        changes.push({ field: key, label: LABELS[key], from: current.companyName, to: name });
        next.companyName = name;
      } else {
        changes.push({ field: key, label: LABELS[key], from: current[key], to: value });
      }
    }

    // Stage and pipeline.
    const pipelineId = input.pipelineId ?? current.pipelineId;
    const pipelineChanged = pipelineId !== current.pipelineId;
    const stage = requireStage(
      pipelines,
      pipelineId,
      input.stageId ?? (pipelineChanged ? undefined : current.stageId),
    );
    const stageChanged = stage.id !== current.stageId;
    if (pipelineChanged) set.pipelineId = pipelineId;
    if (stageChanged) {
      const from = pipelines.flatMap((p) => p.stages).find((s) => s.id === current.stageId);
      set.stageId = stage.id;
      set.stageEnteredAt = now;
      next.pipelineId = pipelineId;
      next.stageId = stage.id;
      next.stageEnteredAt = now;
      events.push(
        activityInsert(ctx, {
          kind: "stage_changed",
          dealId: current.id,
          companyId: next.companyId,
          data: {
            fromStageId: current.stageId,
            toStageId: stage.id,
            fromStage: from?.name ?? null,
            toStage: stage.name,
          },
        }),
      );
    }
    if (input.position !== undefined && input.position !== current.position) {
      set.position = input.position;
      next.position = input.position;
    } else if (stageChanged) {
      set.position = endOfStage(pipelineId, stage.id);
    }

    // Outcome.
    if (input.status !== undefined && input.status !== current.status) {
      set.status = input.status;
      next.status = input.status;
      if (input.status === "open") {
        set.closedAt = null;
        set.outcomeReason = null;
        set.stageEnteredAt = now;
        next.closedAt = null;
        next.outcomeReason = null;
        next.stageEnteredAt = now;
        if (set.position === undefined) set.position = endOfStage(pipelineId, stage.id);
        events.push(activityInsert(ctx, { kind: "reopened", dealId: current.id, companyId: next.companyId }));
      } else {
        set.closedAt = now;
        next.closedAt = now;
        events.push(
          activityInsert(ctx, {
            kind: input.status,
            dealId: current.id,
            companyId: next.companyId,
            data: { reason: next.outcomeReason, value: next.value },
          }),
        );
      }
    }
    // The reason is part of the won or lost entry, so it is not a field change too.
    const fieldChanges = changes.filter((c) => !(c.field === "outcomeReason" && set.status !== undefined));
    if (next.status === "open" && next.outcomeReason !== null) {
      throw invalidField("outcomeReason", "Only a closed deal has a reason");
    }

    const customPatch = input.custom ? checkCustom(fields, input.custom) : {};
    const customDiff = customChanges(fields, current.custom, customPatch);
    if (customDiff.length > 0) {
      next.custom = mergeCustom(current.custom, customPatch);
      set.custom = JSON.stringify(next.custom);
      fieldChanges.push(...customDiff);
    }
    if (tagsChanged) {
      next.tagIds = input.tagIds ?? [];
      set.tagIds = JSON.stringify(next.tagIds);
      statements.push(...tagStatements("deal", current.id, next.tagIds));
    }
    if (peopleChanged) statements.push(...personLinkStatements(current.id, input.personIds ?? []));

    if (Object.keys(set).length === 0 && statements.length === 0)
      return { ...current, people: currentPeople };
    set.updatedAt = now;
    if (fieldChanges.length > 0) {
      events.push(
        activityInsert(ctx, {
          kind: "updated",
          dealId: current.id,
          companyId: next.companyId,
          data: { changes: fieldChanges },
        }),
      );
    }

    const results = await ctx.db.batch([
      updateStatement("deals", current.id, set),
      ...statements,
      ...events,
      sql`SELECT ${SELECT} FROM deals AS t WHERE t.id = ${current.id}`,
      peopleOfDealQuery(current.id),
    ]);
    const after = results[results.length - 2]?.rows[0];
    if (!after) throw notFound("The deal");
    const deal = { ...fromRow(after), people: toPeople(results[results.length - 1]?.rows ?? []) };
    // One change sends one event: the most specific one.
    const event =
      set.status === "won"
        ? "deal.won"
        : set.status === "lost"
          ? "deal.lost"
          : stageChanged
            ? "deal.stage_changed"
            : "deal.updated";
    emit(ctx, event, { deal });
    return deal;
  },
});

export function deleteDealsStatements(ids: string): Sql[] {
  const inList = sql`IN (SELECT value FROM json_each(${ids}))`;
  return [
    sql`DELETE FROM deal_people WHERE dealId ${inList}`,
    sql`DELETE FROM activity WHERE dealId ${inList}`,
    ...detachStatements("deal", ids),
    sql`DELETE FROM deals WHERE id ${inList}`,
  ];
}

export const deleteDeals = defineService({
  name: "deals.delete",
  summary: "Deletes deals with their timeline entries and tasks. This cannot be undone.",
  permission: "records.delete",
  input: z.object({ ids: z.array(zId).min(1).max(100) }),
  run: async (ctx, { ids }) => {
    const rows = await ctx.db.all<{ id: string; name: string }>(
      sql`SELECT id, name FROM deals WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
    );
    if (rows.length === 0) return { deleted: 0 };
    await ctx.db.batch([
      ...deleteDealsStatements(JSON.stringify(rows.map((r) => r.id))),
      deletedAudit(ctx, "deal", rows),
    ]);
    emit(ctx, "deal.deleted", { ids: rows.map((r) => r.id) });
    return { deleted: rows.length };
  },
});

export const deleteDeal = defineService({
  name: "deals.deleteOne",
  summary: "Deletes one deal with its timeline entries and tasks. This cannot be undone.",
  permission: "records.delete",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const result = await deleteDeals(ctx, { ids: [id] });
    if (result.deleted === 0) throw notFound("The deal");
    return result;
  },
});

export const getBoard = defineService({
  name: "pipelines.board",
  summary: "Returns the open deals of one pipeline, in board order.",
  permission: "records.read",
  input: z.object({ id: zId }),
  run: async (ctx, { id }): Promise<Board> => {
    const [pipelineRows, stageRows, deals] = await ctx.db.batch([
      ...pipelineQueries(),
      sql`SELECT ${SELECT} FROM deals AS t WHERE t.pipelineId = ${id} AND t.status = 'open'
          ORDER BY t.stageId, t.position LIMIT ${SCAN_LIMIT + 1}`,
    ]);
    const pipeline = assemblePipelines(pipelineRows?.rows ?? [], stageRows?.rows ?? []).find(
      (p) => p.id === id,
    );
    if (!pipeline) throw notFound("The pipeline");
    const rows = deals?.rows ?? [];
    return {
      pipeline,
      deals: rows.slice(0, SCAN_LIMIT).map(fromRow),
      truncated: rows.length > SCAN_LIMIT,
    };
  },
});
