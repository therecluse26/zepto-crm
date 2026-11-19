# Decisions

Each entry records a choice that the specification left open, and the reason. When two options were
possible, the option that protects the free-tier promise won. An entry marked **Owner** was decided by
the project owner.

## Platform

### D-01 One package, no monorepo

The Worker, the web app and the shared code live in one package. **Reason:** the "Deploy to Cloudflare"
button builds one directory with one `package.json`. One package keeps that path simple.

### D-02 Plain Vite build plus `wrangler dev`, not the Cloudflare Vite plugin

Vite builds the web app to `dist/client`. Wrangler bundles the Worker and serves both. **Reason:** the
specification requires that everything runs with `wrangler dev`. The Cloudflare Vite plugin replaces
`wrangler dev` with `vite dev`.

### D-03 No Cloudflare Queue in v1

Outbound webhooks are sent in `waitUntil`. A failed delivery writes one row to `webhook_retries`, and the
cron job retries it. **Reason:** no job needs more than one request. A queue adds a binding to provision
and a second daily limit (10,000 operations). The `JobQueue` interface stays, so a queue can be added.

### D-04 No Rate Limiting binding

The lead-capture endpoint uses a limiter in the memory of the isolate and a daily cap stored in D1.
**Reason:** the documentation does not confirm that the binding works on the free plan. A deploy that
fails is worse than an approximate limiter. The binding is also approximate.

### D-05 One Cron Trigger, every 5 minutes

One trigger runs all scheduled work. **Reason:** the free plan allows 5 triggers per account.

### D-06 No file attachments in v1

The `Files` interface exists with a disabled implementation. **Reason:** attachments are not in the
feature list, and R2 needs a checkout step.

### D-07 Cloudflare Access needs payment details (Owner)

Zero Trust Free asks for a card and does not charge it. **Owner decision:** the promise is zero cost, not
zero card. Access stays. The README tells teams about the card.

## Sign-in and permissions

### D-10 The Worker validates the Access JWT itself

**Reason:** `ctx.access` is not passed to Workers that serve static assets.

### D-11 All non-browser endpoints live under `/ext/`

The REST API for tokens, the MCP server, lead capture and inbound webhooks are under `/ext/`.
**Reason:** one Access "Bypass" rule for `/ext/*` lets these clients reach the Worker. The Worker checks
its own credentials there.

### D-12 Fail closed includes `/ext/`

If Access is not configured, no route serves data, not even with a valid API token. **Reason:** one rule
is easy to prove with a test.

### D-13 The dev bypass needs three conditions

`ENVIRONMENT` is `development`, `DEV_AUTH_BYPASS` is `true`, and the request hostname is a loopback
address. **Reason:** a deployed Worker never receives a request for `localhost`, so a wrong variable in
production cannot open the app. The dev variables are not in `.dev.vars.example`, because the deploy
button turns that file into production secrets.

### D-14 The first user becomes admin; later users become members

A user who passes Access and has no account gets a member account. If `ADMIN_EMAILS` is set, those
addresses become admins. **Reason:** the Access policy already decides who can enter. A second invite
step adds work and no safety.

### D-15 What members can do

Members can create, edit, delete, import, export and merge records, create tags, and manage their own API
tokens and saved views. Only admins can manage users, pipelines, custom fields, webhooks, lead forms and
inbound settings, rename or delete tags, and read the audit log. **Reason:** a small team needs every
member to do daily work without an admin. A new tag is daily work; a renamed tag changes every record
that has it.

### D-16 API tokens use SHA-256, not a slow hash

A token holds 32 random bytes. **Reason:** a slow hash protects weak passwords. A random token has no
such weakness, and a slow hash does not fit in 10 ms of CPU time.

### D-17 `last_used` of a token is written once per day

**Reason:** one write per API request wastes the daily write limit.

## Data model

### D-20 Record IDs are UUIDv7 (Owner)

**Owner decision.** IDs are time-ordered UUIDs. The browser can make the ID of a new record, so a repeated
create request is harmless.

### D-21 UUIDs are stored as 36-character text

**Reason:** text works directly in JSON, in `json_each` bulk statements and in debugging. A 16-byte BLOB
saves space but D1 returns BLOBs as arrays. **Cost:** more storage per reference.

### D-22 Searchable tables keep an internal integer key

`people`, `companies`, `deals` and `activity` have `pk INTEGER PRIMARY KEY` and `id TEXT UNIQUE`.
**Reason:** FTS5 external-content tables need an integer row ID. `pk` never leaves the Worker.
**Cost:** the `id` index adds one row written per insert on these tables.

### D-23 Other tables use the UUID as the primary key, `WITHOUT ROWID`

SQLite adds an automatic index for a text primary key, so an insert would cost 2 rows written.
`WITHOUT ROWID` stores the row in the primary key itself, so the insert costs 1. drizzle-kit 0.31 cannot
write this clause. `pnpm db:generate` therefore runs `scripts/without-rowid.mjs`, which adds the clause to
the generated SQL, and a test fails if a table in the list lacks it. **Reason:** one row written less on
every insert, for the cost of one small script.

### D-24 System timeline rows skip the UUID index

The unique index on `activity.id` covers notes, calls, meetings and emails only. **Reason:** field-change
and audit rows are the most frequent writes, and nothing looks them up by ID.

### D-25 The timeline and the audit log are one table

**Reason:** a change is written once. An audit page and a record timeline read the same rows.

### D-26 Custom field values are a JSON column

**Reason:** one record stays one row. A value table costs one more write per field per record.
**Cost:** a sort or filter on a custom field cannot use an index (see D-30).

### D-27 One primary email per person, plus extra addresses

`people.email` is indexed. Extra addresses are rows in `person_emails`. **Reason:** most people have one
address, so most inserts cost no extra write. A merge keeps the second address.

### D-28 One currency per workspace

Deal values are integer minor units in the workspace currency. **Reason:** sums over a pipeline need one
currency. Conversion rates need an external service.

### D-29 Due dates and close dates are calendar dates

They are stored as `YYYY-MM-DD` with no time zone. Timestamps are UTC milliseconds. **Reason:** "due on
the 5th" means the 5th in every time zone.

## Queries

### D-30 A sort or filter on a non-indexed field scans 1,000 rows at most

If more rows match, the API returns an error and the UI asks for a narrower filter. **Reason:** an
unbounded scan can use the daily read limit in a few page loads.

### D-31 Deleted records are removed, with a snapshot in the audit log

**Reason:** soft delete adds a condition to every index and every query.

## Features

### D-40 An import stops at 80,000 rows written per day

The import records its own writes. It pauses at the cap and resumes after the daily reset. The cap is a
setting. **Reason:** an import that uses the full daily limit stops all other work in the CRM.

### D-41 An import writes no per-row timeline entry and sends no per-row webhook

It writes one `import.completed` event. **Reason:** per-row events double the write cost.

### D-42 CSV export is built in the browser

**Reason:** the server sends normal pages. No request needs much CPU time.

### D-43 Inbound email is accepted only from active users

The `From` address must belong to an active user. The inbound address has no secret part in v1.
**Reason:** the address is a drop box for the team. Without the check, a stranger can fill the CRM and
use the write budget. **Weakness:** a `From` address can be forged.

### D-44 Email HTML is sanitised in the browser

The server stores text and capped HTML. One React component sanitises with DOMPurify. **Reason:** HTML
sanitising in the Worker does not fit in 10 ms of CPU time.

### D-45 Backups use D1 Time Travel

**Reason:** `wrangler d1 export` does not support databases with FTS5 tables.

## Tooling

### D-50 TypeScript 6.0, not 7.0

**Reason:** `typescript-eslint` 8 supports TypeScript below 6.1.

### D-51 Own table component, not TanStack Table

**Reason:** the server sorts, filters and pages. The client needs only rendering and inline editing.
