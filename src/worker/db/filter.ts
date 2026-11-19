import { z } from "zod";
import { FILTER_OPS, type Condition, type Filter, type FilterOp } from "../../shared/types";
import { AppError } from "../errors";
import { and, or, sql, type Sql } from "../platform/sql";

/**
 * The filter compiler. It turns a validated filter tree into SQL conditions.
 *
 * Rules that keep it safe:
 * - A field key is looked up in a fixed list (`FieldResolver`). An unknown key is an error. The key never
 *   becomes part of the SQL text.
 * - Every value is a bound parameter. A custom field path is a bound parameter too.
 * - No LIKE: D1 limits a LIKE pattern to 50 bytes. `instr()` does the same work with no pattern syntax.
 */

const MAX_DEPTH = 4;
const MAX_CONDITIONS = 30;

const conditionSchema = z.object({
  field: z.string().min(1).max(80),
  op: z.enum(FILTER_OPS),
  value: z
    .union([z.string().max(500), z.number(), z.array(z.string().max(80)).max(100), z.null()])
    .optional(),
});

export const filterSchema: z.ZodType<Filter> = z.lazy(() =>
  z.union([
    conditionSchema,
    z.object({ and: z.array(filterSchema).max(MAX_CONDITIONS) }).strict(),
    z.object({ or: z.array(filterSchema).max(MAX_CONDITIONS) }).strict(),
    z.object({ not: filterSchema }).strict(),
  ]),
);

/** A filter in a query string is JSON text. In a JSON body it is an object. */
export const filterInput = z
  .preprocess((value) => {
    if (typeof value !== "string") return value;
    if (value === "") return undefined;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }, filterSchema.optional())
  .optional();

export type FieldType = "text" | "number" | "date" | "time" | "ref" | "enum" | "multi";

export interface FieldSpec {
  /** The SQL expression of the value. It uses the table alias `t`. */
  expr: Sql;
  type: FieldType;
  /** True when an index answers `field = value`. Such a condition can narrow the scan. */
  narrow?: boolean;
}

/** Special fields that are not a column: a condition on them compiles with its own SQL. */
export interface SpecialField {
  compile(op: FilterOp, value: Condition["value"]): Sql;
  narrow?: (op: FilterOp) => boolean;
}

export type FieldResolver = (field: string) => FieldSpec | SpecialField | null;

const OPS: Record<FieldType, readonly FilterOp[]> = {
  text: ["eq", "neq", "contains", "starts", "empty", "notEmpty"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "empty", "notEmpty"],
  date: ["eq", "neq", "gt", "gte", "lt", "lte", "empty", "notEmpty"],
  time: ["gt", "gte", "lt", "lte", "empty", "notEmpty"],
  ref: ["eq", "neq", "in", "empty", "notEmpty"],
  enum: ["eq", "neq", "in", "empty", "notEmpty"],
  multi: ["has", "hasNot", "empty", "notEmpty"],
};

export function opsFor(type: FieldType): readonly FilterOp[] {
  return OPS[type];
}

function invalid(message: string): AppError {
  return new AppError("validation_failed", 422, message);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COMPARE = { gt: sql`>`, gte: sql`>=`, lt: sql`<`, lte: sql`<=` } as const;

function compileCondition(c: Condition, spec: FieldSpec): Sql {
  const { expr, type } = spec;
  if (!OPS[type].includes(c.op))
    throw invalid(`The operator "${c.op}" does not work on the field "${c.field}"`);
  const v = c.value;

  if (c.op === "empty") {
    return type === "multi"
      ? sql`(${expr} IS NULL OR json_array_length(${expr}) = 0)`
      : sql`(${expr} IS NULL OR ${expr} = '')`;
  }
  if (c.op === "notEmpty") {
    return type === "multi"
      ? sql`(${expr} IS NOT NULL AND json_array_length(${expr}) > 0)`
      : sql`(${expr} IS NOT NULL AND ${expr} <> '')`;
  }
  if (v === undefined || v === null) throw invalid(`The field "${c.field}" needs a value`);

  switch (type) {
    case "text": {
      if (typeof v !== "string") throw invalid(`The field "${c.field}" needs text`);
      const needle = v.toLowerCase();
      if (c.op === "eq") return sql`lower(${expr}) = ${needle}`;
      if (c.op === "neq") return sql`(${expr} IS NULL OR lower(${expr}) <> ${needle})`;
      if (c.op === "contains") return sql`instr(lower(${expr}), ${needle}) > 0`;
      return sql`instr(lower(${expr}), ${needle}) = 1`;
    }
    case "number":
    case "time": {
      if (typeof v !== "number") throw invalid(`The field "${c.field}" needs a number`);
      if (c.op === "eq") return sql`${expr} = ${v}`;
      if (c.op === "neq") return sql`(${expr} IS NULL OR ${expr} <> ${v})`;
      return sql`${expr} ${COMPARE[c.op as keyof typeof COMPARE]} ${v}`;
    }
    case "date": {
      if (typeof v !== "string" || !DATE.test(v))
        throw invalid(`The field "${c.field}" needs a date (YYYY-MM-DD)`);
      if (c.op === "eq") return sql`${expr} = ${v}`;
      if (c.op === "neq") return sql`(${expr} IS NULL OR ${expr} <> ${v})`;
      return sql`${expr} ${COMPARE[c.op as keyof typeof COMPARE]} ${v}`;
    }
    case "ref":
    case "enum": {
      if (c.op === "in") {
        if (!Array.isArray(v)) throw invalid(`The field "${c.field}" needs a list`);
        return sql`${expr} IN (SELECT value FROM json_each(${JSON.stringify(v)}))`;
      }
      if (typeof v !== "string") throw invalid(`The field "${c.field}" needs one value`);
      if (c.op === "eq") return sql`${expr} = ${v}`;
      return sql`(${expr} IS NULL OR ${expr} <> ${v})`;
    }
    case "multi": {
      if (typeof v !== "string") throw invalid(`The field "${c.field}" needs one value`);
      const has = sql`EXISTS (SELECT 1 FROM json_each(${expr}) WHERE value = ${v})`;
      return c.op === "has" ? has : sql`NOT ${has}`;
    }
  }
}

function isCondition(f: Filter): f is Condition {
  return "field" in f;
}

function isSpecial(spec: FieldSpec | SpecialField): spec is SpecialField {
  return "compile" in spec;
}

export interface CompiledFilter {
  /** Conditions that an index answers. They select the candidate rows. */
  narrow: Sql[];
  /** All other conditions. The database tests them on each candidate row. */
  other: Sql[];
}

export function compileFilter(filter: Filter | undefined, resolve: FieldResolver): CompiledFilter {
  const out: CompiledFilter = { narrow: [], other: [] };
  if (!filter) return out;
  let count = 0;

  const one = (c: Condition): { sql: Sql; narrow: boolean } => {
    if (++count > MAX_CONDITIONS) throw invalid(`A filter can have ${MAX_CONDITIONS} conditions at most`);
    const spec = resolve(c.field);
    if (!spec) throw invalid(`The field "${c.field}" does not exist`);
    if (isSpecial(spec)) return { sql: spec.compile(c.op, c.value), narrow: spec.narrow?.(c.op) ?? false };
    return { sql: compileCondition(c, spec), narrow: spec.narrow === true && c.op === "eq" };
  };

  const tree = (f: Filter, depth: number): Sql => {
    if (depth > MAX_DEPTH) throw invalid("The filter has too many levels");
    if (isCondition(f)) return one(f).sql;
    if ("and" in f) return and(f.and.map((child) => tree(child, depth + 1)));
    if ("or" in f) return or(f.or.map((child) => tree(child, depth + 1)));
    return sql`NOT ${tree(f.not, depth + 1)}`;
  };

  // Only a condition at the top level of an AND can narrow the scan.
  const top: Filter[] = !isCondition(filter) && "and" in filter ? filter.and : [filter];
  for (const part of top) {
    if (isCondition(part)) {
      const compiled = one(part);
      (compiled.narrow ? out.narrow : out.other).push(compiled.sql);
    } else {
      out.other.push(tree(part, 1));
    }
  }
  return out;
}
