/** The shapes that the REST API returns. The Worker and the web app both use this file. */
import type { Entity } from "./config";

export type Role = "admin" | "member";

export interface UserRef {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: "active" | "disabled";
}

export interface Stage {
  id: string;
  pipelineId: string;
  name: string;
  position: number;
}

export interface Pipeline {
  id: string;
  name: string;
  position: number;
  archivedAt: number | null;
  stages: Stage[];
}

export const FIELD_TYPES = ["text", "number", "date", "select", "multiselect", "url"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldOption {
  id: string;
  label: string;
}

export interface FieldDef {
  id: string;
  entity: Entity;
  label: string;
  type: FieldType;
  options: FieldOption[] | null;
  position: number;
  archivedAt: number | null;
}

export const TAG_COLORS = ["gray", "red", "amber", "green", "blue", "violet", "pink"] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export interface Tag {
  id: string;
  name: string;
  color: TagColor;
}

export type CustomValue = string | number | string[] | null;
export type CustomValues = Record<string, CustomValue>;

export interface Workspace {
  name: string;
  /** ISO 4217 code. Deal values use this one currency. */
  currency: string;
}

/** What a saved view stores. A missing part means the default of the list. */
export interface ViewConfig {
  filter?: Filter;
  sort?: string;
  dir?: "asc" | "desc";
  /** Field keys in display order. */
  columns?: string[];
}

export interface SavedView {
  id: string;
  entity: Entity;
  name: string;
  ownerId: string;
  /** True when all members see the view. */
  shared: boolean;
  config: ViewConfig;
  position: number;
}

export interface Bootstrap {
  user: { id: string; email: string; name: string; role: Role };
  via: "access" | "dev" | "token";
  scope: "full" | "read";
  environment: "production" | "development";
  workspace: Workspace;
  users: UserRef[];
  pipelines: Pipeline[];
  fields: FieldDef[];
  tags: Tag[];
  /** The saved views of the caller and the shared views. */
  views: SavedView[];
}

interface RecordBase {
  id: string;
  ownerId: string | null;
  custom: CustomValues;
  tagIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface Person extends RecordBase {
  firstName: string;
  lastName: string;
  /** Display name: first and last name, or the email, or "Unnamed person". */
  name: string;
  email: string | null;
  phone: string | null;
  title: string | null;
  companyId: string | null;
  companyName: string | null;
}

export interface Company extends RecordBase {
  name: string;
  domain: string | null;
  phone: string | null;
  address: string | null;
}

export type DealStatus = "open" | "won" | "lost";

export interface Deal extends RecordBase {
  name: string;
  pipelineId: string;
  stageId: string;
  status: DealStatus;
  /** Minor units of the workspace currency, for example cents. */
  value: number;
  companyId: string | null;
  companyName: string | null;
  /** Calendar date, `YYYY-MM-DD`. */
  expectedCloseDate: string | null;
  outcomeReason: string | null;
  closedAt: number | null;
  position: number;
  stageEnteredAt: number;
  /** Present on a single deal, not in lists. */
  people?: { id: string; name: string }[];
}

export type AnyRecord = Person | Company | Deal;

export interface Page<T> {
  items: T[];
  /** Null when the list has no more rows. */
  nextCursor: string | null;
  /**
   * True when a filtered page stopped at the scan limit before it filled. The list has more rows to
   * examine; ask for the next page.
   */
  partial?: boolean;
}

export const AUTHORED_KINDS = ["note", "call", "meeting", "email"] as const;
export type AuthoredKind = (typeof AUTHORED_KINDS)[number];

export interface FieldChange {
  field: string;
  label: string;
  from: unknown;
  to: unknown;
}

export interface TimelineItem {
  id: string;
  /** `note`, `call`, `meeting`, `email`, or a system kind such as `created`, `updated`, `stage_changed`. */
  kind: string;
  occurredAt: number;
  createdAt: number;
  actorId: string | null;
  personId: string | null;
  personName: string | null;
  companyId: string | null;
  companyName: string | null;
  dealId: string | null;
  dealName: string | null;
  title: string | null;
  body: string | null;
  /** True when `body` is cut. Read the entry by ID for the full text. */
  bodyTruncated: boolean;
  data: Record<string, unknown> | null;
}

export interface Task {
  id: string;
  title: string;
  notes: string | null;
  /** Calendar date, `YYYY-MM-DD`. */
  dueDate: string | null;
  doneAt: number | null;
  ownerId: string | null;
  entity: Entity | null;
  recordId: string | null;
  recordName: string | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Board {
  pipeline: Pipeline;
  deals: Deal[];
  /** True when the pipeline has more open deals than the board loads. */
  truncated: boolean;
}

export interface SearchHit {
  type: Entity | "note";
  /** The record to open. For a note, the record that the note is on. */
  entity: Entity;
  id: string;
  title: string;
  subtitle: string | null;
}

// --- filters ---------------------------------------------------------------------------------------

export const FILTER_OPS = [
  "eq",
  "neq",
  "contains",
  "starts",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "has",
  "hasNot",
  "empty",
  "notEmpty",
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export interface Condition {
  /** A built-in field key, `custom.<fieldId>`, or `tag`. */
  field: string;
  op: FilterOp;
  value?: string | number | string[] | null;
}

export type Filter = Condition | { and: Filter[] } | { or: Filter[] } | { not: Filter };

export interface ListQuery {
  filter?: Filter;
  sort?: string;
  dir?: "asc" | "desc";
  cursor?: string;
  limit?: number;
}
