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
  /** The shared inbox. `address` is the reply-from address, null when the inbox is off. */
  inbox: InboxSettings & { address: string | null; sending: boolean };
}

/** The addresses of the shared inbox. See docs/decisions.md D-148. */
export interface InboxSettings {
  /** The addresses that the inbox receives, in lowercase and without a `+` part. Empty when the inbox is off. */
  addresses: string[];
  /** One of `addresses`: replies come from it. Null when the inbox is off. */
  replyFrom: string | null;
  /** `settings`: saved on Settings → Email. `secret`: the `INBOX_ADDRESS` secret. Null when the inbox is off. */
  source: "settings" | "secret" | null;
}

/** One conversation of the shared inbox. See docs/plans/email-inbox.md. */
export interface Conversation {
  id: string;
  subject: string;
  status: "open" | "closed";
  assigneeId: string | null;
  personId: string | null;
  personName: string | null;
  contactEmail: string;
  contactName: string;
  /** True when a customer wrote after the last time a member read the conversation. */
  unread: boolean;
  lastMessageAt: number;
  lastDirection: "in" | "out";
  preview: string;
  createdAt: number;
  updatedAt: number;
}

export interface ConversationDetail extends Conversation {
  /**
   * `inbox+<token>@…`. A reply from a mail program with this address in Cc goes into the conversation.
   * Null when no inbox address is configured.
   */
  replyAddress: string | null;
  /** Oldest first. The last 200 messages at most. */
  messages: TimelineItem[];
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
  /** The inbox conversation of an email, or null. */
  conversationId: string | null;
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

// --- import ----------------------------------------------------------------------------------------

/** What to do with a row whose record exists already. */
export const IMPORT_DUPLICATES = ["skip", "update", "create"] as const;
export type ImportDuplicates = (typeof IMPORT_DUPLICATES)[number];

/** The order of day and month in dates such as 03/04/2026. A date like 2026-04-03 always works. */
export const DATE_FORMATS = ["ymd", "mdy", "dmy"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export interface ImportOptions {
  /** Column title of the CSV file to the key of an import target. */
  mapping: Record<string, string>;
  duplicates: ImportDuplicates;
  dateFormat: DateFormat;
  /** The owner of a new record whose row names no owner. */
  ownerId: string | null;
  /** Deals only: the pipeline of the new deals. */
  pipelineId: string | null;
}

export interface ImportCounts {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

export interface ImportError {
  /** The line of the CSV file. The title line is line 1. */
  row: number;
  message: string;
}

export interface ImportState {
  id: string;
  entity: Entity;
  userId: string;
  status: "running" | "paused" | "done" | "cancelled";
  fileName: string;
  totalRows: number;
  /** Index of the next row to send. 0 is the first row after the title line. */
  nextRow: number;
  options: ImportOptions;
  counts: ImportCounts;
  /** The first 100 errors. */
  errors: ImportError[];
  /** Rows that all imports wrote in the current UTC day. */
  writesToday: number;
  /** The daily limit of rows written by imports. 0 means no limit. */
  dailyCap: number;
  /** Set while the import waits for the next UTC day: the time when it can continue. */
  resumeAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ImportVerdict {
  row: number;
  action: "create" | "update" | "skip" | "error";
  /** The name of the record. */
  name: string;
  message: string | null;
}

// --- dashboard -------------------------------------------------------------------------------------

export interface Dashboard {
  pipelineId: string;
  days: number;
  /** The first and the last day of the period, in the time zone of the viewer. `YYYY-MM-DD`. */
  from: string;
  to: string;
  /** The open deals of each stage of the pipeline, in the order of the stages. */
  stages: { stageId: string; name: string; count: number; value: number }[];
  /** The deals that closed on each day. A day without a closed deal is not in the list. */
  closed: { day: string; won: number; wonValue: number; lost: number; lostValue: number }[];
  /** Timeline entries that each user made in the period, and the deals that each owner won. */
  users: {
    userId: string;
    note: number;
    call: number;
    meeting: number;
    email: number;
    won: number;
    wonValue: number;
  }[];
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

/** An outbound webhook. The secret is not part of it: the server shows the secret only once. */
export interface Webhook {
  id: string;
  url: string;
  /** Event names, or `["*"]` for all events. */
  events: string[];
  active: boolean;
  /** Failed deliveries since the last successful one. */
  failureCount: number;
  lastError: string | null;
  createdAt: number;
}

/** An API token without its secret. */
export interface ApiToken {
  id: string;
  userId: string;
  name: string;
  /** A `read` token cannot change data. */
  scope: "full" | "read";
  createdAt: number;
  /** `YYYY-MM-DD` in UTC, or null when the token was never used. */
  lastUsedDay: string | null;
}

export const INBOUND_ADAPTERS = ["calcom", "generic"] as const;
export type InboundAdapter = (typeof INBOUND_ADAPTERS)[number];

/** An address that another product sends events to. */
export interface InboundHook {
  id: string;
  adapter: InboundAdapter;
  name: string;
  active: boolean;
  createdAt: number;
}

/** A public endpoint for the contact form of a website. */
export interface LeadForm {
  id: string;
  name: string;
  active: boolean;
  /** The owner of each person that the form creates. */
  ownerId: string | null;
  tagIds: string[];
  dailyCap: number;
  /** Leads that the form accepted in the current UTC day. */
  today: number;
  createdAt: number;
}

export interface EmailAddress {
  name: string;
  email: string;
}
