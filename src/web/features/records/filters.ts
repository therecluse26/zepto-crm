/**
 * The filter of a list, as the filter panel edits it: one group of conditions that match "all" or "any".
 * The API accepts nested groups. The panel does not edit those; it offers to clear them.
 */
import type { Entity } from "../../../shared/config";
import type { Condition, Filter, FilterOp } from "../../../shared/types";
import type { Boot } from "../../app/session";
import type { PickOption } from "../../components/Pickers";
import { fieldsFor, type FieldKind } from "./fields";

/** How the panel asks for the value of a condition. */
export type FilterShape = "text" | "number" | "money" | "date" | "time" | "choice" | "multi" | "company";

export interface FilterField {
  /** The key that the API knows: a built-in key, `custom.<fieldId>` or `tag`. */
  key: string;
  label: string;
  shape: FilterShape;
  ops: FilterOp[];
  options: PickOption[];
}

const EMPTY: FilterOp[] = ["empty", "notEmpty"];
const NUMBER_OPS: FilterOp[] = ["eq", "neq", "gt", "gte", "lt", "lte", ...EMPTY];
const OPS: Record<FilterShape, FilterOp[]> = {
  text: ["contains", "eq", "neq", "starts", ...EMPTY],
  number: NUMBER_OPS,
  money: NUMBER_OPS,
  date: ["eq", "lt", "lte", "gt", "gte", ...EMPTY],
  time: ["gte", "lt"],
  choice: ["eq", "neq", ...EMPTY],
  multi: ["has", "hasNot", ...EMPTY],
  company: ["eq", "neq", ...EMPTY],
};

const COMPARE = { eq: "=", neq: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤" } as const;
const IS = { eq: "is", neq: "is not" } as const;
const BLANK = { empty: "is empty", notEmpty: "is not empty" } as const;
const OP_LABELS: Record<FilterShape, Partial<Record<FilterOp, string>>> = {
  text: { contains: "contains", ...IS, starts: "starts with", ...BLANK },
  number: { ...COMPARE, ...BLANK },
  money: { ...COMPARE, ...BLANK },
  date: {
    eq: "is",
    lt: "is before",
    lte: "is on or before",
    gt: "is after",
    gte: "is on or after",
    ...BLANK,
  },
  time: { gte: "is on or after", lt: "is before" },
  choice: { ...IS, ...BLANK },
  multi: { has: "has", hasNot: "does not have", ...BLANK },
  company: { ...IS, ...BLANK },
};

export function opLabel(field: FilterField, op: FilterOp): string {
  return OP_LABELS[field.shape][op] ?? op;
}

const SHAPES: Record<FieldKind, FilterShape> = {
  name: "text",
  text: "text",
  longtext: "text",
  email: "text",
  phone: "text",
  url: "text",
  domain: "text",
  number: "number",
  money: "money",
  date: "date",
  time: "time",
  user: "choice",
  select: "choice",
  stage: "choice",
  status: "choice",
  multiselect: "multi",
  tags: "multi",
  company: "company",
};

const STATUS_OPTIONS: PickOption[] = [
  { id: "open", label: "Open" },
  { id: "won", label: "Won" },
  { id: "lost", label: "Lost" },
];

/** The fields that a list can filter on. `pipelineId` gives the stages for the deal list. */
export function filterFields(entity: Entity, boot: Boot, pipelineId?: string): FilterField[] {
  return fieldsFor(entity, boot)
    .filter((field) => field.show !== "detail")
    .map((field): FilterField => {
      const shape = SHAPES[field.kind];
      let options: PickOption[] = field.options ?? [];
      let ops = OPS[shape];
      if (field.kind === "user") options = boot.users.map((user) => ({ id: user.id, label: user.name }));
      if (field.kind === "tags") {
        options = boot.tags.map((tag) => ({ id: tag.id, label: tag.name, color: tag.color }));
      }
      if (field.kind === "stage") {
        const stages = boot.pipelineById(pipelineId)?.stages ?? [];
        options = stages.map((stage) => ({ id: stage.id, label: stage.name }));
        ops = ["eq", "neq"];
      }
      if (field.kind === "status") {
        options = STATUS_OPTIONS;
        ops = ["eq", "neq"];
      }
      return { key: field.kind === "tags" ? "tag" : field.key, label: field.label, shape, ops, options };
    });
}

export interface FilterDraft {
  mode: "and" | "or";
  rows: Condition[];
}

/** Returns null for a filter that the panel cannot edit: a filter with nested groups. */
export function toDraft(filter: Filter | undefined): FilterDraft | null {
  if (!filter) return { mode: "and", rows: [] };
  if ("field" in filter) return { mode: "and", rows: [filter] };
  const mode = "and" in filter ? "and" : "or" in filter ? "or" : null;
  if (!mode) return null;
  const group = "and" in filter ? filter.and : "or" in filter ? filter.or : [];
  if (!group.every((part): part is Condition => "field" in part)) return null;
  return { mode, rows: group };
}

export const needsValue = (op: FilterOp) => op !== "empty" && op !== "notEmpty";

export function isComplete(row: Condition): boolean {
  return !needsValue(row.op) || (row.value !== undefined && row.value !== null && row.value !== "");
}

/** The filter that the list sends. A row without a value is not part of it. */
export function fromDraft(draft: FilterDraft): Filter {
  const rows = draft.rows.filter(isComplete).map((row): Condition => {
    return needsValue(row.op)
      ? { field: row.field, op: row.op, value: row.value }
      : { field: row.field, op: row.op };
  });
  return draft.mode === "or" ? { or: rows } : { and: rows };
}

export function countConditions(filter: Filter | undefined): number {
  if (!filter) return 0;
  if ("field" in filter) return 1;
  if ("not" in filter) return countConditions(filter.not);
  const group = "and" in filter ? filter.and : filter.or;
  return group.reduce((sum, part) => sum + countConditions(part), 0);
}

/** Two filters are the same when the panel shows the same rows for them. */
export function sameFilter(a: Filter | undefined, b: Filter | undefined): boolean {
  const text = (filter: Filter | undefined) => {
    if (countConditions(filter) === 0) return "";
    const draft = toDraft(filter);
    return JSON.stringify(draft ? fromDraft(draft) : filter);
  };
  return text(a) === text(b);
}

/** Joins the condition of the page with the filter of the user. */
export function joinFilters(...parts: (Filter | undefined)[]): Filter | undefined {
  const real = parts.filter((part): part is Filter => countConditions(part) > 0);
  if (real.length === 0) return undefined;
  return real.length === 1 ? real[0] : { and: real };
}

/** The local day of a time in milliseconds, as the value of a date input. */
export function dayOf(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The first millisecond of a local day. */
export function startOfDay(day: string): number | undefined {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d).getTime();
}
