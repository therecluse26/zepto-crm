// Adds WITHOUT ROWID to tables whose primary key is a UUID or a composite key.
//
// SQLite makes a second, automatic index for a text primary key. Each index costs one more row written
// per insert. WITHOUT ROWID stores the row in the primary key itself, so the second index is not needed.
// drizzle-kit cannot write this clause, so `pnpm db:generate` runs this script after it.
// The script changes nothing in a file that already has the clause.
//
// tests/schema.test.ts fails if a table in this list is not WITHOUT ROWID.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const WITHOUT_ROWID_TABLES = [
  "users",
  "settings",
  "pipelines",
  "stages",
  "field_defs",
  "tags",
  "saved_views",
  "person_emails",
  "deal_people",
  "record_tags",
  "tasks",
  "api_tokens",
  "webhooks_out",
  "webhook_retries",
  "inbound_hooks",
  "lead_forms",
  "imports",
  "stats_daily",
  "conversations",
];

const dir = join(import.meta.dirname, "..", "migrations");

if (process.argv[1] === import.meta.filename) {
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
    const path = join(dir, file);
    const before = readFileSync(path, "utf8");
    // drizzle-kit writes one column per line, with a tab at the start. A statement ends at ");" at the
    // start of a line. A table that has the clause already does not match, so the script does not change it.
    const after = before.replace(
      /CREATE TABLE `(?:__new_)?([a-z_]+)` \(\n(?:\t[^\n]*\n)+\);/g,
      (statement, table) =>
        WITHOUT_ROWID_TABLES.includes(table) ? statement.slice(0, -1) + " WITHOUT ROWID;" : statement,
    );
    if (after !== before) {
      writeFileSync(path, after);
      console.log(`without-rowid: patched ${file}`);
    }
  }
}
