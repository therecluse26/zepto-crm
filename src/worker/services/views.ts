import { z } from "zod";
import { ENTITIES, MAX_VIEWS } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { SavedView, ViewConfig } from "../../shared/types";
import { isAdmin } from "../auth/policy";
import type { Ctx } from "../context";
import { filterSchema } from "../db/filter";
import { badRequest, forbidden, notFound } from "../errors";
import { sql, type Sql } from "../platform/sql";
import { parseJson } from "./records/custom";
import { defineService } from "./service";
import { zId, zText } from "./zod";

const COLUMNS = sql`id, entity, name, ownerId, shared, config, position`;

const configInput = z
  .strictObject({
    filter: filterSchema.optional(),
    sort: z.string().min(1).max(80).optional(),
    dir: z.enum(["asc", "desc"]).optional(),
    columns: z.array(z.string().min(1).max(80)).min(1).max(60).optional(),
  })
  .refine((config) => JSON.stringify(config).length <= 8000, "The view is too large");

export function viewFromRow(row: Record<string, unknown>): SavedView {
  return {
    id: row.id as string,
    entity: row.entity as SavedView["entity"],
    name: row.name as string,
    ownerId: row.ownerId as string,
    shared: row.shared === 1,
    config: parseJson<ViewConfig>(row.config, {}),
    position: row.position as number,
  };
}

/** A view belongs to one user. A system caller has no views. */
function callerId(ctx: Ctx): string {
  if (ctx.principal.kind !== "user") throw forbidden();
  return ctx.principal.user.id;
}

/** The statement that reads the views a user can see: the user's own views and the shared views. */
export function viewsQuery(userId: string): Sql {
  return sql`SELECT ${COLUMNS} FROM saved_views WHERE ownerId = ${userId} OR shared = 1 ORDER BY entity, position, id`;
}

async function findOwn(ctx: Ctx, id: string): Promise<SavedView> {
  const me = callerId(ctx);
  const row = await ctx.db.first(sql`SELECT ${COLUMNS} FROM saved_views WHERE id = ${id}`);
  const view = row ? viewFromRow(row) : null;
  // A private view of another user does not exist for the caller.
  if (!view || (view.ownerId !== me && !view.shared)) throw notFound("The view");
  if (view.ownerId !== me && !isAdmin(ctx.principal)) {
    throw forbidden("Only the owner of a view or an admin can change it");
  }
  return view;
}

export const listViews = defineService({
  name: "views.list",
  summary: "Lists the saved views of the caller and the shared views.",
  permission: "views.read",
  input: z.object({}),
  run: async (ctx) => ({ items: (await ctx.db.all(viewsQuery(callerId(ctx)))).map(viewFromRow) }),
});

export const createView = defineService({
  name: "views.create",
  summary: "Saves a view: a filter, a sort order and a column choice for one kind of record.",
  permission: "views.write",
  input: z.object({
    id: zId.optional(),
    entity: z.enum(ENTITIES),
    name: zText(60),
    shared: z.boolean().default(false),
    config: configInput,
  }),
  run: async (ctx, input): Promise<SavedView> => {
    const me = callerId(ctx);
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const [existing, stats] = await ctx.db.batch([
      sql`SELECT ${COLUMNS} FROM saved_views WHERE id = ${id}`,
      sql`SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS top FROM saved_views`,
    ]);
    const same = existing?.rows[0];
    if (same) return viewFromRow(same);
    if (((stats?.rows[0]?.n as number | undefined) ?? 0) >= MAX_VIEWS) {
      throw badRequest(`A workspace can have ${MAX_VIEWS} saved views at most`);
    }
    const position = ((stats?.rows[0]?.top as number | undefined) ?? 0) + 1;
    await ctx.db.run(
      sql`INSERT INTO saved_views (id, entity, name, ownerId, shared, config, position, createdAt)
          VALUES (${id}, ${input.entity}, ${input.name}, ${me}, ${input.shared ? 1 : 0},
            ${JSON.stringify(input.config)}, ${position}, ${now})`,
    );
    return {
      id,
      entity: input.entity,
      name: input.name,
      ownerId: me,
      shared: input.shared,
      config: input.config,
      position,
    };
  },
});

export const updateView = defineService({
  name: "views.update",
  summary: "Renames a view, shares it, or replaces its filter, sort order and columns.",
  permission: "views.write",
  input: z.object({
    id: zId,
    name: zText(60).optional(),
    shared: z.boolean().optional(),
    config: configInput.optional(),
  }),
  run: async (ctx, input): Promise<SavedView> => {
    const current = await findOwn(ctx, input.id);
    const next: SavedView = {
      ...current,
      name: input.name ?? current.name,
      shared: input.shared ?? current.shared,
      config: input.config ?? current.config,
    };
    await ctx.db.run(
      sql`UPDATE saved_views SET name = ${next.name}, shared = ${next.shared ? 1 : 0}, config = ${JSON.stringify(next.config)}
          WHERE id = ${current.id}`,
    );
    return next;
  },
});

export const deleteView = defineService({
  name: "views.delete",
  summary: "Deletes a saved view.",
  permission: "views.write",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const current = await findOwn(ctx, id);
    await ctx.db.run(sql`DELETE FROM saved_views WHERE id = ${current.id}`);
    return { deleted: 1 };
  },
});
