# Free-tier budget

This product must run on the Cloudflare free plan. This document holds the limits that the design uses,
where each number comes from, and how far a team can go before it needs the paid plan.

The limits were read from the live Cloudflare documentation on **2026-11-18**. Cloudflare changes these
numbers. Read the source pages again before you rely on them.

## Limits

### Workers

Source: <https://developers.cloudflare.com/workers/platform/limits/> and
<https://developers.cloudflare.com/workers/platform/pricing/>

| Limit                         | Free plan                                 | Paid plan                   |
| ----------------------------- | ----------------------------------------- | --------------------------- |
| Requests                      | 100,000 per day, reset at 00:00 UTC       | no daily limit              |
| CPU time per HTTP request     | 10 ms                                     | 30 s default, 5 min maximum |
| CPU time per Cron Trigger run | 10 ms                                     | 5 min or more               |
| CPU time per email            | same as an HTTP request (10 ms)           | same as paid HTTP           |
| Memory per isolate            | 128 MB                                    | 128 MB                      |
| Subrequests per invocation    | 50 external, 1,000 to Cloudflare services | 10,000                      |
| Cron Triggers                 | 5 per account                             | 1,000                       |
| Worker size                   | 64 MiB uncompressed                       | 64 MiB                      |
| Startup time                  | 1 s                                       | 1 s                         |
| Environment variables         | 64 per Worker, 5 KB each                  | 128                         |
| Static assets                 | 20,000 files per version, 25 MiB per file | 100,000 files               |
| Static asset requests         | free and unlimited                        | free and unlimited          |

Only inbound requests count as requests. Subrequests are not billed.

### D1

Source: <https://developers.cloudflare.com/d1/platform/limits/> and
<https://developers.cloudflare.com/d1/platform/pricing/>

| Limit                               | Free plan                        | Paid plan                     |
| ----------------------------------- | -------------------------------- | ----------------------------- |
| Rows read                           | 5 million per day                | 25 billion per month included |
| Rows written                        | 100,000 per day                  | 50 million per month included |
| Database size                       | 500 MB                           | 10 GB                         |
| Storage per account                 | 5 GB                             | 5 GB included                 |
| Databases per account               | 10                               | 50,000 or more                |
| Queries per Worker invocation       | 50 (one `batch()` counts as one) | 1,000                         |
| Bound parameters per query          | 100                              | 100                           |
| SQL statement length                | 100 KB                           | 100 KB                        |
| Row, string or BLOB size            | 2 MB                             | 2 MB                          |
| Time Travel (point-in-time restore) | 7 days                           | 30 days                       |

How D1 counts:

- **Rows read** are rows scanned, not rows returned. An index reduces the scan.
- **Rows written**: each insert, update or delete counts. Each index that the write touches adds one more
  row written.
- The daily limits reset at 00:00 UTC (7:00 PM US Eastern in winter, 8:00 PM in summer).
- When a daily limit is exceeded, queries return errors until the reset.
- The documentation does not say how writes made by triggers and by FTS5 tables are counted. We measure
  them locally with `meta.rows_written` (see "Measured costs").

### Queues

Source: <https://developers.cloudflare.com/queues/platform/pricing/>

Queues are available on the free plan: 10,000 operations per day, about 3 operations per message, and
24 hours of retention. **This product does not use Queues.** No job needs one (see `decisions.md`).

### Cron Triggers

Source: <https://developers.cloudflare.com/workers/configuration/cron-triggers/>

This product uses 1 of the 5 Cron Triggers of the account. Each run has 10 ms of CPU time on the free plan.

### Email (inbound)

Source: <https://developers.cloudflare.com/email-service/platform/limits/> and
<https://developers.cloudflare.com/email-service/platform/pricing/>

| Limit                         | Free plan                 |
| ----------------------------- | ------------------------- |
| Inbound emails                | unlimited                 |
| Message size                  | 25 MiB                    |
| Routing rules per domain      | 200                       |
| CPU time of the email handler | the Workers limit (10 ms) |

The domain of the inbound address must use Cloudflare DNS. The inbox needs **subaddressing** switched on in
the Email Routing settings, for the reply addresses `inbox+<token>@…`. Subaddressing has no cost.

### Email (outbound, optional)

The CRM sends an email only when a member replies in the inbox. An admin selects one provider. Without a
provider, the CRM sends nothing and the member replies from a mail program (D-144).

Read on 2026-12-14 from <https://resend.com/pricing>, <https://www.brevo.com/pricing/> and
<https://developers.cloudflare.com/email-service/platform/pricing/>.

| Provider                 | Free plan                              | Notes                                                      |
| ------------------------ | -------------------------------------- | ---------------------------------------------------------- |
| Resend                   | 100 emails a day, 3,000 a month        | Needs a verified sending domain.                           |
| Brevo                    | 300 emails a day                       | Needs a verified sending domain. No threading headers.     |
| Cloudflare Email Sending | none: any recipient needs Workers Paid | Workers Paid includes 3,000 a month, then $0.35 for 1,000. |

- Each reply is one subrequest to the provider. The free plan of Workers allows 50 for each request.
- Above the limit of the provider, the reply fails with `email_not_sent` and the kind `quota`. The draft
  stays in the reply box.

### R2 (optional, off by default)

Source: <https://developers.cloudflare.com/r2/pricing/>

10 GB of storage, 1 million Class A and 10 million Class B operations per month are free. To turn on R2,
the account must complete a checkout step.

### Cloudflare Access

Source: <https://developers.cloudflare.com/cloudflare-one/setup/>

Zero Trust Free has no monthly cost. The setup asks for payment details; Cloudflare states that it does
not charge them on the free plan ("this step is still needed but you will not be charged").

**Not confirmed from the product documentation:** the seat limit of the free plan. Checked again on
2026-11-19: only a reference architecture page states it ("for free ... for up to 50 users",
<https://developers.cloudflare.com/reference-architecture/architectures/sase/>).

A self-hosted Access application needs a hostname in a zone of the account. A team with no domain can
protect the `workers.dev` address instead
(<https://developers.cloudflare.com/workers/configuration/cloudflare-access/>). See the README for what
is confirmed for each path.

## Design rules that come from the budget

| Rule                                                                                    | Limit that it protects                   |
| --------------------------------------------------------------------------------------- | ---------------------------------------- |
| Every list uses keyset pagination, 50 rows by default and 100 maximum                   | rows read                                |
| Every list query uses an index; a query on a non-indexed field scans 1,000 rows maximum | rows read                                |
| No screen makes one query per row                                                       | rows read, queries per invocation        |
| Tables keep the smallest set of indexes; rare links use partial indexes                 | rows written                             |
| One update writes one timeline row for all changed fields                               | rows written                             |
| The timeline and the audit log are one table                                            | rows written                             |
| Custom field values are one JSON column on the record                                   | rows written                             |
| Bulk writes use one statement with `json_each(?)`                                       | bound parameters, queries per invocation |
| CSV files are parsed in the browser and sent in batches of 200 rows                     | CPU time                                 |
| HTML of emails is sanitised in the browser                                              | CPU time                                 |
| Aggregates run inside SQL (`INSERT … SELECT … GROUP BY`), not in JavaScript             | CPU time                                 |
| Inbound email is read to a 256 KB cap                                                   | CPU time, row size                       |
| The dashboard reads a rollup table that a cron job fills                                | rows read                                |
| Static assets are served without a Worker invocation                                    | requests                                 |
| Search uses FTS5 inside D1                                                              | no external service                      |
| An import stops at 80,000 rows written per day and resumes after the reset              | rows written                             |

## Measured costs

These numbers come from `tests/budget.test.ts` and from `pnpm seed --large`, which read
`meta.rows_read`, `meta.rows_written` and `meta.size_after` from local D1. Local D1 runs the same engine
as production. The billing counters of a real account were not checked.

<!-- MEASURED:START -->

Measured on 2026-11-18 on local D1 (`wrangler dev` storage), from the `meta.rows_read` and
`meta.rows_written` values of each statement. Local D1 and real D1 use the same SQLite engine. Real D1
billing counts are **not verified**.

| Operation                                                         | Rows written         | Rows read |
| ----------------------------------------------------------------- | -------------------- | --------- |
| Insert a user (`WITHOUT ROWID`, 1 index)                          | 2                    |           |
| Insert a tag (`WITHOUT ROWID`, no index)                          | 1                    |           |
| Insert a person with an email and a company                       | 6                    |           |
| Insert a person without email and company                         | 4                    |           |
| Import batch: 200 people with an email, one `json_each` statement | 1,000 (5 per person) | 400       |
| Duplicate check for a batch: 200 emails with `json_each`          | 0                    | 799       |
| Insert a note on a person (timeline + search index)               | 4                    |           |
| Insert a system timeline row with a person link                   | 2                    |           |
| Insert an audit row with no link                                  | 1                    |           |
| Update a searchable column of a person                            | 3                    |           |
| Update another column of a person                                 | 1                    |           |
| Delete a person                                                   | 2                    |           |
| Read one record by ID                                             | 0                    | 1         |
| List page of 50 people                                            | 0                    | 50        |
| Search by prefix (FTS5)                                           | 0                    | 15        |
| `COUNT(*)` of 202 people                                          | 0                    | 202       |

What the numbers show:

- An FTS5 search index adds about 1 row written per insert on a searchable table.
- Each partial index adds 1 row written only when the row matches its condition.
- A count reads every row it counts. So list screens do not show a total count.
- A 50,000-person import with emails costs about 250,000 rows written. At the 80,000 limit per day, the
  import takes 4 days: 3 full days and a part of day 4.

<!-- MEASURED:END -->

### Read ceilings of the list screens

`tests/records.test.ts` loads 2,500 people and fails when a request reads more rows than its ceiling.

| Request                                                         | Ceiling (rows read) |
| --------------------------------------------------------------- | ------------------- |
| First load of the app (`GET /api/bootstrap`)                    | 20                  |
| One page of 50 records in an indexed order (name, created date) | 110                 |
| The same page with a filter that few rows match                 | 2,300               |
| A list of fewer than 1,000 records in any order                 | 400 for 150 records |
| A sort on a non-indexed field with more than 1,000 candidates   | refused (HTTP 422)  |

What the ceilings mean:

- A page with a filter stops after it reads about 2,000 candidate rows. The API then returns the rows it
  found and `partial: true`. The next page continues from that place.
- The worst list request costs about 2,300 rows read. The free plan allows 5 million each day. That is
  about 2,000 worst-case list requests each day, or about 45,000 plain pages.
- The deal board reads the open deals of one pipeline, 1,000 at most.
- The list of finished tasks has no index. It reads all finished tasks of the selected owner.

### Costs of the workspace configuration

| Action                                  | Rows written                          |
| --------------------------------------- | ------------------------------------- |
| Create, change or delete a custom field | 2 (the field and one audit row)       |
| Create or change a tag                  | 2                                     |
| Delete a tag                            | 2 for each record that has it, plus 2 |
| Create, change or delete a saved view   | 1                                     |

The session request reads the saved views of the caller and the shared views: 200 rows at most.

### Import, export, merge and dashboard

Measured on 2026-11-19 on local D1 with a temporary test. One import batch has 200 rows.

| One import batch of 200 rows                           | Rows read | Rows written | Written per row |
| ------------------------------------------------------ | --------- | ------------ | --------------- |
| People: name only                                      | 822       | 803          | 4               |
| People: name and email                                 | 1,220     | 1,003        | 5               |
| People: name, email, phone, title, company and one tag | 1,425     | 1,403        | 7               |
| People that exist already, choice "Skip"               | 1,022     | 3            | 0               |
| People that exist already, choice "Update", one field  | 1,824     | 803          | 4               |
| Companies: name and domain                             | 824       | 1,003        | 5               |
| Deals: name, value and stage                           | 430       | 803          | 4               |

- A batch uses fewer than 30 database queries. The free plan allows 50 for each request.
- The CPU time of a batch is **not measured**. Local `wrangler dev` has no CPU limit. If a batch passes
  10 ms on the free plan, lower `IMPORT_BATCH_SIZE` in `src/shared/config.ts`.

**A file of 50,000 people** with name and email writes about 250,000 rows. With the limit of 80,000 rows
for each day (D-86), the import needs 4 days: it pauses 3 times. With all fields of the table above, it
writes about 350,000 rows and needs 5 days. On the paid plan, set `IMPORT_DAILY_WRITE_CAP=0`; the import
then needs 250 requests and some minutes.

| Action                                                  | Rows read                           | Rows written |
| ------------------------------------------------------- | ----------------------------------- | ------------ |
| Merge two people; the duplicate has 20 timeline entries | 74                                  | 51           |
| Dashboard request                                       | 1 for each open deal, plus about 70 | 0 to 2       |
| Export, one page of 500 records without a filter        | 501                                 | 1 on page 1  |
| Export with a filter that has no index                  | 1,000 for each request at most      | 1 on page 1  |

- An export of 50,000 people without a filter is 100 requests and about 50,000 rows read.
- The dashboard of a pipeline with 1,000 open deals reads about 1,100 rows.

### Email, lead capture and webhooks

Measured on 2026-11-19 on local D1 with a temporary test. The database had 3,000 people. The size of the
tables has no effect on these numbers: each lookup uses an index.

| Action                                                  | Rows read | Rows written |
| ------------------------------------------------------- | --------- | ------------ |
| Lead from a form: new person, no tag                    | 5         | 12           |
| Lead from a form: new person, one tag                   | 13        | 13           |
| Lead from a form: the person exists                     | 6         | 5            |
| Lead refused: trap field filled, or limit of one minute | 0         | 0            |
| Email: 3 recipients, 2 are people                       | 22        | 10           |
| Email: no recipient is a person (unmatched)             | 8         | 5            |
| Email: the same message a second time                   | 19        | 0            |
| Email from an address that is not a member              | 0         | 0            |
| Cal.com booking: new person                             | 6         | 12           |
| Cal.com booking: the person exists                      | 7         | 5            |
| Cal.com booking: new time                               | 2         | 5            |
| Cal.com booking: cancelled                              | 2         | 1            |
| Generic inbound webhook: the person exists, one note    | 7         | 5            |
| Outbound event, 2 webhooks, both deliveries arrive      | 2         | 0            |
| Outbound event, 2 webhooks, both deliveries fail        | 4         | 6            |
| One retry run for 2 failed deliveries, both fail again  | 8         | 6            |
| Cron run when no delivery waits (webhook part)          | 1         | 0            |

- A change in the CRM with no outbound webhook reads 0 rows for events. With webhooks, it reads one row
  for each webhook and writes nothing when the deliveries arrive.
- A lead form has a daily limit (default 200). A form at its limit costs 1 row read for each refused lead.
  200 new leads cost about 2,600 rows written: 2.6% of the daily limit.
- An email costs about 5 rows written for each matched person. A team that logs 500 emails in one day
  writes about 2,500 to 5,000 rows.
- Each delivery to an outbound webhook is one subrequest. The free plan allows 50 for each invocation;
  the CRM allows 5 webhooks.
- The CPU time of the email handler is **not measured**. The handler reads 256 KB at most and parses the
  message with `postal-mime`. Local `wrangler dev` has no CPU limit. If real email passes 10 ms on the
  free plan, lower `EMAIL_MAX_BYTES` in `src/shared/config.ts`.

### Email inbox

Measured on 2026-12-14 on local D1 with a temporary test, after the fixes of the review. Each lookup uses
an index.

| Action                                                | Rows read | Rows written |
| ----------------------------------------------------- | --------- | ------------ |
| Customer email: new conversation                      | 10        | 9            |
| Customer email: answer in a conversation              | 12        | 8            |
| Customer email: the same message a second time        | 1         | 0            |
| Automatic mail, or mail from the inbox address itself | 0         | 0            |
| Inbox page: 30 conversations                          | 30        | 0            |
| Conversation page: one message                        | 2         | 0            |
| Mark as read                                          | 3         | 1            |
| Close                                                 | 3         | 2            |
| Link a person (one message)                           | 7         | 4            |
| Reply from the CRM                                    | 7         | 8            |
| The same reply a second time (same ID)                | 4         | 0            |
| Reply refused by the provider                         | 8         | 6            |
| Delete an inbox email from a timeline                 | 7         | 5            |

- The daily counter writes 1 row for each customer email. It is included above. A copy of a known message
  with a `Message-ID` uses no place below the cap. A copy without one uses one place and writes 1 row.
- A reply writes its row before it sends (D-143). A refused reply therefore writes the row and removes it.
- The cap `INBOX_DAILY_CAP` (default 500) limits customer email to about 4,500 rows written in one day:
  4.5% of the daily limit.
- A reply also uses the quota of the email provider. See "Email (outbound, optional)".
- With inbox addresses saved on **Settings → Email** (D-148), each email and each conversation page read 1
  more row, and a reply reads 2 more. The start of the app reads 1 more row. Saving the list writes 2 rows.
  These numbers were measured on 2026-12-15. With only the secret `INBOX_ADDRESS`, the numbers above stay.
- The CPU time of the inbox handler is **not measured**. It reads the message in the same way as email
  logging.

### API tokens, REST API and MCP server

Measured on 2026-11-19 on local D1 with a temporary test.

| Action                                        | Rows read | Rows written |
| --------------------------------------------- | --------- | ------------ |
| Check of a token (each REST or MCP request)   | 2         | 0            |
| First use of a token in one UTC day           | 1 more    | 1            |
| Token with a wrong format                     | 0         | 0            |
| Token with a correct format and an unknown ID | 0         | 0            |
| Create a token                                | 1         | 2            |
| List own tokens (one token)                   | 1         | 0            |
| Revoke a token                                | 2         | 2            |

- A REST request costs the check of the token plus the cost of its service. The service costs are the
  same as in the app.
- The browser API keeps a user in memory for 30 seconds. The token check has no such memory: each request
  reads the token row. **Reason:** a revoked token must stop at once.
- Each MCP message is one Worker request. The official client sends 3 requests to connect: `initialize`,
  `notifications/initialized` and one `GET` that the Worker refuses with status 405. Then `tools/list` is
  1 request and each tool call is 1 request.
- An assistant that makes 200 tool calls in one day uses about 200 of the 100,000 Worker requests and
  reads about 400 rows for the token checks.
- A script with a token has no request limit of its own (see D-123). A script in a loop can use the
  100,000 daily requests of the Worker. Revoke its token to stop it.
- The CPU time of an MCP request is **not measured**. The Worker builds the MCP server and the schemas of
  13 tools for each request. Local `wrangler dev` has no CPU limit.

## How far the free plan goes

<!-- ESTIMATE:START -->

Estimates. The record sizes are measured; the request numbers are not.

- **Users:** about 25 to 50 active users. One active user makes about 400 API requests per day, so
  50 users use about 20,000 of the 100,000 daily requests.
- **Records:** measured on 2026-11-19 with `pnpm seed --large`: 50,420 people use 16.3 MB with all indexes
  and the search index. That is about 325 bytes for each person. A timeline entry with a short text uses
  about 500 bytes with its indexes. So the 500 MB database holds about 1 million timeline entries. One
  example that fits: 100,000 people with 8 timeline entries each (about 430 MB). Long notes and stored
  emails use more space, and custom field values make a person larger.
- **Writes:** one edit costs about 3 to 6 rows written, so the daily limit allows about 20,000 edits.
- **Large imports:** measured: an import of 50,000 people takes 4 to 5 days on the free plan, because of
  the limit of 100,000 rows written per day. On the paid plan it takes minutes. See the table above.

The first limits that a growing team meets are the database size and the Access seat limit. The size of
the timeline decides the database size, not the number of people.
<!-- ESTIMATE:END -->

## When a limit is reached

- **Requests:** Cloudflare returns error 1027 until the reset. Static assets still load.
- **Rows read or written:** D1 returns errors until the reset. The app shows a clear message. An import
  pauses and can resume.
- **Database size:** inserts fail. Delete old email bodies or move to the paid plan (10 GB per database).

The Workers Paid plan costs 5 USD per month at the time of writing and removes the daily limits above.
