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

### D-134 A deleted task can be undone for five seconds

The task leaves the lists at once and a message offers "Undo". The `DELETE` request goes to the server
only when the message goes away without "Undo": it timed out, was closed, or a newer message pushed it
out. **Reason:** "Delete task" is one click in a menu with no question first, and the user can undo a
wrong click (D-63). **Cost:** if the tab closes within the five seconds, the task is not deleted.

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

## Email logging, lead capture and webhooks

### D-95 Outbound webhooks send one event for each change

The events are in `WEBHOOK_EVENTS` in `src/shared/config.ts`. A deal update sends the most specific
event only: `deal.won`, `deal.lost`, `deal.stage_changed` or `deal.updated`. An import sends one
`import.completed` event, not one event for each row.

**Reason:** a receiver must not get the same change two times. An import of 50,000 rows must not make
50,000 requests.

### D-96 A delivery runs after the response; only a failure writes a row

The Worker sends the event in `waitUntil`. A delivery that arrives writes nothing. A delivery that fails
writes one `webhook_retries` row. The cron job sends it again after 1, 5, 30, 120 and 720 minutes. After
the fifth retry the event is dropped. The cron job sends 10 retries at most in one run.

**Reason:** the free plan limits rows written. A delivery log for each event would cost more rows than
the change itself. **To change:** `RETRY_DELAYS_MIN` in `src/worker/services/webhooks.ts`.

**Not there:** a delivery history in the interface. The settings page shows the count of failures and the
last error only.

### D-97 A webhook that fails 20 times in a row is switched off

A delivery that arrives sets the count to zero. An admin switches the webhook on again in the settings.

**Reason:** a dead address must not use requests and rows each day without end.

### D-98 The signature of an outbound delivery

Header `X-CRM-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The headers
`X-CRM-Event` and `X-CRM-Delivery` have the event name and the delivery ID. A retry has the same body
and delivery ID and a new time. The receiver refuses a time that is more than 5 minutes old.

The CRM shows the secret one time, at the creation. The database holds the secret as plain text.

**Reason:** an HMAC needs the secret itself; a hash of the secret cannot sign. The same is true for the
secrets of inbound webhooks (D-104). A person who can read the D1 database can read these secrets. API
tokens and lead form keys are different: the database holds only their hash.

### D-99 Rules for the address of an outbound webhook

- HTTPS only, a public host name, no user name or password in the address. In development,
  `http://localhost` and `http://127.0.0.1` are also permitted.
- A redirect is a failure. The CRM does not follow it.
- A delivery has 5 seconds to answer.
- A workspace has 5 outbound webhooks at most (`MAX_WEBHOOKS`).

**Reason:** only an admin sets the address, but the rules still stop a request to an internal address by
mistake. The limit of 5 keeps one change far below the limit of 50 subrequests.

**Limit:** the CRM checks the text of the address. It does not resolve the DNS name. A public name that
points to a private IP address passes the check. A Worker cannot reach the private network of the team,
so the risk is small.

### D-100 A lead needs an email address

The lead endpoint accepts JSON and HTML form posts from any origin (CORS `*`). The fields are `email`
(required), `name`, `firstName`, `lastName`, `phone`, `company`, `title` and `message`. Other fields
are ignored.

**Reason:** the email address is how the CRM finds a person that exists already. A lead without an
address would make a duplicate at each submission. **To change:** `leadInput` in
`src/worker/services/leads.ts`.

### D-101 Data from outside never changes a person that exists

A lead, a booking or a generic webhook event for a known email address adds a timeline entry. It does
not change the name, the phone number, the owner or the tags of the person. The details from the form go
into the note. A company is linked only when a company with the same name exists already; a form does
not create companies.

**Reason:** a public form is not a trusted source. A visitor who knows the address of a customer must
not be able to overwrite the data of that customer.

### D-102 Limits of a lead form

- A hidden trap field (`website`). A submission with text in it gets the answer "ok" and is dropped.
- 5 submissions for each sender (IP address) and 60 for each form in one minute. These counters are in
  the memory of one Worker isolate. They are not exact: Cloudflare can run many isolates.
- A daily limit for each form, default 200, stored in D1. This limit is exact. It starts again at
  00:00 UTC (7:00 PM Eastern in winter, 8:00 PM in summer).

**Reason:** the daily limit is the real protection of the free plan: a flood can cost 200 leads for each
form at most. The Rate Limiting binding is not used, because the documentation does not confirm it for
the free plan (D-04). **Not there:** a CAPTCHA. Cloudflare Turnstile is free and is the next step if a
form gets spam.

### D-103 The key of a lead form is hashed and is not a strong secret

The database holds the SHA-256 hash of the key. The CRM shows the key one time. An unknown form, a form
that is off and a wrong key give the same answer (404). The answer to a good submission does not tell if
the person was known.

**Reason:** the key is in the HTML of a public website, so any visitor can read it. The key stops blind
scans of form IDs; the limits of D-102 stop abuse.

### D-104 Each inbound webhook address has its own secret

The Worker computes the HMAC-SHA256 of the raw body and compares it in constant time before it parses
the JSON. A wrong signature gets 401. An unknown address, an address that is off and a wrong adapter get 404. The secret is shown one time and stored as plain text (reason: D-98).

### D-105 A Cal.com booking goes on the timeline of the first attendee

The first attendee with a valid email address becomes the person (found or created). When the email
address of the organizer is the address of an active member, that member is the author of the meeting
and the owner of a new person. Other attendees are in the data of the entry only.

**Reason:** most bookings have one guest. One entry for each attendee would write more rows and would
show one meeting many times.

### D-106 A new time moves the meeting; a cancellation marks it

`BOOKING_RESCHEDULED` changes the time of the timeline entry that exists and keeps the old time in the
data. `BOOKING_CANCELLED` keeps the entry and shows it as cancelled with the reason. All other Cal.com
events are accepted and ignored. A repeated event changes nothing.

**Reason:** the timeline shows one meeting as one entry. A cancelled meeting is part of the history of a
customer.

### D-107 The generic inbound webhook has one fixed format

A JSON body with `email` (required) and the optional fields `name`, `firstName`, `lastName`, `phone`,
`company`, `title`, `subject`, `note` and `externalId`. The signature is in `X-Signature-256` or
`X-Hub-Signature-256`, with or without the prefix `sha256=`. The same `externalId` adds a note one time.

**Reason:** a tool such as Zapier, n8n or a script can make this format. A new product with its own
format needs a new adapter in `src/worker/services/hooks.ts`: one object with a signature header and a
handler.

### D-108 Any address that Email Routing sends to the Worker is the address of the CRM

The CRM has no setting for its email address. The `From` header of the email must be the address of an
active member. Other email is rejected at the SMTP level, so the sender gets a bounce message.

**Reason:** the address is a routing rule in the Cloudflare dashboard. A second copy in the CRM could be
wrong. **Exception since D-137:** mail to `INBOX_ADDRESS` goes to the inbox, not to email logging. **Limit:** a `From` header can be forged (D-43). A forged email can add a false entry to a
timeline. It cannot read data. The CRM does not check the SPF, DKIM or DMARC result of an email in v1.

### D-109 How an email finds its person

- An email with other recipients than the CRM address is an email that the member sent. It goes on the
  timeline of each recipient (To and Cc) who is a person, by primary or extra email address. The limit
  is 5 people. Each person gets one entry.
- An email with the CRM address as the only recipient is a forward. The CRM reads the header block that
  the mail program adds ("Forwarded message", "Original Message", "Begin forwarded message"). The first
  sender is the person. If the first sender is the member, the first recipients are the people.
- The time of the entry is the `Date` header. For a forward, that is the time of the forward, not the
  time of the first email.
- The `Message-ID` makes the entry unique. The same message a second time changes nothing.

**Reason for one entry for each person:** the timeline query of a person uses one index on `personId`.
A link table for many people would add a join to each timeline request. **Limit:** an entry is linked to
the person and to the company of the person. It is not linked to a deal automatically.

### D-110 An email that matches no person waits in "Unmatched email"

Each member sees the list. A member links an email to a person, creates the person from the address, or
deletes the email.

**Reason:** the CRM does not create people from email automatically. A member often sends email to
addresses that are not customers.

### D-111 What the CRM keeps of an email

- The Worker reads the first 256 KB of the message (`EMAIL_MAX_BYTES`).
- It keeps the plain text, 20,000 characters at most, and the addresses.
- It keeps the HTML only when the message has an HTML part and the HTML has 60,000 characters at most.
- It keeps the names and types of attachments. It does not keep the attachments.
- A timeline request gives the text and a flag `hasHtml`. The HTML comes with the request for one entry.

**Reason:** 10 ms of CPU and 500 MB of storage. 10,000 emails with 20,000 characters each are 200 MB.
**To change:** the constants `EMAIL_*` in `src/shared/config.ts`.

### D-112 An email shows as plain text first

"Show the formatting" loads the HTML and renders it through `<SanitizedHtml>` (D-44). The allowlist has
text tags, lists, tables and links. It has no images, no styles, no forms and no frames. A link keeps
only an `http`, `https` or `mailto` address and opens in a new tab.

**Reason:** plain text is safe and fast, and most business email reads well as text. No image means no
tracking pixel reports that a member opened the email in the CRM.

### D-113 Only an admin manages integrations

Webhooks, inbound webhook addresses and lead forms need the permission `integrations.manage`. A member
sees the email setup page and the unmatched email list.

## REST API and MCP server

### D-114 A token is `crm_<token ID>_<secret>`

The first part is fixed (`API_TOKEN_PREFIX`). A secret scanner can find a leaked token by it. The second
part is the ID of the token row, so the check reads the row by its primary key. The third part is 32
random bytes. The database holds only the SHA-256 hash of the third part (see D-16). The check compares
the hashes in constant time and gives the same answer for every failure.

### D-115 A token acts as the user who made it

A token has the role of its user and one of two scopes: `full` or `read`. A `read` token can read,
search and export; it cannot change data. There are no finer scopes (for example "deals only").
**Reason:** two scopes cover a script that reports and a script that writes, with one rule that is easy to
test. The tokens of a disabled user stop. A change of the role of a user changes the tokens of that user
at once.

The timeline and the audit log show the user as the author of a change. They do not show that a token
made the change, or which token. **The owner may want** the token name in the audit log.

### D-116 A token cannot make, list or revoke tokens

Only a person who is signed in through Cloudflare Access manages tokens. **Reason:** a leaked token must
not be able to make a second token that stays after the first one is revoked.

### D-117 A token has no expiry date

A user has 10 active tokens at most (`MAX_TOKENS_PER_USER`). The settings page shows the last day of
use, so an old token is easy to find. An admin can see and revoke the tokens of all members. A revoked
token stays in the database as a row with `revokedAt`, for the audit log; it is not deleted.
**The owner may want** an expiry date or an automatic revoke after a period without use.

### D-118 The REST API is the route table of the app under `/ext/api/v1`

The Worker mounts one route table two times: at `/api` for the browser (Access sign-in, Origin check) and
at `/ext/api/v1` for tokens (no cookie is read, so no Origin check). **Reason:** one table means the REST
API cannot miss a permission check or an input rule that the app has. The cost: a change of a route for
the app changes the REST API. The version in the path lets a later version live beside this one.
The browser API does not accept a token, and the REST API does not accept an Access sign-in.

### D-119 The MCP server has no session and no stream

The MCP server uses Streamable HTTP in stateless mode. Each `POST` to `/ext/mcp` builds a new server
object with the permissions of the token. A `GET` gets status 405, so there is no long connection.
**Reason:** a session needs a Durable Object or a long connection; both are outside the free-plan design.
The cost: the server cannot send a message that the client did not ask for. No tool needs that.

### D-120 The MCP server uses an API token, not OAuth

A client must be able to send the header `Authorization: Bearer …`. Claude Code and other clients with
custom headers work. A client that accepts only OAuth sign-in cannot connect. **Reason:** an OAuth server
needs storage for clients, codes and refresh tokens, and a consent screen. **The owner may want** OAuth
later for clients that need it.

### D-121 13 tools, and none of them deletes

The tools are: `search`, `get_record`, `list_pipelines`, `list_tasks`, create and update for a person,
a company and a deal, `add_note`, `create_task` and `update_task`. A tool calls the same service as the
REST route, so the role and the scope of the token apply. There is no tool to delete, merge, import or
change the configuration. **Reason:** an assistant can make a wrong call; each change that a tool can
make is easy to correct in the app. The REST API has all routes for a script that needs more.
`list_pipelines` also returns users, tags and custom fields, because other tools need their IDs.

### D-122 A tool error goes back to the model with its reason

A failed tool call returns `isError: true` with the same error code and message as the REST API. The model
can then correct its call. An error that is not expected returns only "Internal error".

### D-123 A token has no request limit of its own

**Reason:** a limit that works needs shared state. The Rate Limiting binding is not confirmed for the
free plan (see D-04), and a counter in D1 costs one row written for each request. The limits of the
Cloudflare plan stop a script that runs away, and an admin can revoke its token.
**The owner may want** a limit for each token when the workspace is on the paid plan.

### D-124 The API reference is generated and checked

`pnpm docs:api` writes `docs/api-reference.md` from the route table and the list of MCP tools.
`pnpm check` fails when the file is not current. The reference shows the input of each route. It does not
show the shape of each response; the types are in `src/shared/types.ts`.

### D-125 The last use of a token is a UTC day

The settings page shows the day without a conversion to the time zone of the viewer. **Reason:** the
database holds one day for each token, not a time (see D-17). The day can differ by one from the local day.

## Audit log, deploy path and documentation

### D-126 The audit log is a read-only list for admins

**Settings → Audit log** shows every row of the `activity` table, newest first: record changes, timeline
entries and changes of the settings. Each row shows the time, the user and a link to the record.

- The list does not show the text of notes and emails. An admin who needs the text opens the record.
- The list has no filter and no export in v1.
- A deleted record keeps a snapshot in `activity.data`. No screen shows the snapshot. An admin can read
  it through `GET /ext/api/v1/audit` when it is below 4,000 characters, or in the database.
- The audit log shows the user, not the API token that the user used (see D-115).

**Reason:** the specification asks for an audit log. A log that nobody can read does not help the admin.
**To change:** add filters by user and kind; they need one more index on `activity`, which adds one row
written to each change.

### D-127 "Sign out" opens the logout address of Cloudflare Access

The control shows only for an Access session. It opens `/cdn-cgi/access/logout`.
**Not verified locally:** local development has no Access session, so no test opens that address.

### D-128 The deploy script builds, then migrates, then deploys

`"deploy": "vite build && wrangler d1 migrations apply DB --remote && wrangler deploy"`.

**Reason:** Cloudflare documents this order for the Deploy to Cloudflare button. The database changes
before the new Worker starts, so new code never runs on an old schema.
**Cost 1:** the first deploy from a terminal needs one plain `wrangler deploy` first. The migration command
fails when the database does not exist yet (read from the Wrangler source, not from the documentation).
The README shows this step. During that first deploy the Worker is closed, so it runs no query.
**Cost 2:** the button runs the `build` script and then `deploy`, so the web app builds two times.
**Verified on 2026-11-19** for the terminal path on a real account. The first `wrangler deploy` created the
database and then failed two times with "This Worker does not exist"; a run one minute later passed.
Wrangler did not write a `database_id` into `wrangler.jsonc`. The deploy button is **not verified**.

### D-129 `wrangler.jsonc` has no `database_id`

Wrangler creates the D1 database on the first deploy (automatic provisioning). The repository has no ID,
because each team has its own database.
**Risk:** the documentation of the deploy button asks for "default values for resource IDs" in one place
and promises new resources in another place. If the button fails, the README gives the manual step.
**To change:** nothing to do before a test with a real account.

### D-130 Only a host below `cloudflareaccess.com` is a team domain

`ACCESS_TEAM_DOMAIN` must match `<team>.cloudflareaccess.com`. Any other value counts as "not set" and
gives the setup page.
**Reason:** the deploy button asks for the two secrets before the owner has them. A placeholder value must
not look like a configuration. The rule also stops a wrong host from being the token issuer.
**To change:** if Cloudflare gives team domains on another host, extend `TEAM_DOMAIN` in
`src/worker/env.ts`.

### D-131 The README has two Access paths: own domain, or `workers.dev`

Path A (own domain, a self-hosted Access application, a Bypass application for `ext/*`) follows the
Cloudflare documentation step by step. Path B (`workers.dev`, "Protect this Worker behind Access") costs
nothing and needs no domain.
**Not confirmed for path B:** where the dashboard shows the AUD tag, and a Bypass rule for `/ext/*`. So on
path B the REST API, the MCP server, lead forms and inbound webhooks are possibly not reachable.
**Effect on the promise:** the CRM in the browser needs no domain. Inbound email always needs a domain
with Cloudflare DNS. A domain is the only item that can cost money.

### D-132 The secrets of the deploy button have descriptions in `package.json`

`cloudflare.bindings.<NAME>.description` in `package.json` gives the text that the button shows for each
secret. `.dev.vars.example` has only the two production secrets, with empty values. The dev bypass
variables are not in that file, because the button turns each line into a production secret.

### D-133 The upgrade guide uses Time Travel, not `wrangler d1 export`

**Reason:** Cloudflare does not export a database that has virtual tables, and search uses FTS5.
**Cost:** there is no full SQL copy of the data outside Cloudflare. The CSV export and the REST API are
the two ways out. **To change:** add a job that removes the FTS5 tables, exports, and builds them again;
an export blocks other requests while it runs.

## Email inbox

The plan with the facts of each provider is [plans/email-inbox.md](plans/email-inbox.md). The owner
approved it on 2026-12-14.

### D-135 Sending goes through the `MailSender` port

`src/worker/platform/ports.ts` defines `MailSender`. The adapters are `resendSender` and `brevoSender` in
`src/worker/platform/mail.ts`, and `cloudflareMailSender` in `src/worker/platform/cloudflare.ts`.
`MAIL_PROVIDER` selects one adapter: `resend`, `brevo` or `cloudflare`. Without a complete configuration,
`disabledMailSender` refuses each send.

- Each adapter changes the errors of its provider into one `MailSendError` with a kind: `rejected`,
  `quota`, `temporary` or `config`. The services know only these kinds.
- An error message never contains the API key. A test checks this.
- `threading` tells if the adapter can send `In-Reply-To` and `References`. Brevo cannot.

**Owner.** The owner asked for a generic port, so no service depends on one provider.
**To change:** a new provider is one new adapter and one new value in `MAIL_PROVIDERS`.

### D-136 Resend is the first provider; Cloudflare Email Sending is not the default

Resend (100 emails a day) and Brevo (300 emails a day) have free plans. Cloudflare Email Sending sends to
any recipient only on Workers Paid.
The `send_email` binding is not in `wrangler.jsonc`. An admin who uses Cloudflare adds it.
**Reason:** a binding that a free account cannot use can possibly make the deploy button fail.
**Not verified:** that failure. Nobody has tested it.

### D-137 One shared inbox, one assigned member for each conversation

Customers write to the inbox addresses (D-148). Each conversation has a status (`open` or `closed`), an
optional assigned member and an optional person.
**Owner.** A small team shares one address; an inbox for each member needs a
routing rule for each member.

### D-138 A reply comes from the inbox address with the name of the member

`From` is `"<member> (<workspace>)" <reply-from address>`. `Reply-To` is
`<reply-from local part>+<replyToken>@<domain>`. The reply-from address is one of the inbox addresses (D-148).
The subject starts with `Re:`. Below the text of the member, the email quotes the last message of the
customer. The timeline keeps only the text of the member.
**Owner.** The answer of the customer always comes back to the CRM, not to the
private address of a member.

### D-139 A reply finds its conversation by the token, then by `References`

1. The `+token` part of the envelope recipient matches `conversations.replyToken`.
2. A message ID in `In-Reply-To` or `References` matches `activity.externalId` (`inbox:<message-id>`).
3. No match: a new conversation.

The token is 20 random characters (base32). Email Routing must have **subaddressing** switched on, or it
rejects mail to `inbox+<token>@…`.
**Reason:** threading cannot use our own `Message-ID`. Cloudflare does not let a sender set it, and Brevo
accepts no standard headers. The token works with each provider.
**Risk:** the token is not a strong secret. A stranger who knows it can add one message to that
conversation.

### D-140 The inbox accepts mail from any sender, below a daily cap

- An unknown sender starts a conversation without a person. The page shows **Create person** and
  **Link to a person**. A later message fills an empty person link only when it comes from the contact
  of the conversation. A colleague of the customer in "Reply all" is not the customer.
- `INBOX_DAILY_CAP` (default 500) limits the accepted messages in one UTC day. The counter is the
  settings row `inboxDay`. Above the cap, the CRM rejects the mail and the sender gets a bounce. A copy of
  a message that the CRM has already uses no place below the cap, when the message has a `Message-ID`.
  Without one, the CRM finds the copy only after the message is read, so the copy uses one place. Almost
  all mail has a `Message-ID`. An ID built from the raw headers before the read could differ from the ID
  after it, and real copies would then go through.
- Automatic mail (`Auto-Submitted`, `Precedence: junk` or `auto_reply`, `X-Autoreply`, delivery reports)
  and mail from the inbox address itself are dropped without a bounce. The CRM never sends an automatic
  reply. So an out-of-office reply cannot start a loop.
- Mail with `List-Id`, `Precedence: list` or `Precedence: bulk` is accepted. **Owner:** a customer can
  write from a group address (a Google Group) or a helpdesk tool, and these send the same headers. A lost
  customer is worse than some noise, and the daily cap limits the cost.
- `lastMessageAt` is the time of arrival, not the `Date` header. A sender cannot move a conversation to the
  top of the inbox with a false date. The messages of a conversation are also in the order of arrival
  (`pk`), so the reply quotes and threads on the newest customer message. The index
  `activity_conversation` is on `conversationId` alone for this order (migration `0004`).

**Owner.** The cap keeps spam from using the daily budget of rows written: 500
messages write about 4,500 rows.

### D-141 Each message of a conversation is an `email` row in `activity`

The new column `activity.conversationId` links the row to its conversation. With a person, the message also
shows on the timeline of the person, with a link to the conversation.

- `externalId` has the prefix `inbox:`. The same message can also arrive at the logging address (D-108)
  and is then not a duplicate.
- Inbox rows are not in **Unmatched email**. They have their conversation.
- A deleted person leaves the conversation and its messages. They lose the link to the person.
- A merge moves the conversations of the removed person to the kept person.
- A member can delete an inbox email from a timeline. The conversation then shows the newest message that
  is left in the inbox list. A reply that is being sent cannot be deleted during its first minute.
- Search shows a timeline hit only with a record to open. An inbox email of an unknown sender has none, so
  search leaves it out in SQL, and it uses no place of the limit.

**Reason:** one table for the timeline and the audit log (see the architecture). A second message table
needs its own search, deletion and merge rules.

### D-142 The permission `email.send`: an API token never sends email

`conversations.reply` needs `email.send`. Each member in the browser has it. An API token does not have
it, also with full scope.
**Reason:** an email goes to a person outside the team, and nobody can take it back. A script or an AI
assistant with a token must not send email in the name of the team.
**To change:** a token scope for sending, when the owner asks for it.

### D-143 A reply is sent during the request, one time

- The browser makes the ID of the reply. Resend also gets the ID as `Idempotency-Key`.
- The CRM writes the row of the reply **before** it sends, with `sending: true` in its data. This row is a
  claim. A second request with the same ID finds it: during the send it gets status 409 (`conflict`), and
  after the send it gets the first reply. So one ID sends one email, with each provider.
- After the send, the CRM completes the row and the conversation.
- A provider error of the kind `rejected`, `quota`, `temporary` or `config` means "not sent". It removes the
  claim. The page shows the error and keeps the draft, so the member can try again. The next
  try has a new ID, because a provider can keep the key of a failed request. The CRM does not try
  again by itself.
- The kind `unknown` means "possibly sent": a broken connection, no answer within 45 seconds
  (`MAIL_SEND_TIMEOUT_MS`), an answer "OK" without a message ID, or a Cloudflare error without a code. The
  time limit is shorter than the window of one minute below, so a reply request always ends inside it. The claim then stays, also after an error that is not a `MailSendError`.
- `email_not_sent` has the status of the kind: `rejected` 422, `quota` 429, `temporary` 502, `config` 503,
  `unknown` 502.

**Reason:** a customer must never get one reply two times. Brevo and Cloudflare take no idempotency key, so
only the claim stops a second send.
**Risk:** after an unknown result, nobody knows if the email went out. The timeline shows the reply as
"Not confirmed", and the same draft cannot send again. For one minute, the same ID gets 409 ("being sent");
after that, it gets `email_not_sent` with the kind `unknown`. If a member deletes the claim during the
send, the CRM writes the row again after the send and still answers with success, so the member does not
send the reply a second time. The reply box asks the member to look in the
sent mail of the provider, and offers **Send it as a new reply**. That button uses a new ID, so it can send
a second copy; the member decides.
**Cost:** a reply that the provider refuses writes 6 rows: the claim and its removal.

### D-144 Without a provider, a reply uses the mail program of the member

The reply box becomes a `mailto:` link. It fills in the customer address, the `Re:` subject and
`inbox+<token>@…` in **Cc**. Mail from an active member to that address is a reply in that conversation,
when Email Routing proved the member's domain (D-147). Mail from a member to the inbox address without a token goes
to email logging (D-108).
**Reason:** the inbox then works on a free account with no email provider. The address is in Cc and not in
Bcc, so an answer of the customer with "Reply all" also comes into the conversation.
**Cost:** the reply comes from the private address of the member. An answer with "Reply" (not "Reply all")
goes only to that address and not to the CRM.

### D-145 The mail settings are secrets, not in the repository

`INBOX_ADDRESS`, `MAIL_PROVIDER` and `MAIL_API_KEY` are not in `wrangler.jsonc` and not in
`.dev.vars.example`. The README tells the admin to add them as secrets. Since D-148, the inbox addresses
can also be saved in the app; `INBOX_ADDRESS` then is only the default.
**Reason 1:** the deploy button asks for each line of `.dev.vars.example` (D-132). A new team does not
have these values yet.
**Reason 2:** `wrangler deploy` removes plain variables that were added in the dashboard. Secrets stay.

### D-146 The inbox list is in the order of the last message

Unread conversations have a dot and bold text. They are not sorted first.
**Reason:** "unread first" needs one more index on `conversations`, and a short inbox does not need it.

### D-147 Mail counts as the mail of a member only when Email Routing proved the domain

The `From` header can be forged, and each customer knows the reply token of their conversation. So mail
with the address of a member is the mail of the member only when all of these are true:

- The first `Authentication-Results` header comes from `mx.cloudflare.net`. Email Routing puts this header
  first; a sender can add more headers after it, and the CRM ignores them.
- That header has `dmarc=pass` (and, if it names `header.from`, that domain is the domain of the sender),
  **or** it has `dmarc=none` and `dkim=pass` with `header.d` equal to the domain of the sender.
- The message has one `From` address.

`dmarc=fail` and the other DMARC results always refuse. SPF alone does not count: it proves the envelope
domain, not the `From` domain. Other mail with the address of a member is a customer message. In a
conversation, it then does not mark the conversation as read and does not assign it.
**Owner.** The owner decided this after the first review of the pull request; the DKIM rule came from the
second review. Without the check, a customer could write a false "reply of Alice" into the conversation.
**Reason for DKIM:** a domain without a DMARC record gives `dmarc=none`. A DKIM signature of the same
domain is the same proof that DMARC uses, so a team without DMARC can still reply from a mail program.
**Cost:** a member whose mail has no DKIM signature of their own domain, and no DMARC pass, cannot reply
through the mail program into a conversation. Their mail shows as a customer message. Email logging
(D-108) does not have this check.
**Source:** <https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results>,
read on 2026-12-14.

### D-148 An admin sets the inbox addresses and the reply-from address in the app

**Settings → Email** lists the inbox addresses, at most 10. An admin adds and removes them, and marks one
as the address that replies come from. The list is the settings row `inboxAddresses`:
`{ "addresses": [...], "replyFrom": "..." }`. The permission is `config.write`, and each change writes an
audit entry.

- While no list is saved, the secret `INBOX_ADDRESS` is the only address and the reply-from address. An
  empty list goes back to it. Older setups therefore work without a change.
- Mail to any inbox address, or to `<address>+<token>@…`, goes to the inbox. Mail to another address goes
  to email logging.
- A reply token works at each inbox address. So a change of the reply-from address breaks no thread.
- Mail from any inbox address is dropped, and no inbox address goes in the Cc of a reply.
- The email provider no longer needs `INBOX_ADDRESS`. A reply without an inbox address gets
  `email_not_sent` with the kind `config`.

**Owner.** The owner wanted `support@` and `admin@` in one inbox, with replies from `support@`, and the
choice in the app rather than in secrets.
**Cost:** with a saved list, each email, each start of the app and each conversation page read 1 more row,
and a reply reads 2 more. Saving the list writes 2 rows.
**Limit:** each address needs its own Email Routing rule, and the CRM cannot check the rules. The email
provider must accept the reply-from address.

## Tooling

### D-50 TypeScript 6.0, not 7.0

**Reason:** `typescript-eslint` 8 supports TypeScript below 6.1.

### D-51 Own table component, not TanStack Table

**Reason:** the server sorts, filters and pages. The client needs only rendering and inline editing.
