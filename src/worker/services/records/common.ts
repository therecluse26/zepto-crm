import type { Entity } from "../../../shared/config";
import type { FieldChange, FieldDef } from "../../../shared/types";
import type { Ctx } from "../../context";
import { AppError } from "../../errors";
import { ident, join, sql, type Sql } from "../../platform/sql";
import { auditInsert } from "../activity-log";
import { displayCustom } from "./custom";

export const ENTITY_TABLE = { person: "people", company: "companies", deal: "deals" } as const;
export const ENTITY_LINK = { person: "personId", company: "companyId", deal: "dealId" } as const;
export const ENTITY_LABEL = { person: "Person", company: "Company", deal: "Deal" } as const;

export function invalidField(path: string, message: string): AppError {
  return new AppError("validation_failed", 422, "The input is not valid", [{ path, message }]);
}

/** `UPDATE <table> SET a = ?, b = ? WHERE id = ?`. The column names come from the code, never from input. */
export function updateStatement(table: string, id: string, set: Record<string, unknown>): Sql {
  const parts = Object.entries(set).map(([column, value]) => sql`${ident(column)} = ${value}`);
  return sql`UPDATE ${ident(table)} SET ${join(parts, sql`, `)} WHERE id = ${id}`;
}

function same(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null);
}

/**
 * The keys of `patch` whose value is present and differs from `current`. An `undefined` value in a patch
 * means "no change".
 */
export function changedKeys<K extends string>(
  current: Record<string, unknown>,
  patch: Partial<Record<K, unknown>>,
  keys: readonly K[],
): K[] {
  return keys.filter((key) => patch[key] !== undefined && !same(patch[key], current[key]));
}

export function customChanges(
  fields: FieldDef[],
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const field = fields.find((f) => f.id === key);
    if (!field) continue;
    const before = current[key] ?? null;
    if (JSON.stringify(before) === JSON.stringify(value)) continue;
    changes.push({
      field: `custom.${key}`,
      label: field.label,
      from: displayCustom(field, before as never),
      to: displayCustom(field, value as never),
    });
  }
  return changes;
}

/** A statement for a read batch: one row if the ID exists in the table. */
export function existsQuery(
  table: "companies" | "users" | "people" | "deals",
  id: string | null | undefined,
): Sql {
  const nameColumn = table === "people" ? sql`firstName || ' ' || lastName` : sql`name`;
  return sql`SELECT ${nameColumn} AS name FROM ${ident(table)} WHERE id = ${id ?? null}`;
}

/** Statements that remove what hangs on deleted records: tags and tasks. `ids` is a JSON array. */
export function detachStatements(entity: Entity, ids: string): Sql[] {
  return [
    // The key of `record_tags` starts with the tag. See `tagStatements`.
    sql`DELETE FROM record_tags WHERE tagId IN (SELECT id FROM tags) AND entity = ${entity}
        AND recordId IN (SELECT value FROM json_each(${ids}))`,
    sql`DELETE FROM tasks WHERE entity = ${entity} AND recordId IN (SELECT value FROM json_each(${ids}))`,
  ];
}

export function deletedAudit(ctx: Ctx, entity: Entity, records: { id: string; name: string }[]): Sql {
  const names = records.map((r) => r.name).slice(0, 5).join(", "); // prettier-ignore
  return auditInsert(ctx, "record_deleted", `${ENTITY_LABEL[entity]} deleted: ${names}`, { entity, records });
}

export function idList(rows: { id: string }[]): string {
  return JSON.stringify(rows.map((r) => r.id));
}
