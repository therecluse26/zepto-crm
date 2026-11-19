import type { Entity } from "../../../shared/config";
import type { CustomValue, CustomValues, FieldDef, FieldOption } from "../../../shared/types";
import { AppError } from "../../errors";
import type { Database } from "../../platform/ports";
import { sql, type Sql } from "../../platform/sql";
import { isCalendarDate } from "../zod";

export function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string" || text === "") return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function fieldFromRow(row: Record<string, unknown>): FieldDef {
  return {
    id: row.id as string,
    entity: row.entity as Entity,
    label: row.label as string,
    type: row.type as FieldDef["type"],
    options: parseJson<FieldOption[] | null>(row.options, null),
    position: row.position as number,
    archivedAt: (row.archivedAt as number | null) ?? null,
  };
}

/** The active custom fields of one kind of record. At most 50 rows. */
export async function loadFields(db: Database, entity: Entity): Promise<FieldDef[]> {
  const rows = await db.all(
    sql`SELECT id, entity, label, type, options, position, archivedAt FROM field_defs
        WHERE entity = ${entity} AND archivedAt IS NULL ORDER BY position, id`,
  );
  return rows.map(fieldFromRow);
}

function invalid(field: FieldDef, message: string): AppError {
  return new AppError("validation_failed", 422, "The input is not valid", [
    { path: `custom.${field.id}`, message: `${field.label}: ${message}` },
  ]);
}

function checkValue(field: FieldDef, value: unknown): CustomValue {
  if (value === null || value === undefined || value === "") return null;
  switch (field.type) {
    case "text": {
      if (typeof value !== "string") throw invalid(field, "must be text");
      if (value.length > 2000) throw invalid(field, "must have 2,000 characters at most");
      return value.trim() === "" ? null : value.trim();
    }
    case "number": {
      const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
      if (typeof n !== "number" || !Number.isFinite(n)) throw invalid(field, "must be a number");
      return n;
    }
    case "date": {
      if (typeof value !== "string" || !isCalendarDate(value))
        throw invalid(field, "must be a date (YYYY-MM-DD)");
      return value;
    }
    case "url": {
      if (typeof value !== "string" || value.length > 2000) throw invalid(field, "must be a web address");
      let url: URL;
      try {
        url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
      } catch {
        throw invalid(field, "must be a web address");
      }
      // Only web links. A `javascript:` address must never reach a link in the UI.
      if (url.protocol !== "https:" && url.protocol !== "http:")
        throw invalid(field, "must start with https://");
      return url.toString();
    }
    case "select": {
      if (typeof value !== "string" || !field.options?.some((o) => o.id === value)) {
        throw invalid(field, "must be one of the options");
      }
      return value;
    }
    case "multiselect": {
      if (!Array.isArray(value)) throw invalid(field, "must be a list of options");
      const ids = [...new Set(value)];
      for (const id of ids) {
        if (typeof id !== "string" || !field.options?.some((o) => o.id === id)) {
          throw invalid(field, "must contain only options of the field");
        }
      }
      return ids.length === 0 ? null : (ids as string[]);
    }
  }
}

/**
 * Checks a patch of custom values against the field definitions. The result has a value for each key
 * of the patch; null means "remove the value".
 */
export function checkCustom(fields: FieldDef[], patch: Record<string, unknown>): CustomValues {
  const out: CustomValues = {};
  for (const [key, value] of Object.entries(patch)) {
    const field = fields.find((f) => f.id === key);
    if (!field) {
      throw new AppError("validation_failed", 422, "The input is not valid", [
        { path: `custom.${key}`, message: "This custom field does not exist" },
      ]);
    }
    out[key] = checkValue(field, value);
  }
  return out;
}

/** Applies a checked patch. Keys with null are removed, so an empty value uses no space. */
export function mergeCustom(current: CustomValues, patch: CustomValues): CustomValues {
  const merged = new Map(Object.entries(current));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) merged.delete(key);
    else merged.set(key, value);
  }
  return Object.fromEntries(merged);
}

/** A custom value as text for the timeline: the option label, not the option ID. */
export function displayCustom(field: FieldDef, value: CustomValue | undefined): unknown {
  if (value === null || value === undefined) return null;
  const label = (id: string) => field.options?.find((o) => o.id === id)?.label ?? id;
  if (field.type === "select" && typeof value === "string") return label(value);
  if (field.type === "multiselect" && Array.isArray(value)) return value.map(label).join(", ");
  return value;
}

/**
 * Statements that make the tags of one record equal to `tagIds`. Unchanged tags cost no write.
 *
 * The key of `record_tags` starts with the tag. The DELETE names each tag of the workspace, so the
 * database looks up 200 keys at most and does not read the full table.
 */
export function tagStatements(entity: Entity, recordId: string, tagIds: string[]): Sql[] {
  const list = JSON.stringify(tagIds);
  return [
    sql`DELETE FROM record_tags WHERE tagId IN (SELECT id FROM tags) AND entity = ${entity}
        AND recordId = ${recordId} AND tagId NOT IN (SELECT value FROM json_each(${list}))`,
    sql`INSERT OR IGNORE INTO record_tags (tagId, entity, recordId)
        SELECT value, ${entity}, ${recordId} FROM json_each(${list})`,
  ];
}

/** Counts how many of the given tags exist. A statement for a read batch. */
export function tagsExistQuery(tagIds: string[]): Sql {
  return sql`SELECT COUNT(*) AS n FROM tags WHERE id IN (SELECT value FROM json_each(${JSON.stringify(tagIds)}))`;
}
