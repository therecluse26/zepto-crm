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
