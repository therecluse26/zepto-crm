import { z } from "zod";
import { ENTITIES, MAX_FIELDS_PER_ENTITY } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { FIELD_TYPES, type FieldDef, type FieldOption } from "../../shared/types";
import { badRequest, notFound } from "../errors";
import { sql, type Sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { invalidField } from "./records/common";
import { fieldFromRow } from "./records/custom";
import { defineService } from "./service";
import { zId, zText } from "./zod";

const MAX_OPTIONS = 50;
const COLUMNS = sql`id, entity, label, type, options, position, archivedAt`;

const optionsInput = z
  .array(z.object({ id: z.string().min(1).max(40).optional(), label: zText(60) }))
  .min(1)
  .max(MAX_OPTIONS);

/** Gives each new option an ID and refuses two options with the same label. */
function buildOptions(input: z.output<typeof optionsInput>, current: FieldOption[]): FieldOption[] {
  const known = new Set(current.map((option) => option.id));
  const seen = new Set<string>();
  return input.map((option) => {
    const key = option.label.toLowerCase();
    if (seen.has(key)) throw invalidField("options", `The option "${option.label}" is in the list twice`);
    seen.add(key);
    if (option.id !== undefined && !known.has(option.id)) {
      throw invalidField("options", `The option "${option.label}" has an ID that the field does not have`);
    }
    return { id: option.id ?? uuidv7(), label: option.label };
  });
}

const hasOptions = (type: FieldDef["type"]) => type === "select" || type === "multiselect";

export const listFields = defineService({
  name: "fields.list",
  summary: "Lists the custom fields, archived fields included.",
  permission: "config.read",
  input: z.object({ entity: z.enum(ENTITIES).optional() }),
  run: async (ctx, input) => {
    const where = input.entity ? sql`WHERE entity = ${input.entity}` : sql``;
    const rows = await ctx.db.all(
      sql`SELECT ${COLUMNS} FROM field_defs ${where} ORDER BY entity, position, id`,
    );
    return { items: rows.map(fieldFromRow) };
  },
});

export const createField = defineService({
  name: "fields.create",
  summary: "Creates a custom field for people, companies or deals. The type cannot change later.",
  permission: "config.write",
  input: z.object({
    id: zId.optional(),
    entity: z.enum(ENTITIES),
    label: zText(60),
    type: z.enum(FIELD_TYPES),
    options: optionsInput.optional(),
  }),
  run: async (ctx, input): Promise<FieldDef> => {
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const rows = (
      await ctx.db.all(sql`SELECT ${COLUMNS} FROM field_defs WHERE entity = ${input.entity}`)
    ).map(fieldFromRow);
    const same = rows.find((field) => field.id === id);
    if (same) return same;
    const active = rows.filter((field) => field.archivedAt === null);
    if (active.length >= MAX_FIELDS_PER_ENTITY) {
      throw badRequest(`One kind of record can have ${MAX_FIELDS_PER_ENTITY} custom fields at most`);
    }
    if (active.some((field) => field.label.toLowerCase() === input.label.toLowerCase())) {
      throw invalidField("label", "A field with this label exists already");
    }
    if (hasOptions(input.type) && !input.options) throw invalidField("options", "This type needs options");
    if (!hasOptions(input.type) && input.options) throw invalidField("options", "This type has no options");
    const options = input.options ? buildOptions(input.options, []) : null;
    const position = Math.max(0, ...rows.map((field) => field.position)) + 1;
    await ctx.db.batch([
      sql`INSERT INTO field_defs (id, entity, label, type, options, position, archivedAt, createdAt)
          VALUES (${id}, ${input.entity}, ${input.label}, ${input.type}, ${options ? JSON.stringify(options) : null},
            ${position}, NULL, ${now})`,
      auditInsert(ctx, "field_created", `Custom field created: ${input.label}`, {
        fieldId: id,
        entity: input.entity,
        type: input.type,
      }),
    ]);
    return {
      id,
      entity: input.entity,
      label: input.label,
      type: input.type,
      options,
      position,
      archivedAt: null,
    };
  },
});

export const updateField = defineService({
  name: "fields.update",
  summary:
    "Renames, archives or moves a custom field, or replaces its options. An option that is left out is removed; records keep the removed value but do not show it.",
  permission: "config.write",
  input: z.object({
    id: zId,
    label: zText(60).optional(),
    options: optionsInput.optional(),
    archived: z.boolean().optional(),
    position: z.number().optional(),
  }),
  run: async (ctx, input): Promise<FieldDef> => {
    const row = await ctx.db.first(sql`SELECT ${COLUMNS} FROM field_defs WHERE id = ${input.id}`);
    if (!row) throw notFound("The field");
    const current = fieldFromRow(row);
    const next: FieldDef = { ...current };
    if (input.label !== undefined) next.label = input.label;
    if (input.position !== undefined) next.position = input.position;
    if (input.archived !== undefined) {
      next.archivedAt = input.archived ? (current.archivedAt ?? ctx.clock.now()) : null;
    }
    if (input.options !== undefined) {
      if (!hasOptions(current.type)) throw invalidField("options", "This type has no options");
      next.options = buildOptions(input.options, current.options ?? []);
    }
    const others = (
      await ctx.db.all(
        sql`SELECT ${COLUMNS} FROM field_defs WHERE entity = ${current.entity} AND archivedAt IS NULL AND id <> ${current.id}`,
      )
    ).map(fieldFromRow);
    if (next.archivedAt === null) {
      if (others.some((field) => field.label.toLowerCase() === next.label.toLowerCase())) {
        throw invalidField("label", "A field with this label exists already");
      }
      if (current.archivedAt !== null && others.length >= MAX_FIELDS_PER_ENTITY) {
        throw badRequest(`One kind of record can have ${MAX_FIELDS_PER_ENTITY} custom fields at most`);
      }
    }
    if (JSON.stringify(next) === JSON.stringify(current)) return current;
    const statements: Sql[] = [
      sql`UPDATE field_defs SET label = ${next.label}, options = ${next.options ? JSON.stringify(next.options) : null},
          position = ${next.position}, archivedAt = ${next.archivedAt} WHERE id = ${current.id}`,
      auditInsert(ctx, "field_updated", `Custom field changed: ${next.label}`, {
        before: current,
        after: next,
      }),
    ];
    await ctx.db.batch(statements);
    return next;
  },
});

export const deleteField = defineService({
  name: "fields.delete",
  summary:
    "Deletes a custom field. The values stay in the records, hidden; they are not shown again if a new field gets the same label.",
  permission: "config.write",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const row = await ctx.db.first(sql`SELECT ${COLUMNS} FROM field_defs WHERE id = ${id}`);
    if (!row) throw notFound("The field");
    const field = fieldFromRow(row);
    await ctx.db.batch([
      sql`DELETE FROM field_defs WHERE id = ${id}`,
      auditInsert(ctx, "field_deleted", `Custom field deleted: ${field.label}`, { field }),
    ]);
    return { deleted: 1 };
  },
});
