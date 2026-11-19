import { z } from "zod";
import { MAX_PIPELINES, MAX_STAGES_PER_PIPELINE } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { Pipeline, Stage } from "../../shared/types";
import type { Ctx } from "../context";
import { badRequest, conflict, notFound } from "../errors";
import type { Database } from "../platform/ports";
import { sql, type Sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { invalidField } from "./records/common";
import { defineService } from "./service";
import { zId, zText } from "./zod";

export function pipelineQueries(): [Sql, Sql] {
  return [
    sql`SELECT id, name, position, archivedAt FROM pipelines ORDER BY position, id`,
    sql`SELECT id, pipelineId, name, position FROM stages ORDER BY pipelineId, position, id`,
  ];
}

export function assemblePipelines(
  pipelineRows: Record<string, unknown>[],
  stageRows: Record<string, unknown>[],
): Pipeline[] {
  const stages = stageRows as unknown as Stage[];
  return pipelineRows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    position: row.position as number,
    archivedAt: (row.archivedAt as number | null) ?? null,
    stages: stages.filter((s) => s.pipelineId === row.id),
  }));
}

/** All pipelines with their stages. At most 20 pipelines with 20 stages each. */
export async function loadPipelines(db: Database): Promise<Pipeline[]> {
  const [pipelines, stages] = await db.batch(pipelineQueries());
  return assemblePipelines(pipelines?.rows ?? [], stages?.rows ?? []);
}

export const listPipelines = defineService({
  name: "pipelines.list",
  summary: "Lists the pipelines with their stages.",
  permission: "config.read",
  input: z.object({}),
  run: (ctx) => loadPipelines(ctx.db),
});

const stageNames = z.array(z.object({ name: zText(60) })).min(1).max(MAX_STAGES_PER_PIPELINE); // prettier-ignore

export const createPipeline = defineService({
  name: "pipelines.create",
  summary: "Creates a pipeline with its stages.",
  permission: "config.write",
  input: z.object({ name: zText(60), stages: stageNames }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const existing = await loadPipelines(ctx.db);
    if (existing.length >= MAX_PIPELINES)
      throw badRequest(`A workspace can have ${MAX_PIPELINES} pipelines at most`);
    const id = uuidv7(now);
    const position = Math.max(0, ...existing.map((p) => p.position)) + 1;
    const stages: Stage[] = input.stages.map((s, i) => ({
      id: uuidv7(now),
      pipelineId: id,
      name: s.name,
      position: i + 1,
    }));
    await ctx.db.batch([
      sql`INSERT INTO pipelines (id, name, position, archivedAt, createdAt) VALUES (${id}, ${input.name}, ${position}, NULL, ${now})`,
      ...stages.map(
        (s) => sql`INSERT INTO stages (id, pipelineId, name, position, createdAt)
                   VALUES (${s.id}, ${id}, ${s.name}, ${s.position}, ${now})`,
      ),
      auditInsert(ctx, "pipeline_created", `Pipeline created: ${input.name}`, { pipelineId: id }),
    ]);
    const pipeline: Pipeline = { id, name: input.name, position, archivedAt: null, stages };
    return pipeline;
  },
});

export const updatePipeline = defineService({
  name: "pipelines.update",
  summary:
    "Renames or archives a pipeline, or replaces its stage list. A stage without an ID is new. A stage that is left out is removed; its deals move to the stage in `moveDealsTo`.",
  permission: "config.write",
  input: z.object({
    id: zId,
    name: zText(60).optional(),
    archived: z.boolean().optional(),
    stages: z
      .array(z.object({ id: zId.optional(), name: zText(60) }))
      .min(1)
      .max(MAX_STAGES_PER_PIPELINE)
      .optional(),
    /** Keys are the IDs of removed stages. Values are IDs of stages that stay. */
    moveDealsTo: z.record(zId, zId).default({}),
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const all = await loadPipelines(ctx.db);
    const current = all.find((p) => p.id === input.id);
    if (!current) throw notFound("The pipeline");
    const statements: Sql[] = [];

    if (input.name !== undefined && input.name !== current.name) {
      statements.push(sql`UPDATE pipelines SET name = ${input.name} WHERE id = ${current.id}`);
    }
    if (input.archived !== undefined && input.archived !== (current.archivedAt !== null)) {
      if (input.archived && all.filter((p) => p.archivedAt === null).length <= 1) {
        throw conflict("The workspace needs one active pipeline");
      }
      statements.push(
        sql`UPDATE pipelines SET archivedAt = ${input.archived ? now : null} WHERE id = ${current.id}`,
      );
    }

    if (input.stages) {
      const kept = new Set(input.stages.map((s) => s.id).filter((id): id is string => id !== undefined));
      for (const id of kept) {
        if (!current.stages.some((s) => s.id === id))
          throw invalidField("stages", "A stage does not belong to this pipeline");
      }
      if (kept.size !== input.stages.filter((s) => s.id !== undefined).length) {
        throw invalidField("stages", "A stage is in the list two times");
      }
      const removed = current.stages.filter((s) => !kept.has(s.id));
      if (removed.length > 0) {
        const used = await ctx.db.all<{ stageId: string }>(
          sql`SELECT DISTINCT stageId FROM deals WHERE pipelineId = ${current.id}
              AND stageId IN (SELECT value FROM json_each(${JSON.stringify(removed.map((s) => s.id))}))`,
        );
        for (const { stageId } of used) {
          const target = input.moveDealsTo[stageId];
          const stage = removed.find((s) => s.id === stageId);
          if (!target || !kept.has(target)) {
            throw conflict(`The stage "${stage?.name ?? ""}" has deals. Choose a stage to move them to.`, {
              stageId,
            });
          }
          statements.push(
            sql`UPDATE deals SET stageId = ${target}, stageEnteredAt = ${now}, updatedAt = ${now}
                WHERE pipelineId = ${current.id} AND stageId = ${stageId}`,
          );
        }
        for (const stage of removed) statements.push(sql`DELETE FROM stages WHERE id = ${stage.id}`);
      }
      input.stages.forEach((stage, index) => {
        const position = index + 1;
        const before = current.stages.find((s) => s.id === stage.id);
        if (!before) {
          statements.push(
            sql`INSERT INTO stages (id, pipelineId, name, position, createdAt)
                VALUES (${uuidv7(now)}, ${current.id}, ${stage.name}, ${position}, ${now})`,
          );
        } else if (before.name !== stage.name || before.position !== position) {
          statements.push(
            sql`UPDATE stages SET name = ${stage.name}, position = ${position} WHERE id = ${before.id}`,
          );
        }
      });
    }

    if (statements.length > 0) {
      statements.push(auditInsert(ctx, "pipeline_changed", `Pipeline changed: ${input.name ?? current.name}`, { pipelineId: current.id })); // prettier-ignore
      await ctx.db.batch(statements);
    }
    const after = (await loadPipelines(ctx.db)).find((p) => p.id === current.id);
    if (!after) throw notFound("The pipeline");
    return after;
  },
});

export const deletePipeline = defineService({
  name: "pipelines.delete",
  summary: "Deletes a pipeline that has no deals. Archive a pipeline that has deals.",
  permission: "config.write",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const all = await loadPipelines(ctx.db);
    const current = all.find((p) => p.id === id);
    if (!current) throw notFound("The pipeline");
    if (all.filter((p) => p.archivedAt === null && p.id !== id).length === 0) {
      throw conflict("The workspace needs one active pipeline");
    }
    const used = await ctx.db.first(sql`SELECT 1 AS used FROM deals WHERE pipelineId = ${id} LIMIT 1`);
    if (used) throw conflict("This pipeline has deals. Archive it, or move or delete the deals first.");
    await ctx.db.batch([
      sql`DELETE FROM stages WHERE pipelineId = ${id}`,
      sql`DELETE FROM pipelines WHERE id = ${id}`,
      auditInsert(ctx, "pipeline_deleted", `Pipeline deleted: ${current.name}`, { pipelineId: id }),
    ]);
    return { deleted: 1 };
  },
});

/** The stage of a pipeline, or an error that names the field. */
export function requireStage(pipelines: Pipeline[], pipelineId: string, stageId: string | undefined): Stage {
  const pipeline = pipelines.find((p) => p.id === pipelineId);
  if (!pipeline) throw invalidField("pipelineId", "This pipeline does not exist");
  const stage = stageId === undefined ? pipeline.stages[0] : pipeline.stages.find((s) => s.id === stageId);
  if (!stage) throw invalidField("stageId", "This stage does not belong to the pipeline");
  return stage;
}

export async function requirePipeline(ctx: Ctx, id: string): Promise<Pipeline> {
  const pipeline = (await loadPipelines(ctx.db)).find((p) => p.id === id);
  if (!pipeline) throw notFound("The pipeline");
  return pipeline;
}
