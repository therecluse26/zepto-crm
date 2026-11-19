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

## Interface

### D-60 The name column opens the record; other cells edit in place

In a table, a click on the name opens the record. A click on another cell edits the value. The name is
edited on the record page. **Reason:** one click target must do one thing.

### D-61 Lists show no total count

**Reason:** a count reads every row it counts (see the budget document). A list shows its rows and loads
more rows when the user scrolls.

### D-62 A new record does not open automatically

The create dialog closes and a message with an "Open" button shows. **Reason:** a user who adds several
records stays on the list.

### D-63 A finished task stays visible until the list loads again

It shows with a line through it. **Reason:** the user can undo a wrong click.

### D-64 Any member can edit or delete any note, call or meeting

The audit log keeps the text from before the change. **Reason:** a small team corrects its shared records. An owner who wants
"author only" must add one check in `src/worker/services/timeline.ts`.

### D-65 Board positions are fractional numbers; the last write wins

One drag writes one row. Two users who move the same deal at the same time get the result of the later
request. After very many drags between the same two cards, two positions can become equal. The order of those two
cards is then not fixed.

### D-66 On the board, Space moves a deal and Enter opens it

A deal card is one control with no link inside. **Reason:** a link inside a draggable control fails the
accessibility check and confuses a screen reader.

### D-67 Single-choice editors use the select control of the browser

**Reason:** it works with the keyboard, a screen reader and a phone with no extra code. The owner can
replace it with a custom control later.

### D-68 Tables have no virtual scrolling

A table adds 50 rows for each scroll step. **Reason:** the code is simple and the browser search works.
A user who scrolls through many thousands of rows in one session will see the page slow down.

### D-69 The deal table sorts by name only for fewer than 1,000 deals

Deals have no index on the name. **Reason:** each index costs one more row written for each deal. See
D-30.

### D-70 Any member creates a tag; only an admin renames or deletes a tag

A member can type a new tag name in the Tags field of a record. **Reason:** tagging must not wait for an
admin. A rename or a delete changes many records, so an admin does it. **To change:** set the permission of
`tags.create` to `config.write` in `src/worker/services/tags.ts`.

### D-71 A tag on more than 5,000 records cannot be deleted in one request

The delete removes the tag from each record: 2 rows written for each record. **Reason:** 5,000 records use
10% of the daily write budget of the free plan. **To change:** `TAG_DELETE_LIMIT`.

### D-72 The type of a custom field cannot change

**Reason:** a change of type makes the stored values invalid. Add a new field and archive the old one.

### D-73 Archive hides a custom field; delete removes its definition only

An archived field keeps its values and can be restored. A deleted field cannot be restored. Its values stay
in the `custom` column of each record and never show again. **Reason:** removing the values needs one write
for each record. No cleanup job exists in this version.

### D-74 A removed option of a select field stays in the records

The record shows an empty value for that option. **Reason:** the same as D-73.

### D-75 A saved view is private until its owner shares it

The owner or an admin can rename, change, share and delete a view. Other members can use a shared view and
save their own copy. A workspace has 200 views at most.

### D-76 The filter panel builds one group of conditions

The conditions match "all" or "any". The API accepts nested groups, 4 levels deep and 30 conditions. The
panel shows such a filter as "nested" and offers to clear it. **Reason:** one group covers the common
cases and stays readable at phone width.

### D-77 A filter change applies after 250 ms, with no "Apply" button

The filter, the order and the columns are in the address of the page. A link to the page shows the same
list. **Trade-off:** each change is one list request.

### D-78 Columns show in the order of the fields

The user chooses which columns show, not their order. An admin sets the order of custom fields in the
settings.

### D-79 A saved view of deals applies to the open pipeline

The deal table always filters by the pipeline that the page shows. The board does not use saved views.

### D-80 "Created is before / is on or after" uses the time zone of the viewer

A saved view stores the instant in UTC. A member in another time zone sees the same records, not the same
calendar day.

## Tooling

### D-50 TypeScript 6.0, not 7.0

**Reason:** `typescript-eslint` 8 supports TypeScript below 6.1.

### D-51 Own table component, not TanStack Table

**Reason:** the server sorts, filters and pages. The client needs only rendering and inline editing.
