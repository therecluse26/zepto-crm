import { z } from "zod";
import { SCAN_LIMIT, type Entity } from "../../../shared/config";
import type { FieldDef, Page } from "../../../shared/types";
import type { Ctx } from "../../context";
import { decodeCursor, encodeCursor } from "../../db/cursor";
import {
  compileFilter,
  filterInput,
  type FieldResolver,
  type FieldSpec,
  type FieldType,
  type SpecialField,
} from "../../db/filter";
import { AppError, badRequest } from "../../errors";
import { and, ident, sql, type Sql } from "../../platform/sql";
import { zCursor, zLimit } from "../zod";
import { loadFields } from "./custom";

/**
 * The list engine for people, companies and deals. Every list request reads a bounded number of rows.
 * docs/free-tier-budget.md explains the limits.
 *
 * It has two modes:
 *
 * - **Window mode** needs a sort that an index gives (name, date created). It walks the index from the
 *   cursor. Without a filter it reads one page. With a filter it examines the next SCAN_LIMIT rows and
 *   returns the matches. The response says `partial: true` if the window ended before the page filled.
 *
 * - **Small-set mode** works with every sort and every filter. It needs a candidate set of SCAN_LIMIT
 *   rows at most: the whole table, or the rows that an indexed condition selects (company, pipeline,
 *   tag…). It sorts the candidates in the database and pages with an offset.
 *
 * A request that fits neither mode gets the error `too_many_rows`, with advice for the user.
 */

export interface ListField extends FieldSpec {
  /** The indexed column that gives the order of this field, if one exists. `id` is date created. */
  sortKey?: string;
  /** The expression to sort by, if it is not `expr`. */
  sortExpr?: Sql;
}

export interface EntityDef<T> {
  entity: Entity;
  table: "people" | "companies" | "deals";
  /** The select list. It uses the table alias `t`. */
  select: Sql;
  fields: Record<string, ListField>;
  /** Filter keys that are not a column, for example "deals of this person". */
  special?: Record<string, SpecialField>;
  defaultSort: { field: string; dir: "asc" | "desc" };
  fromRow(row: Record<string, unknown>): T;
}

export const listInput = z.object({
  filter: filterInput,
  sort: z.string().max(80).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  cursor: zCursor,
  limit: zLimit,
});
export type ListInput = z.output<typeof listInput>;

const cursorSchema = z.union([
  z.object({ m: z.literal("k"), k: z.union([z.string(), z.number()]), id: z.string() }),
  z.object({ m: z.literal("o"), o: z.number().int().min(0).max(SCAN_LIMIT) }),
]);

const CUSTOM_TYPES: Record<FieldDef["type"], FieldType> = {
  text: "text",
  url: "text",
  number: "number",
  date: "date",
  select: "enum",
  multiselect: "multi",
};

function tagField(entity: Entity): SpecialField {
  return {
    compile(op, value) {
      if (op === "empty") return sql`t.tagIds = '[]'`;
      if (op === "notEmpty") return sql`t.tagIds <> '[]'`;
      if ((op !== "has" && op !== "hasNot") || typeof value !== "string") {
        throw new AppError(
          "validation_failed",
          422,
          'A tag filter needs the operator "has" or "hasNot" and a tag ID',
        );
      }
      const match = sql`t.id IN (SELECT recordId FROM record_tags WHERE tagId = ${value} AND entity = ${entity})`;
      return op === "has" ? match : sql`NOT ${match}`;
    },
    narrow: (op) => op === "has",
  };
}

export function fieldResolver(def: EntityDef<unknown>, custom: FieldDef[]): FieldResolver {
  return (field) => {
    if (field === "tag") return tagField(def.entity);
    if (def.special && Object.hasOwn(def.special, field)) return def.special[field] ?? null;
    if (field.startsWith("custom.")) {
      const found = custom.find((f) => f.id === field.slice("custom.".length));
      if (!found) return null;
      // The path is a bound parameter. The field ID never becomes SQL text.
      return { expr: sql`json_extract(t.custom, ${`$."${found.id}"`})`, type: CUSTOM_TYPES[found.type] };
    }
    return Object.hasOwn(def.fields, field) ? (def.fields[field] ?? null) : null;
  };
}

export async function listRecords<T>(ctx: Ctx, def: EntityDef<T>, input: ListInput): Promise<Page<T>> {
  const usesCustom =
    (input.sort?.startsWith("custom.") ?? false) || JSON.stringify(input.filter ?? null).includes('"custom.');
  const resolve = fieldResolver(def, usesCustom ? await loadFields(ctx.db, def.entity) : []);
  const { narrow, other } = compileFilter(input.filter, resolve);

  const sortField = input.sort ?? def.defaultSort.field;
  const dir = input.dir ?? (input.sort === undefined ? def.defaultSort.dir : "asc");
  const sortSpec = resolve(sortField);
  if (!sortSpec || "compile" in sortSpec || sortSpec.type === "multi") {
    throw new AppError("validation_failed", 422, `The list cannot be sorted by "${sortField}"`);
  }
  const listField = Object.hasOwn(def.fields, sortField) ? def.fields[sortField] : undefined;
  const keyColumn = listField?.sortKey;
  const sortExpr = listField?.sortExpr ?? sortSpec.expr;

  const cursor = decodeCursor(input.cursor, cursorSchema);
  const { limit } = input;
  const table = ident(def.table);
  const direction = dir === "asc" ? sql`ASC` : sql`DESC`;

  const finish = (
    rows: Record<string, unknown>[],
    next: (last: Record<string, unknown>) => unknown,
  ): Page<T> => {
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map((row) => def.fromRow(row)),
      nextCursor: more && last ? encodeCursor(next(last)) : null,
    };
  };

  const windowMode = async (key: string): Promise<Page<T>> => {
    if (cursor && cursor.m !== "k") throw badRequest("The cursor does not match the sort");
    const single = key === "id";
    const k = ident(`t.${key}`);
    const compare = dir === "asc" ? sql`>` : sql`<`;
    const after = !cursor
      ? sql`1`
      : single
        ? sql`t.id ${compare} ${cursor.id}`
        : sql`(${k}, t.id) ${compare} (${cursor.k}, ${cursor.id})`;
    const order = single
      ? sql`ORDER BY t.id ${direction}`
      : sql`ORDER BY ${k} ${direction}, t.id ${direction}`;
    const toCursor = (row: Record<string, unknown>) => ({ m: "k", k: row._k, id: row.id });
    const conditions = [...narrow, ...other];

    if (conditions.length === 0) {
      const rows = await ctx.db.all(
        sql`SELECT ${def.select}, ${k} AS _k FROM ${table} AS t WHERE ${after} ${order} LIMIT ${limit + 1}`,
      );
      return finish(rows, toCursor);
    }

    // Examine the next SCAN_LIMIT rows of the index. The second statement finds where that window ends.
    const [matches, end] = await ctx.db.batch([
      sql`SELECT ${def.select}, ${k} AS _k
          FROM (SELECT * FROM ${table} AS t WHERE ${after} ${order} LIMIT ${SCAN_LIMIT}) AS t
          WHERE ${and(conditions)} ${order} LIMIT ${limit + 1}`,
      sql`SELECT ${k} AS _k, t.id AS id FROM ${table} AS t WHERE ${after} ${order} LIMIT 1 OFFSET ${SCAN_LIMIT - 1}`,
    ]);
    const rows = matches?.rows ?? [];
    if (rows.length > limit) return finish(rows, toCursor);
    const windowEnd = end?.rows[0];
    return {
      items: rows.map((row) => def.fromRow(row)),
      nextCursor: windowEnd ? encodeCursor(toCursor(windowEnd)) : null,
      ...(windowEnd ? { partial: true } : {}),
    };
  };

  /** Returns null if the candidate set is larger than SCAN_LIMIT. */
  const smallSetMode = async (offset: number, checkSize: boolean): Promise<Page<T> | null> => {
    const candidates = sql`(SELECT * FROM ${table} AS t WHERE ${and(narrow)} LIMIT ${SCAN_LIMIT + 1}) AS t`;
    const value = sortSpec.type === "text" ? sql`${sortExpr} COLLATE NOCASE` : sortExpr;
    // Empty values are last in both directions.
    const order = sql`ORDER BY (${sortExpr} IS NULL OR ${sortExpr} = '') ASC, ${value} ${direction}, t.id ${direction}`;
    const pageQuery = sql`SELECT ${def.select} FROM ${candidates} WHERE ${and(other)} ${order} LIMIT ${limit + 1} OFFSET ${offset}`;
    const next = () => ({ m: "o", o: offset + limit });

    if (!checkSize) return finish(await ctx.db.all(pageQuery), next);
    const [size, page] = await ctx.db.batch([
      sql`SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${table} AS t WHERE ${and(narrow)} LIMIT ${SCAN_LIMIT + 1})`,
      pageQuery,
    ]);
    if (((size?.rows[0]?.n as number | undefined) ?? 0) > SCAN_LIMIT) return null;
    return finish(page?.rows ?? [], next);
  };

  if (cursor?.m === "o") {
    const page = await smallSetMode(cursor.o, false);
    if (page) return page;
  }
  if (keyColumn !== undefined && (narrow.length === 0 || cursor?.m === "k")) return windowMode(keyColumn);

  const small = await smallSetMode(0, true);
  if (small) return small;
  if (keyColumn !== undefined) return windowMode(keyColumn);
  throw new AppError(
    "too_many_rows",
    422,
    `This sort works for ${SCAN_LIMIT} records at most. Add a filter on a company, an owner, a pipeline or a tag, or sort by name or by date created.`,
  );
}
