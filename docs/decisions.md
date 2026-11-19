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

`people.email` has a unique index: two people cannot have the same primary address. `person_emails` holds
only the extra addresses, which a merge writes. **Reason:** most people have one address, so an insert
costs no extra row. A lookup by address reads the two tables. See D-89.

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

The import records its own writes. It pauses at the cap and resumes after the daily reset. The cap is the
variable `IMPORT_DAILY_WRITE_CAP`. **Reason:** an import that uses the full daily limit stops all other
work in the CRM. See D-86 for the details.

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

## Import, export, merge and dashboard

### D-81 An imported person is a duplicate when the email is the same

When the row and the existing person both have no email, the same name makes a duplicate. A row with an
email never matches by name. **Reason:** two people can have the same name. An email belongs to one person.
**Trade-off:** a file without emails cannot update people that have an email.

### D-82 The choice "Do not compare names" cannot make two people with one email

The primary email is unique (D-89). With this choice, a row with an email that exists is a row error.
A row without an email makes a new person.

### D-83 Companies match by name. Deals have no duplicate check

A company is a duplicate when its name is the same after normalisation: case, spaces and punctuation do
not count. If two companies have that name, the oldest company gets the rows. Each deal row makes a new
deal. **Reason:** a deal has no natural key. Two deals with one name for one company are normal.

### D-84 The import creates tags and companies. It does not create users or options

- A company name that does not exist makes a new company.
- A tag name that does not exist makes a new tag.
- An owner email that is not an active member gives the default owner of the import.
- A value that is not an option of a select field is a row error.

**Reason:** tags and companies are data. Users and field options are configuration.

### D-85 The choice "Update" changes only the fields that have a value in the row

An empty cell never clears a field. Tags from the row are added; no tag is removed. A row that changes
nothing counts as skipped.

### D-86 The daily write limit of imports is for the workspace, not for one import

The app adds the real `rows_written` of each batch. All imports of the UTC day count together.
The default limit is 80,000 rows. `IMPORT_DAILY_WRITE_CAP=0` removes the limit; use this on the paid plan.
The check runs before a batch, so the total can pass the limit by one batch (about 1,500 rows).
The writes of normal work are not in this number.

### D-87 A member continues or cancels only the member's own imports

An admin continues or cancels all imports. All members see the list of recent imports.

### D-88 To continue an import, the user selects the same file again

The file stays in the browser; the server stores no file. The app checks the row count and the mapped
columns of the file. It does not compare the contents. **Trade-off:** a changed file with the same number
of rows continues from the stored row.

### D-89 The primary email of a person is unique in the database

`people_email` is a unique partial index. The table `person_emails` holds only extra addresses.
**Reason:** the unique index lets one SQL statement skip duplicates in a batch, and removes one row
written per person. Migration `0002_indexes.sql` deletes the copies of primary addresses.

### D-90 Merge rules

- The open record stays. The duplicate is deleted.
- A field of the kept record wins. An empty field takes the value of the duplicate.
- The user can take a field from the duplicate. The first and the last name of a person move together.
- Custom fields and tags are joined.
- The timeline, the tasks, the deal links and the people of a company move to the kept record.
- An email address of the duplicate that is not the final primary address becomes an extra address.
- The timeline gets one entry "Merged with …". The entry stores the fields of the deleted record.
- A merge is one database batch. It cannot be undone in the app.

### D-91 The dashboard reads live data for deals and a daily summary for activity

- Open value by stage: a live query on the board index. Cost: one row read for each open deal.
- Deals won and lost: a live query on the index `deals_closed`. Days are the days of the viewer.
- Activity by member: the table `stats_daily`. It counts notes, calls, meetings and emails by UTC day.
  The cron job and each dashboard request add the new timeline entries one time.

**Trade-off:** activity near midnight can count on the next or the previous day for a viewer who is not
in UTC. An entry that a user deletes later stays counted.

### D-92 A deal that an import marks as won or lost closes at the time of the import

The file has no close time. The dashboard then shows these deals on the day of the import.

### D-93 Export rules

- The export has the records of the open view: its filter and its columns.
- The order is the order of creation, not the order of the view. **Reason:** this order has an index, so an
  export of any size works.
- One request returns 500 records at most. The browser builds the file.
- Cells have names, not IDs. The owner cell has the email of the member, so an import finds the member.
- A cell that starts with `=`, `@`, tab or carriage return gets a `'` in front. So does a cell that
  starts with `+` or `-` and has a letter. **Reason:** a spreadsheet program must not run a record value
  as a formula. A phone number such as `+1 555 0100` stays as it is.
- The file starts with a byte order mark, so that Excel reads UTF-8.
- The first page of an export writes one audit entry.

### D-94 The charts are HTML and CSS, not SVG and not a chart library

**Reason:** the two charts are bar charts. HTML bars follow the width of the page without measurement
code. "Won" has the accent colour and "Lost" is grey, so the interface keeps one accent colour. Each
chart has a table view with the same numbers.

## Tooling

### D-50 TypeScript 6.0, not 7.0

**Reason:** `typescript-eslint` 8 supports TypeScript below 6.1.

### D-51 Own table component, not TanStack Table

**Reason:** the server sorts, filters and pages. The client needs only rendering and inline editing.
