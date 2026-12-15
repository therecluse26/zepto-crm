/**
 * The product name. Change it here to rename the product everywhere in the UI, the API and the MCP server.
 */
export const PRODUCT_NAME = "crm";

/** Prefix of every API token. Example: `crm_<tokenId>_<secret>`. */
export const TOKEN_PREFIX = "crm";

/** Page sizes of every list endpoint. */
export const PAGE_SIZE_DEFAULT = 50;
export const PAGE_SIZE_MAX = 100;
/** The CSV export asks for larger pages, to use fewer requests. */
export const PAGE_SIZE_EXPORT = 500;

/** A query on a field without an index reads this number of rows at most. See docs/decisions.md D-30. */
export const SCAN_LIMIT = 1000;

/** Number of rows in one import batch. */
export const IMPORT_BATCH_SIZE = 200;
/** An import stops when it has written this number of rows in one UTC day. See docs/decisions.md D-40. */
export const IMPORT_DAILY_WRITE_CAP = 80_000;

/** Inbound email is read to this size. */
export const EMAIL_MAX_BYTES = 256 * 1024;

/** Inbound email keeps this number of characters of the text and of the HTML. */
export const EMAIL_TEXT_MAX = 20_000;
export const EMAIL_HTML_MAX = 60_000;
/** One email is put on the timeline of this number of people at most. */
export const EMAIL_MAX_PEOPLE = 5;

/** A plain inbox address in lowercase, without a `+` part: the CRM adds `+<token>` to it for replies. */
export const INBOX_ADDRESS_PATTERN = /^[a-z0-9._%-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
/** The most addresses that the inbox receives. Each one needs its own Email Routing rule. See D-148. */
export const INBOX_ADDRESSES_MAX = 10;
/** The inbox accepts this number of emails in one UTC day. `INBOX_DAILY_CAP` changes it. */
export const INBOX_DAILY_CAP = 500;
/** The inbox list shows this number of characters of the last message. */
export const INBOX_PREVIEW_MAX = 200;
/** A conversation page shows this number of the newest messages. */
export const CONVERSATION_MESSAGES_MAX = 200;
/** A reply has this number of characters at most, without the quote of the last message. */
export const REPLY_TEXT_MAX = 20_000;
/** A reply goes to the contact and to this number of Cc addresses at most. */
export const REPLY_CC_MAX = 5;
/**
 * The longest wait for an email provider. After it, the send has the result `unknown`. It is shorter than
 * `REPLY_SEND_WINDOW_MS`, so a reply request always ends inside that window.
 */
export const MAIL_SEND_TIMEOUT_MS = 45_000;
/** A reply that is still `sending` after this time had no result: its request has ended. See D-143. */
export const REPLY_SEND_WINDOW_MS = 60_000;

/**
 * Prefix of the HTTP headers of outbound webhooks, for example `X-CRM-Signature`.
 * Receivers read these headers. Change the prefix only before the first webhook is in use.
 */
export const WEBHOOK_HEADER_PREFIX = "X-CRM";

/** The events that an outbound webhook can get. One change sends one event. */
export const WEBHOOK_EVENTS = [
  "person.created",
  "person.updated",
  "person.deleted",
  "company.created",
  "company.updated",
  "company.deleted",
  "deal.created",
  "deal.updated",
  "deal.stage_changed",
  "deal.won",
  "deal.lost",
  "deal.deleted",
  "task.created",
  "task.completed",
  "activity.created",
  "lead.captured",
  "record.merged",
  "import.completed",
] as const;

export const MAX_WEBHOOKS = 5;
export const MAX_INBOUND_HOOKS = 20;

/**
 * The first part of an API token. A secret scanner can find a leaked token by this prefix.
 * A change makes all tokens that exist not valid.
 */
export const API_TOKEN_PREFIX = "crm";
/** The tokens of one user that are not revoked. */
export const MAX_TOKENS_PER_USER = 10;
export const MAX_LEAD_FORMS = 20;
/** A lead form accepts this number of leads in one UTC day, unless the form sets another number. */
export const LEAD_DAILY_CAP = 200;

/** Limits of small configuration tables. These tables are read in one query. */
export const MAX_PIPELINES = 20;
export const MAX_STAGES_PER_PIPELINE = 20;
export const MAX_FIELDS_PER_ENTITY = 50;
export const MAX_TAGS = 200;
export const MAX_VIEWS = 200;

export const ENTITIES = ["person", "company", "deal"] as const;
export type Entity = (typeof ENTITIES)[number];

/**
 * The fields that a merge can take from the removed record. A custom field has the key `custom.<fieldId>`.
 * The first and the last name of a person move together, as `name`.
 */
export const MERGE_FIELDS: Record<Entity, readonly string[]> = {
  person: ["name", "email", "phone", "title", "companyId", "ownerId"],
  company: ["name", "domain", "phone", "address", "ownerId"],
  deal: ["name", "value", "ownerId", "companyId", "expectedCloseDate"],
};
