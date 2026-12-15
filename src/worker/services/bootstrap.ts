import { z } from "zod";
import { PRODUCT_NAME } from "../../shared/config";
import type { Bootstrap, Tag, UserRef, Workspace } from "../../shared/types";
import { forbidden } from "../errors";
import type { Database } from "../platform/ports";
import { sql } from "../platform/sql";
import { inboxAddressesQuery, resolveInbox } from "./inbox-addresses";
import { assemblePipelines, pipelineQueries } from "./pipelines";
import { fieldFromRow, parseJson } from "./records/custom";
import { defineService } from "./service";
import { viewFromRow, viewsQuery } from "./views";

const DEFAULT_WORKSPACE: Workspace = { name: PRODUCT_NAME, currency: "USD" };

export async function loadWorkspace(db: Database): Promise<Workspace> {
  const row = await db.first<{ value: string }>(sql`SELECT value FROM settings WHERE key = 'workspace'`);
  return { ...DEFAULT_WORKSPACE, ...parseJson<Partial<Workspace>>(row?.value, {}) };
}

export const bootstrap = defineService({
  name: "bootstrap.get",
  summary:
    "Returns what a client needs at the start: the caller, the workspace, users, pipelines, custom fields and tags.",
  permission: "me.read",
  input: z.object({}),
  run: async (ctx): Promise<Bootstrap> => {
    if (ctx.principal.kind !== "user") throw forbidden();
    const { user, via, scope } = ctx.principal;
    const [users, pipelines, stages, fields, tags, workspace, views, inbox] = await ctx.db.batch([
      sql`SELECT id, email, name, role, status FROM users ORDER BY name, id`,
      ...pipelineQueries(),
      sql`SELECT id, entity, label, type, options, position, archivedAt FROM field_defs
          WHERE archivedAt IS NULL ORDER BY entity, position, id`,
      sql`SELECT id, name, color FROM tags ORDER BY name, id`,
      sql`SELECT value FROM settings WHERE key = 'workspace'`,
      viewsQuery(user.id),
      inboxAddressesQuery(),
    ]);
    const settings = resolveInbox(ctx.config, inbox?.rows[0]?.value);
    return {
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
      via,
      scope,
      environment: ctx.config.environment,
      workspace: { ...DEFAULT_WORKSPACE, ...parseJson<Partial<Workspace>>(workspace?.rows[0]?.value, {}) },
      users: (users?.rows ?? []) as unknown as UserRef[],
      pipelines: assemblePipelines(pipelines?.rows ?? [], stages?.rows ?? []),
      fields: (fields?.rows ?? []).map(fieldFromRow),
      tags: (tags?.rows ?? []) as unknown as Tag[],
      views: (views?.rows ?? []).map(viewFromRow),
      inbox: { ...settings, address: settings.replyFrom, sending: ctx.mail.enabled },
    };
  },
});
