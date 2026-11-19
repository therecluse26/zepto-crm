import { z } from "zod";
import { ENTITIES, MAX_TAGS } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { TAG_COLORS, type Tag } from "../../shared/types";
import { badRequest, conflict, notFound } from "../errors";
import type { Database } from "../platform/ports";
import { ident, sql, type Sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { ENTITY_TABLE } from "./records/common";
import { defineService } from "./service";
import { zId, zText } from "./zod";

/** A tag on more records than this cannot be deleted in one request. Each record costs 2 rows written. */
export const TAG_DELETE_LIMIT = 5000;

async function loadTags(db: Database): Promise<Tag[]> {
  return (await db.all(sql`SELECT id, name, color FROM tags ORDER BY name, id`)) as unknown as Tag[];
}

function sameName(tags: Tag[], name: string, exceptId?: string): Tag | undefined {
  return tags.find((tag) => tag.id !== exceptId && tag.name.toLowerCase() === name.toLowerCase());
}

export const listTags = defineService({
  name: "tags.list",
  summary: "Lists the tags.",
  permission: "config.read",
  input: z.object({}),
  run: async (ctx) => ({ items: await loadTags(ctx.db) }),
});

export const createTag = defineService({
  name: "tags.create",
  summary: "Creates a tag. Any member can create a tag.",
  permission: "records.write",
  input: z.object({ id: zId.optional(), name: zText(40), color: z.enum(TAG_COLORS).default("gray") }),
  run: async (ctx, input): Promise<Tag> => {
    const now = ctx.clock.now();
    const tags = await loadTags(ctx.db);
    const id = input.id ?? uuidv7(now);
    const same = tags.find((tag) => tag.id === id);
    if (same) return same;
    const existing = sameName(tags, input.name);
    if (existing)
      throw conflict("A tag with this name exists already", { field: "name", existingId: existing.id });
    if (tags.length >= MAX_TAGS) throw badRequest(`A workspace can have ${MAX_TAGS} tags at most`);
    await ctx.db.batch([
      sql`INSERT INTO tags (id, name, color, createdAt) VALUES (${id}, ${input.name}, ${input.color}, ${now})`,
      auditInsert(ctx, "tag_created", `Tag created: ${input.name}`, { tagId: id }),
    ]);
    return { id, name: input.name, color: input.color };
  },
});

export const updateTag = defineService({
  name: "tags.update",
  summary: "Renames a tag or changes its colour.",
  permission: "config.write",
  input: z.object({ id: zId, name: zText(40).optional(), color: z.enum(TAG_COLORS).optional() }),
  run: async (ctx, input): Promise<Tag> => {
    const tags = await loadTags(ctx.db);
    const current = tags.find((tag) => tag.id === input.id);
    if (!current) throw notFound("The tag");
    const next: Tag = { ...current, name: input.name ?? current.name, color: input.color ?? current.color };
    if (next.name === current.name && next.color === current.color) return current;
    const existing = sameName(tags, next.name, current.id);
    if (existing)
      throw conflict("A tag with this name exists already", { field: "name", existingId: existing.id });
    await ctx.db.batch([
      sql`UPDATE tags SET name = ${next.name}, color = ${next.color} WHERE id = ${current.id}`,
      auditInsert(ctx, "tag_updated", `Tag changed: ${next.name}`, { before: current, after: next }),
    ]);
    return next;
  },
});

export const deleteTag = defineService({
  name: "tags.delete",
  summary: `Deletes a tag and removes it from its records. Works for a tag on ${TAG_DELETE_LIMIT} records at most.`,
  permission: "config.write",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const [tagRows, used] = await ctx.db.batch([
      sql`SELECT id, name, color FROM tags WHERE id = ${id}`,
      sql`SELECT COUNT(*) AS n FROM (SELECT 1 FROM record_tags WHERE tagId = ${id} LIMIT ${TAG_DELETE_LIMIT + 1})`,
    ]);
    const tag = tagRows?.rows[0];
    if (!tag) throw notFound("The tag");
    const count = (used?.rows[0]?.n as number | undefined) ?? 0;
    if (count > TAG_DELETE_LIMIT) {
      throw conflict(
        `This tag is on more than ${TAG_DELETE_LIMIT} records. Rename the tag, or remove it from records first.`,
        { limit: TAG_DELETE_LIMIT },
      );
    }
    const statements: Sql[] = ENTITIES.map(
      (entity) => sql`UPDATE ${ident(ENTITY_TABLE[entity])}
        SET tagIds = (SELECT json_group_array(value) FROM json_each(tagIds) WHERE value <> ${id})
        WHERE id IN (SELECT recordId FROM record_tags WHERE tagId = ${id} AND entity = ${entity})`,
    );
    statements.push(
      sql`DELETE FROM record_tags WHERE tagId = ${id}`,
      sql`DELETE FROM tags WHERE id = ${id}`,
      auditInsert(ctx, "tag_deleted", `Tag deleted: ${String(tag.name)}`, { tag, records: count }),
    );
    await ctx.db.batch(statements);
    return { deleted: 1, records: count };
  },
});
