/**
 * The database schema. drizzle-kit reads this file and writes the SQL migrations.
 *
 * The Worker does not import this file at run time: queries use the `sql` tag in `platform/sql.ts`.
 * Column names are camelCase, so a row from D1 already has the field names that the code uses.
 *
 * Budget rules (docs/free-tier-budget.md):
 * - Each index adds one row written per insert. Add an index only for a query that needs it.
 * - Links that are empty on most rows use partial indexes.
 * - Searchable tables have an integer `pk` for FTS5 and a UUIDv7 `id` for everything else.
 * - Tables listed in scripts/without-rowid.mjs are WITHOUT ROWID, so the UUID key needs no second index.
 */
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// ---------------------------------------------------------------------------------------------------
// Team and configuration (small tables, read in one query)
// ---------------------------------------------------------------------------------------------------

export const users = sqliteTable(
  "users",
  {
    id: text().primaryKey(),
    email: text().notNull(),
    name: text().notNull(),
    role: text({ enum: ["admin", "member"] }).notNull(),
    status: text({ enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    createdAt: integer().notNull(),
    /** `YYYY-MM-DD`. Written at most once per day. */
    lastSeenDay: text(),
  },
  (t) => [uniqueIndex("users_email").on(t.email)],
);

/** Workspace settings as key and JSON value. */
export const settings = sqliteTable("settings", {
  key: text().primaryKey(),
  value: text().notNull(),
});

export const pipelines = sqliteTable("pipelines", {
  id: text().primaryKey(),
  name: text().notNull(),
  position: real().notNull(),
  archivedAt: integer(),
  createdAt: integer().notNull(),
});

/** Stages hold open deals only. Won and lost are a status of the deal. */
export const stages = sqliteTable("stages", {
  id: text().primaryKey(),
  pipelineId: text().notNull(),
  name: text().notNull(),
  position: real().notNull(),
  createdAt: integer().notNull(),
});

export const fieldDefs = sqliteTable("field_defs", {
  id: text().primaryKey(),
  entity: text({ enum: ["person", "company", "deal"] }).notNull(),
  label: text().notNull(),
  type: text({ enum: ["text", "number", "date", "select", "multiselect", "url"] }).notNull(),
  /** JSON: `[{ id, label }]` for select and multiselect. */
  options: text(),
  position: real().notNull(),
  archivedAt: integer(),
  createdAt: integer().notNull(),
});

export const tags = sqliteTable("tags", {
  id: text().primaryKey(),
  name: text().notNull(),
  color: text().notNull(),
  createdAt: integer().notNull(),
});

export const savedViews = sqliteTable("saved_views", {
  id: text().primaryKey(),
  entity: text({ enum: ["person", "company", "deal", "task"] }).notNull(),
  name: text().notNull(),
  ownerId: text().notNull(),
  shared: integer().notNull().default(0),
  /** JSON: filter tree, sort, columns, layout. */
  config: text().notNull(),
  position: real().notNull(),
  createdAt: integer().notNull(),
});

// ---------------------------------------------------------------------------------------------------
// Records (searchable: integer pk + UUID id)
// ---------------------------------------------------------------------------------------------------

export const companies = sqliteTable(
  "companies",
  {
    pk: integer().primaryKey(),
    id: text().notNull(),
    name: text().notNull(),
    /** Lowercase name without extra spaces. Used for sort and for duplicate detection. */
    nameNorm: text().notNull(),
    domain: text(),
    phone: text(),
    address: text(),
    ownerId: text(),
    custom: text().notNull().default("{}"),
    tagIds: text().notNull().default("[]"),
    importId: text(),
    createdAt: integer().notNull(),
    updatedAt: integer().notNull(),
  },
  (t) => [
    uniqueIndex("companies_id").on(t.id),
    index("companies_name").on(t.nameNorm, t.id),
    index("companies_domain")
      .on(t.domain)
      .where(sql`domain IS NOT NULL`),
  ],
);

export const people = sqliteTable(
  "people",
  {
    pk: integer().primaryKey(),
    id: text().notNull(),
    firstName: text().notNull().default(""),
    lastName: text().notNull().default(""),
    /** Lowercase "last first". Used for sort. */
    sortName: text().notNull(),
    /** Lowercase primary address, unique. Extra addresses are in `person_emails`. */
    email: text(),
    phone: text(),
    title: text(),
    companyId: text(),
    ownerId: text(),
    custom: text().notNull().default("{}"),
    tagIds: text().notNull().default("[]"),
    importId: text(),
    createdAt: integer().notNull(),
    updatedAt: integer().notNull(),
  },
  (t) => [
    uniqueIndex("people_id").on(t.id),
    index("people_name").on(t.sortName, t.id),
    // Unique: one email address is one person. This index is also the duplicate check.
    uniqueIndex("people_email")
      .on(t.email)
      .where(sql`email IS NOT NULL`),
    index("people_company")
      .on(t.companyId, t.id)
      .where(sql`companyId IS NOT NULL`),
  ],
);

/** Extra email addresses of a person. Most people have none, so most inserts cost nothing here. */
/**
 * Extra addresses of a person. The primary address is `people.email` and is not in this table.
 * A merge puts the address of the removed person here, so mail from that address still finds the person.
 */
export const personEmails = sqliteTable(
  "person_emails",
  {
    email: text().primaryKey(),
    personId: text().notNull(),
  },
  // A delete and a merge find the extra addresses of a person. Without this index they read the full table.
  (t) => [index("person_emails_person").on(t.personId)],
);

export const deals = sqliteTable(
  "deals",
  {
    pk: integer().primaryKey(),
    id: text().notNull(),
    name: text().notNull(),
    pipelineId: text().notNull(),
    stageId: text().notNull(),
    status: text({ enum: ["open", "won", "lost"] })
      .notNull()
      .default("open"),
    /** Minor units of the workspace currency, for example cents. */
    value: integer().notNull().default(0),
    ownerId: text(),
    companyId: text(),
    /** `YYYY-MM-DD`. */
    expectedCloseDate: text(),
    outcomeReason: text(),
    closedAt: integer(),
    /** Order inside a stage. A drag writes a number between the two neighbours. */
    position: real().notNull(),
    stageEnteredAt: integer().notNull(),
    custom: text().notNull().default("{}"),
    tagIds: text().notNull().default("[]"),
    importId: text(),
    createdAt: integer().notNull(),
    updatedAt: integer().notNull(),
  },
  (t) => [
    uniqueIndex("deals_id").on(t.id),
    index("deals_board").on(t.pipelineId, t.status, t.stageId, t.position),
    index("deals_owner")
      .on(t.ownerId, t.status, t.id)
      .where(sql`ownerId IS NOT NULL`),
    index("deals_company")
      .on(t.companyId, t.id)
      .where(sql`companyId IS NOT NULL`),
    // The dashboard reads the deals that closed in a period. Only a closed deal is in this index.
    index("deals_closed")
      .on(t.pipelineId, t.closedAt)
      .where(sql`closedAt IS NOT NULL`),
  ],
);

export const dealPeople = sqliteTable(
  "deal_people",
  {
    dealId: text().notNull(),
    personId: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.dealId, t.personId] }),
    index("deal_people_person").on(t.personId, t.dealId),
  ],
);

/** The filter index for tags. The record row also has `tagIds` for display. */
export const recordTags = sqliteTable(
  "record_tags",
  {
    tagId: text().notNull(),
    entity: text({ enum: ["person", "company", "deal"] }).notNull(),
    recordId: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.tagId, t.entity, t.recordId] })],
);

/**
 * The timeline of every record and the audit log, in one table.
 *
 * User entries: note, call, meeting, email. System entries: created, updated, stage_changed, won, lost,
 * reopened, deleted, merged, and `audit.*` for workspace changes.
 */
export const activity = sqliteTable(
  "activity",
  {
    pk: integer().primaryKey(),
    id: text().notNull(),
    kind: text().notNull(),
    /** When it happened. An email keeps the time of its `Date` header. */
    occurredAt: integer().notNull(),
    createdAt: integer().notNull(),
    /** The user who did it. Null for the system and for inbound integrations. */
    actorId: text(),
    personId: text(),
    companyId: text(),
    dealId: text(),
    title: text(),
    body: text(),
    /** JSON. Field changes, email headers, meeting times, snapshots of deleted records. */
    data: text(),
    /** `Message-ID` of an email or the booking ID of a meeting. Stops duplicates. */
    externalId: text(),
    /** The inbox conversation of an email. Null for all other rows. See docs/plans/email-inbox.md. */
    conversationId: text(),
  },
  (t) => [
    // System rows skip this index: nothing looks them up by ID. See docs/decisions.md D-24.
    uniqueIndex("activity_id")
      .on(t.id)
      .where(sql`kind IN ('note', 'call', 'meeting', 'email')`),
    index("activity_person")
      .on(t.personId, t.occurredAt)
      .where(sql`personId IS NOT NULL`),
    index("activity_company")
      .on(t.companyId, t.occurredAt)
      .where(sql`companyId IS NOT NULL`),
    index("activity_deal")
      .on(t.dealId, t.occurredAt)
      .where(sql`dealId IS NOT NULL`),
    uniqueIndex("activity_external")
      .on(t.externalId)
      .where(sql`externalId IS NOT NULL`),
    // An inbox email without a person is in its conversation, not in "Unmatched email".
    index("activity_unmatched")
      .on(t.occurredAt)
      .where(
        sql`kind = 'email' AND personId IS NULL AND companyId IS NULL AND dealId IS NULL AND conversationId IS NULL`,
      ),
    // Only the conversation: SQLite keeps the rows of one value in `pk` order, the order of arrival. The
    // `Date` header of a customer can be wrong, so `occurredAt` does not order a conversation.
    index("activity_conversation")
      .on(t.conversationId)
      .where(sql`conversationId IS NOT NULL`),
  ],
);

/**
 * One email conversation of the shared inbox. The messages are `email` rows of `activity` with this
 * `conversationId`, so they also show on the timeline of the person. See docs/plans/email-inbox.md.
 */
export const conversations = sqliteTable(
  "conversations",
  {
    id: text().primaryKey(),
    /** The subject of the first message, without `Re:` and `Fwd:`. */
    subject: text().notNull(),
    status: text({ enum: ["open", "closed"] })
      .notNull()
      .default("open"),
    /** The member who handles the conversation, or null. */
    assigneeId: text(),
    /** The person of the contact address, or null for an unknown address. */
    personId: text(),
    /** Lowercase address of the customer who wrote the first message. */
    contactEmail: text().notNull(),
    contactName: text().notNull().default(""),
    /** Random. A reply of the CRM has `Reply-To: inbox+<replyToken>@…`. Not a strong secret. */
    replyToken: text().notNull(),
    /** 1 when a customer message came after the last time a member opened the conversation. */
    unread: integer().notNull().default(1),
    lastMessageAt: integer().notNull(),
    /** `in` or `out`: who wrote the last message. */
    lastDirection: text({ enum: ["in", "out"] }).notNull(),
    /** The start of the text of the last message, for the inbox list. */
    preview: text().notNull().default(""),
    createdAt: integer().notNull(),
    updatedAt: integer().notNull(),
  },
  (t) => [
    uniqueIndex("conversations_token").on(t.replyToken),
    // The inbox list: one status, newest first.
    index("conversations_inbox").on(t.status, t.lastMessageAt, t.id),
    // A delete or a merge of a person finds its conversations.
    index("conversations_person")
      .on(t.personId)
      .where(sql`personId IS NOT NULL`),
  ],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: text().primaryKey(),
    title: text().notNull(),
    notes: text(),
    /** `YYYY-MM-DD`, or null for no due date. */
    dueDate: text(),
    doneAt: integer(),
    ownerId: text().notNull(),
    entity: text({ enum: ["person", "company", "deal"] }),
    recordId: text(),
    createdBy: text(),
    createdAt: integer().notNull(),
    updatedAt: integer().notNull(),
  },
  (t) => [
    // Only open tasks are in this index. A finished task leaves it.
    index("tasks_open")
      .on(t.dueDate, t.id)
      .where(sql`doneAt IS NULL`),
    index("tasks_record")
      .on(t.recordId, t.id)
      .where(sql`recordId IS NOT NULL`),
    // The list of done tasks, newest first. Without it, the list reads and sorts every done task.
    index("tasks_done")
      .on(t.doneAt, t.id)
      .where(sql`doneAt IS NOT NULL`),
  ],
);

// ---------------------------------------------------------------------------------------------------
// Integrations and bulk work
// ---------------------------------------------------------------------------------------------------

export const apiTokens = sqliteTable("api_tokens", {
  id: text().primaryKey(),
  userId: text().notNull(),
  name: text().notNull(),
  /** SHA-256 of the secret part, hex. */
  hash: text().notNull(),
  scope: text({ enum: ["full", "read"] })
    .notNull()
    .default("full"),
  createdAt: integer().notNull(),
  /** `YYYY-MM-DD`. Written at most once per day. */
  lastUsedDay: text(),
  revokedAt: integer(),
});

export const webhooksOut = sqliteTable("webhooks_out", {
  id: text().primaryKey(),
  url: text().notNull(),
  secret: text().notNull(),
  /** JSON array of event names, or `["*"]`. */
  events: text().notNull(),
  active: integer().notNull().default(1),
  failureCount: integer().notNull().default(0),
  lastError: text(),
  createdAt: integer().notNull(),
});

/** One row per failed delivery. A successful delivery writes nothing. */
export const webhookRetries = sqliteTable(
  "webhook_retries",
  {
    id: text().primaryKey(),
    webhookId: text().notNull(),
    payload: text().notNull(),
    attempt: integer().notNull(),
    nextAt: integer().notNull(),
    createdAt: integer().notNull(),
  },
  (t) => [index("webhook_retries_next").on(t.nextAt)],
);

export const inboundHooks = sqliteTable("inbound_hooks", {
  id: text().primaryKey(),
  adapter: text().notNull(),
  name: text().notNull(),
  secret: text().notNull(),
  active: integer().notNull().default(1),
  createdAt: integer().notNull(),
});

export const leadForms = sqliteTable("lead_forms", {
  id: text().primaryKey(),
  name: text().notNull(),
  /** SHA-256 of the form key, hex. */
  keyHash: text().notNull(),
  active: integer().notNull().default(1),
  ownerId: text(),
  tagIds: text().notNull().default("[]"),
  dailyCap: integer().notNull().default(200),
  /** The UTC day of `dayCount`. */
  day: text(),
  dayCount: integer().notNull().default(0),
  createdAt: integer().notNull(),
});

export const imports = sqliteTable("imports", {
  id: text().primaryKey(),
  entity: text({ enum: ["person", "company", "deal"] }).notNull(),
  userId: text().notNull(),
  status: text({ enum: ["running", "paused", "done", "cancelled"] }).notNull(),
  fileName: text().notNull(),
  totalRows: integer().notNull(),
  /** Index of the next row to send. The import resumes here. */
  nextRow: integer().notNull().default(0),
  /** JSON: column mapping and duplicate strategy. */
  options: text().notNull(),
  /** JSON: `{ created, updated, skipped, failed }`. */
  counts: text().notNull(),
  /** JSON array with the first errors, for the summary. */
  errors: text().notNull().default("[]"),
  /** The UTC day of `writesToday`. */
  writesDay: text(),
  writesToday: integer().notNull().default(0),
  createdAt: integer().notNull(),
  updatedAt: integer().notNull(),
});

/** Dashboard rollup. The cron job fills it from new activity rows. */
export const statsDaily = sqliteTable(
  "stats_daily",
  {
    /** `YYYY-MM-DD` in UTC. */
    day: text().notNull(),
    /** A user ID, or `-` for the workspace. */
    userId: text().notNull(),
    metric: text().notNull(),
    value: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.userId, t.metric] })],
);
