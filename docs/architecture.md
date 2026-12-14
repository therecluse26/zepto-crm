# Architecture overview

This document tells how the CRM is built and why. For each single choice and its reason, see
[decisions.md](decisions.md). For the numbers of the Cloudflare free plan, see
[free-tier-budget.md](free-tier-budget.md).

## The rule that shapes the design

One team deploys one copy into its own Cloudflare account, and the copy costs nothing or almost nothing.
Each part of the design follows from the limits of the Cloudflare free plan:

- A request, a cron run and an email each get 10 ms of CPU time.
- The database allows 5 million rows read and 100,000 rows written in one day.
- The Worker allows 100,000 requests in one day.

So the Worker does little work for each request, and the database does the heavy work in SQL with
indexes. The browser does the work that needs CPU time: it parses CSV files and it cleans the HTML of
emails.

## The parts

```
                 browser (React app)        scripts, MCP clients      website forms, Cal.com      mail
                        |                           |                          |                   |
              Cloudflare Access (sign-in)           |                          |           Email Routing
                        |                           |                          |                   |
        +---------------+---------------------------+--------------------------+-------------------+------+
        |  static assets        /api/*           /ext/api/v1/*            /ext/lead/*          email()     |
        |  (no Worker run)   Access JWT           /ext/mcp                /ext/hooks/*         handler     |
        |                    + Origin check       API token               key or signature                 |
        |                          \                 |                       /                   /         |
        |                           +----------------+----------------------+-------------------+          |
        |                                         services  (permission check, input schema, logic)        |
        |                                                |                                                 |
        |   one Cloudflare Worker                 ports: Database, Clock, Http, Files, MailSender          |
        +------------------------------------------------+-------------------------------------------------+
                                                         |
                                                 D1 database (SQLite)              Cron Trigger, each 5 minutes
```

There is one Worker, one D1 database and one Cron Trigger. There is no Queue, no Durable Object, no KV
namespace and no R2 bucket.

| Part               | What it does                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static assets      | The built React app in `dist/client`. Cloudflare serves these files without a Worker run, so they cost no request.                                   |
| Worker `fetch`     | A Hono app. It runs only for `/api/*` and `/ext/*` (`run_worker_first` in `wrangler.jsonc`).                                                         |
| Worker `scheduled` | Runs each 5 minutes. It sends webhook deliveries that failed before, and it fills the table for the dashboard.                                       |
| Worker `email`     | Receives email from Cloudflare Email Routing. Mail to the inbox address goes to a conversation; other mail goes on the timeline of the people in it. |
| D1                 | All data. Full-text search uses FTS5 tables in the same database.                                                                                    |

## Folders

```
wrangler.jsonc            the Worker, the D1 binding, the cron trigger
migrations/               SQL migrations, forward only
src/shared/               types, limits and the product name; the Worker and the web app use them
src/worker/index.ts       the three handlers: fetch, scheduled, email
src/worker/platform/      ports (interfaces) and the one file that touches Cloudflare bindings
src/worker/auth/          Access JWT check, dev bypass, the permission policy, crypto helpers
src/worker/http/          the Hono app, the route table, the /ext routes, the setup page
src/worker/services/      all business logic
src/worker/db/            the Drizzle schema, cursors, the filter compiler
src/worker/mcp/           the MCP server: tools that call services
src/worker/jobs/          work that runs after a response or from the cron trigger
src/web/                  the React app
scripts/                  seed data, local setup, the API reference generator
tests/                    Vitest tests that run in the Workers runtime
e2e/                      Playwright tests and the screenshot run
docs/                     this folder
```

## One service layer, four ways in

A **service** is a function made with `defineService` (`src/worker/services/service.ts`). It has a name, a
summary, a permission and an input schema. When a service runs, it does three steps in a fixed order:

1. It checks that the caller has the permission.
2. It validates the input against the schema.
3. It runs the logic.

A service cannot be made without a permission and a schema. The browser API, the REST API, the MCP server
and the inbound handlers all call services. So a rule that holds for one way in holds for all of them.

The **route table** (`src/worker/http/routes.ts`) is one list. Each entry has a method, a path and a
service. The Worker mounts the list two times: at `/api` for the browser and at `/ext/api/v1` for API
tokens. The same list generates [api-reference.md](api-reference.md).

## Sign-in

| Path                          | Caller                    | How the Worker knows the caller                                                                                                        |
| ----------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/*`                      | The React app             | The `Cf-Access-Jwt-Assertion` header from Cloudflare Access. The Worker checks the signature, the issuer and the audience with `jose`. |
| `/ext/api/v1/*`, `/ext/mcp`   | Scripts and MCP clients   | An API token in the `Authorization` header. The database holds only the SHA-256 hash.                                                  |
| `/ext/lead/:formId`           | A form on a website       | A form key (hashed in the database), a trap field, a limit for each minute and a limit for each day.                                   |
| `/ext/hooks/:adapter/:hookId` | Cal.com and other systems | An HMAC-SHA256 signature of the raw body. The Worker checks it before it parses the body.                                              |
| `email()`                     | Cloudflare Email Routing  | The sender must be an active user of the CRM.                                                                                          |

**Fail closed.** If `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is not set, the Worker serves a setup page and
status 503 for every `/api/*` and `/ext/*` path. It runs no database query. It rejects email and does no
scheduled work. A valid API token changes nothing. Tests prove this for every route in the route table.

**Dev bypass.** Local development has no Cloudflare Access. The bypass needs three conditions together:
`ENVIRONMENT` is `development`, `DEV_AUTH_BYPASS` is `true`, and the request is for a loopback host. A
deployed Worker never receives a request for `localhost`, so a wrong variable cannot open a deployed copy.

The Worker accepts only a host below `cloudflareaccess.com` as the team domain. Any other value counts as
"not set".

**Roles.** There are two roles: admin and member. The policy (`src/worker/auth/policy.ts`) maps each
permission to the roles that have it. The first user who signs in becomes an admin, or the users in
`ADMIN_EMAILS`. Later users become members.

**Other protections.**

- A state-changing request on `/api/*` must have an `Origin` header equal to the origin of the app.
- All SQL goes through a `sql` tagged template (`src/worker/platform/sql.ts`) that binds every value. A
  column name can enter a statement only through `ident()`, which accepts letters, digits and `_`. The
  filter compiler maps a field name from a request to a fixed list of columns before it calls `ident()`.
- The web app renders the HTML of an email only through one component that cleans it with DOMPurify. ESLint
  bans `dangerouslySetInnerHTML` in every other file. A Content-Security-Policy header is the second
  barrier.
- An outbound webhook carries the header `X-CRM-Signature: t=<time>,v1=<HMAC-SHA256>`.

## Ports

`src/worker/platform/ports.ts` defines small interfaces: `Database`, `Clock`, `Http`, `Files`,
`JobQueue` and `MailSender`. Only `src/worker/platform/cloudflare.ts` and `src/worker/index.ts` use
Cloudflare bindings. `src/worker/platform/mail.ts` has the `MailSender` adapters for Resend and Brevo;
they use the `Http` port. `cloudflareMailSender` in `cloudflare.ts` uses the optional `send_email` binding.
`MAIL_PROVIDER` selects one adapter. Without it, `disabledMailSender` refuses each send. The inbox
replies through this port only (D-134).
Tests replace the clock and outbound HTTP with fakes. A move to another host needs new adapters, not new
services.

Drizzle defines the schema and makes the migrations. The services do not use the Drizzle query builder;
they write SQL through the `sql` template. This keeps each query visible, so its row cost is easy to
count.

## Data model

Record IDs are UUIDv7 values, stored as lowercase text. They sort by creation time. The browser can make
the ID of a new record, so a repeated create request makes no duplicate.

| Group        | Tables                                                                          |
| ------------ | ------------------------------------------------------------------------------- |
| Records      | `people`, `person_emails`, `companies`, `deals`, `deal_people`                  |
| Pipelines    | `pipelines`, `stages`                                                           |
| Structure    | `field_defs`, `tags`, `record_tags`, `saved_views`, `settings`                  |
| History      | `activity` (the timeline and the audit log in one table), `tasks`               |
| Inbox        | `conversations`; each message is an `email` row in `activity`                   |
| Team         | `users`, `api_tokens`                                                           |
| Integrations | `webhooks_out`, `webhook_retries`, `inbound_hooks`, `lead_forms`                |
| Bulk work    | `imports`, `stats_daily`                                                        |
| Search       | FTS5 tables for people, companies, deals and activity, kept current by triggers |

- A time is an integer: milliseconds in UTC. The browser shows it in the time zone of the viewer.
- A due date and an expected close date are calendar dates (`YYYY-MM-DD`).
- A deal value is a whole number in the smallest unit of the workspace currency.
- Custom field values live in one JSON column of the record, so a record stays one row.
- The `activity` table has a link to a person, a company and a deal. One entry can show on three
  timelines without a copy.
- A message of the inbox has `activity.conversationId`. With a person, it also shows on the timeline of
  that person. A reply finds its conversation by the token in `inbox+<token>@…` (D-138).
- The audit log is the same table. Each change of the settings adds a row with a kind that starts with
  `audit.`. An admin reads all rows in **Settings → Audit log** (`GET /api/audit`).

## How the design saves rows

- Each list uses keyset pagination: 50 rows for a page, 100 at most.
- A sort uses an indexed column. A sort or filter that has no index examines 1,000 rows at most; above
  that, the app asks for a narrower filter.
- A bulk write is one statement with `json_each`, so 200 rows use one bound parameter.
- The dashboard reads a small table (`stats_daily`) that the cron job fills with one `INSERT … SELECT`.
- A large import stops at 80,000 rows written in one UTC day and continues after the daily reset.
- Tests read `rows_read` and `rows_written` from D1 and fail when an action passes its ceiling.

## Work after the response

Some work must not delay the answer: a delivery to an outbound webhook, or the write of "last seen". A
service puts such work in a list, and the Worker runs the list in `waitUntil` after it sends the response.
A webhook delivery that fails writes one row to `webhook_retries`. The cron job tries it again after 1, 5,
30, 120 and 720 minutes.

## The web app

The web app uses React 19, TanStack Router, TanStack Query and Tailwind 4. It has its own components on
Radix primitives. The main parts:

- `src/web/app/` holds the shell, the router, the command palette and the keyboard shortcuts.
- `src/web/features/` holds one folder for each screen group: people, companies, deals, tasks, dashboard,
  import, email and settings.
- `src/web/components/` holds the shared components.

An edit changes the screen first and sends the request second. If the request fails, the screen goes back
and shows the error.

## Tests

| Kind             | Tool                                                | What it covers                                                                                                                                 |
| ---------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit and service | Vitest in the Workers runtime, with a real local D1 | Services, the permission policy, import and duplicate logic, merge, the filter compiler, signatures, email matching, row ceilings, fail closed |
| End to end       | Playwright against `wrangler dev`                   | The main flows in a real browser, the local email handler, an MCP tool call with the official client                                           |
| Accessibility    | axe in Playwright                                   | WCAG 2.1 AA rules on the main screens, light and dark                                                                                          |
| Screens          | Playwright screenshots                              | Each main screen, 2 themes, desktop and phone widths                                                                                           |

`pnpm check` runs the type check, ESLint, Prettier, the API reference check and Vitest. `pnpm e2e` runs
Playwright.
