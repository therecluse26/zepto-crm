# API reference

<!-- This file is generated. Do not edit it. Change the services, then run `pnpm docs:api`. -->

The REST API and the MCP server of crm use the same services as the app.
They have the same permission checks and the same input rules.

## Sign-in

Make an API token in the app: **Settings → API tokens**. The app shows the token one time.
Send the token in a header with each request:

```
Authorization: Bearer crm_0193a5e2c0de7000800000000000abcd_…
```

- A token acts as the user who made it. It has the role of that user.
- A token with the scope `read` cannot change data.
- A token cannot make, list or revoke tokens.
- A revoked token stops at once. The tokens of a disabled user stop too.
- A wrong token gives status 401.

## REST API

The base address is `https://<your-crm-host>/ext/api/v1`.

```sh
curl -H "Authorization: Bearer $CRM_TOKEN" "https://<your-crm-host>/ext/api/v1/people?limit=10"
```

- Send and get JSON. A `POST`, `PATCH` or `PUT` request needs `Content-Type: application/json`.
- An ID is a UUIDv7 as lowercase text. A client can set the `id` of a new record.
  A second create request with the same `id` returns the first result.
- A time is a number: milliseconds since 1970-01-01 in UTC. A date is text: `YYYY-MM-DD`.
- A deal value is a whole number in the smallest unit of the workspace currency (for example cents).
- A list gives `items` and `nextCursor`. Send `nextCursor` as `cursor` to get the next page.
  `nextCursor` is `null` on the last page. `limit` is 50 by default and 100 at most.

### Errors

An error has this body: `{ "error": { "code": "…", "message": "…", "details": … } }`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `bad_request` | The request cannot be read. |
| 401 | `unauthenticated` | The token is missing or not valid. |
| 403 | `forbidden` | The user or the token scope does not have the permission. |
| 404 | `not_found` | The record or the route does not exist. |
| 409 | `conflict` | The change conflicts with data that exists, for example a second person with the same email. |
| 422 | `validation_failed` | The input is not valid. `details` lists each field. |
| 422 | `too_many_rows` | The sort needs a narrower filter. The message tells what to add. |
| 429 | `write_budget_reached` | The database reached a daily limit of the Cloudflare plan. The limit resets at 00:00 UTC. |
| 422, 429, 502, 503 | `email_not_sent` | The email provider did not send a reply. `details.kind` is `rejected`, `quota`, `temporary`, `config` or `unknown`; with `unknown` the email was possibly sent. |
| 500 | `internal` | The Worker failed. The body has no details. |
| 503 | `access_not_configured` | Cloudflare Access is not set up. The Worker serves no data. |

### Filters

A list route accepts a `filter`. In a query string, the filter is JSON text that is URL-encoded.

- A condition: `{ "field": "ownerId", "op": "eq", "value": "<user ID>" }`
- A group: `{ "and": [ … ] }`, `{ "or": [ … ] }` or `{ "not": … }`
- Operators: `eq`, `neq`, `contains`, `starts`, `gt`, `gte`, `lt`, `lte`, `in`, `has`, `hasNot`, `empty`, `notEmpty`
- A field is a built-in field of the record, `custom.<field ID>` or `tag`.
  A tag condition uses `has` or `hasNot` with a tag ID.

### Routes

- [Session](#session)
- [Users](#users)
- [People](#people)
- [Companies](#companies)
- [Deals](#deals)
- [Pipelines](#pipelines)
- [Timeline](#timeline)
- [Tasks](#tasks)
- [Search](#search)
- [Custom fields](#custom-fields)
- [Tags](#tags)
- [Saved views](#saved-views)
- [Import](#import)
- [Merge](#merge)
- [Audit log](#audit-log)
- [API tokens](#api-tokens)
- [Dashboard](#dashboard)
- [Email](#email)
- [Inbox](#inbox)
- [Webhooks](#webhooks)
- [Inbound webhooks](#inbound-webhooks)
- [Lead forms](#lead-forms)

## Session

### `GET /bootstrap`

Returns what a client needs at the start: the caller, the workspace, users, pipelines, custom fields and tags.

- Permission: `me.read` (admin, member; also a `read` token)
- Success status: 200

### `GET /me`

Returns the signed-in user.

- Permission: `me.read` (admin, member; also a `read` token)
- Success status: 200

## Users

### `GET /users`

Lists all users of the workspace.

- Permission: `config.read` (admin, member; also a `read` token)
- Success status: 200

### `PATCH /users/:id`

Changes the name, role or status of a user. Admin only.

- Permission: `users.manage` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 120 characters at most | no |  |
| `role` | `"admin"` or `"member"` | no |  |
| `status` | `"active"` or `"disabled"` | no |  |

## People

### `GET /people`

Lists people. Supports a filter, a sort and a cursor.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `filter` | [filter](#filters), as JSON text | no |  |
| `sort` | string, 80 characters at most | no |  |
| `dir` | `"asc"` or `"desc"` | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

### `POST /people`

Creates a person. The client may set the ID (UUIDv7); a second request with the same ID returns the first result.

- Permission: `records.write` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `firstName` | string, 120 characters at most | no | Default: `""`. |
| `lastName` | string, 120 characters at most | no | Default: `""`. |
| `email` | string, 254 characters at most or null | no |  |
| `phone` | string, 60 characters at most or null | no |  |
| `title` | string, 160 characters at most or null | no |  |
| `companyId` | string or null | no | Default: `null`. |
| `ownerId` | string or null | no |  |
| `custom` | object | no | Default: `{}`. |
| `tagIds` | list of string, 50 at most | no | Default: `[]`. |

### `POST /people/delete`

Deletes people with their timeline entries and tasks. This cannot be undone.

- Permission: `records.delete` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `ids` | list of string, 100 at most | yes |  |

### `GET /people/export`

Returns people for an export, 500 at most for each request, oldest first. Supports a filter and a cursor. A page can have `partial: true` and fewer records: continue with its cursor.

- Permission: `records.export` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `filter` | [filter](#filters), as JSON text | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 500 | no | Default: `500`. |

### `GET /people/:id`

Returns one person.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

### `PATCH /people/:id`

Changes fields of a person. Only the given fields change. The timeline gets one entry.

- Permission: `records.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `firstName` | string, 120 characters at most | no |  |
| `lastName` | string, 120 characters at most | no |  |
| `email` | string, 254 characters at most or null | no |  |
| `phone` | string, 60 characters at most or null | no |  |
| `title` | string, 160 characters at most or null | no |  |
| `companyId` | string or null | no |  |
| `ownerId` | string or null | no |  |
| `custom` | object | no |  |
| `tagIds` | list of string, 50 at most | no |  |

### `DELETE /people/:id`

Deletes one person with the timeline entries and tasks. This cannot be undone.

- Permission: `records.delete` (admin, member)
- Success status: 200

## Companies

### `GET /companies`

Lists companies. Supports a filter, a sort and a cursor.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `filter` | [filter](#filters), as JSON text | no |  |
| `sort` | string, 80 characters at most | no |  |
| `dir` | `"asc"` or `"desc"` | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

### `POST /companies`

Creates a company. The client may set the ID (UUIDv7); a second request with the same ID returns the first result.

- Permission: `records.write` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `name` | string, 200 characters at most | yes |  |
| `domain` | string, 255 characters at most or null | no |  |
| `phone` | string, 60 characters at most or null | no |  |
| `address` | string, 500 characters at most or null | no |  |
| `ownerId` | string or null | no |  |
| `custom` | object | no | Default: `{}`. |
| `tagIds` | list of string, 50 at most | no | Default: `[]`. |

### `POST /companies/delete`

Deletes companies. Their people and deals stay, without a company. This cannot be undone.

- Permission: `records.delete` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `ids` | list of string, 100 at most | yes |  |

### `GET /companies/export`

Returns companies for an export, 500 at most for each request, oldest first. Supports a filter and a cursor. A page can have `partial: true` and fewer records: continue with its cursor.

- Permission: `records.export` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `filter` | [filter](#filters), as JSON text | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 500 | no | Default: `500`. |

### `GET /companies/:id`

Returns one company.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

### `PATCH /companies/:id`

Changes fields of a company. Only the given fields change. The timeline gets one entry.

- Permission: `records.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 200 characters at most | no |  |
| `domain` | string, 255 characters at most or null | no |  |
| `phone` | string, 60 characters at most or null | no |  |
| `address` | string, 500 characters at most or null | no |  |
| `ownerId` | string or null | no |  |
| `custom` | object | no |  |
| `tagIds` | list of string, 50 at most | no |  |

### `DELETE /companies/:id`

Deletes one company. Its people and deals stay, without a company. This cannot be undone.

- Permission: `records.delete` (admin, member)
- Success status: 200

## Deals

### `GET /deals`

Lists deals. Supports a filter, a sort and a cursor.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `filter` | [filter](#filters), as JSON text | no |  |
| `sort` | string, 80 characters at most | no |  |
| `dir` | `"asc"` or `"desc"` | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

### `POST /deals`

Creates an open deal. Without a pipeline it goes to the first pipeline; without a stage, to the first stage. The client may set the ID (UUIDv7).

- Permission: `records.write` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `name` | string, 200 characters at most | yes |  |
| `pipelineId` | string | no |  |
| `stageId` | string | no |  |
| `value` | integer, 0 to 10000000000000 | no | Default: `0`. |
| `ownerId` | string or null | no |  |
| `companyId` | string or null | no | Default: `null`. |
| `personIds` | list of string, 20 at most | no | Default: `[]`. |
| `expectedCloseDate` | string or null | no |  |
| `custom` | object | no | Default: `{}`. |
| `tagIds` | list of string, 50 at most | no | Default: `[]`. |

### `POST /deals/delete`

Deletes deals with their timeline entries and tasks. This cannot be undone.

- Permission: `records.delete` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `ids` | list of string, 100 at most | yes |  |

### `GET /deals/export`

Returns deals for an export, 500 at most for each request, oldest first. Supports a filter and a cursor. A page can have `partial: true` and fewer records: continue with its cursor.

- Permission: `records.export` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `filter` | [filter](#filters), as JSON text | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 500 | no | Default: `500`. |

### `GET /deals/:id`

Returns one deal with its people.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

### `PATCH /deals/:id`

Changes a deal. A new `stageId` moves it; `position` sets its place in the stage. `status` closes it as won or lost, or opens it again.

- Permission: `records.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 200 characters at most | no |  |
| `pipelineId` | string | no |  |
| `stageId` | string | no |  |
| `position` | number | no |  |
| `status` | `"open"` or `"won"` or `"lost"` | no |  |
| `outcomeReason` | string, 500 characters at most or null | no |  |
| `value` | integer, 0 to 10000000000000 | no |  |
| `ownerId` | string or null | no |  |
| `companyId` | string or null | no |  |
| `personIds` | list of string, 20 at most | no |  |
| `expectedCloseDate` | string or null | no |  |
| `custom` | object | no |  |
| `tagIds` | list of string, 50 at most | no |  |

### `DELETE /deals/:id`

Deletes one deal with its timeline entries and tasks. This cannot be undone.

- Permission: `records.delete` (admin, member)
- Success status: 200

## Pipelines

### `GET /pipelines`

Lists the pipelines with their stages.

- Permission: `config.read` (admin, member; also a `read` token)
- Success status: 200

### `POST /pipelines`

Creates a pipeline with its stages.

- Permission: `config.write` (admin)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 60 characters at most | yes |  |
| `stages` | list of object, 20 at most | yes |  |

### `GET /pipelines/:id/board`

Returns the open deals of one pipeline, in board order.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

### `PATCH /pipelines/:id`

Renames or archives a pipeline, or replaces its stage list. A stage without an ID is new. A stage that is left out is removed; its deals move to the stage in `moveDealsTo`.

- Permission: `config.write` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 60 characters at most | no |  |
| `archived` | boolean | no |  |
| `stages` | list of object, 20 at most | no |  |
| `moveDealsTo` | object | no | Default: `{}`. |

### `DELETE /pipelines/:id`

Deletes a pipeline that has no deals. Archive a pipeline that has deals.

- Permission: `config.write` (admin)
- Success status: 200

## Timeline

### `GET /timeline/:entity/:id`

Lists the timeline of a person, a company or a deal, newest first.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

### `GET /activity/recent`

Lists the newest timeline entries of the workspace.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `limit` | integer, 1 to 50 | no | Default: `20`. |

### `POST /activity`

Adds a note, a call or a meeting to the timeline of a record.

- Permission: `records.write` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `kind` | `"note"` or `"call"` or `"meeting"` | yes |  |
| `entity` | `"person"` or `"company"` or `"deal"` | yes |  |
| `recordId` | string | yes |  |
| `title` | string, 200 characters at most or null | no |  |
| `body` | string, 50000 characters at most | no | Default: `""`. |
| `occurredAt` | integer, 0 to 7258118400000 | no |  |
| `durationMin` | integer, 0 to 1440 | no |  |

### `GET /activity/:id`

Returns one note, call, meeting or email with its full text.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

### `PATCH /activity/:id`

Changes a note, a call or a meeting. An email cannot change.

- Permission: `records.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `title` | string, 200 characters at most or null | no |  |
| `body` | string, 50000 characters at most | no |  |
| `occurredAt` | integer, 0 to 7258118400000 | no |  |
| `durationMin` | integer, 0 to 1440 or null | no |  |

### `DELETE /activity/:id`

Deletes a note, a call, a meeting or an email from the timeline.

- Permission: `records.write` (admin, member)
- Success status: 200

## Tasks

### `GET /tasks`

Lists tasks. Open tasks come in the order of their due date; done tasks come newest first. `ownerId`, a record and `dueBefore` limit the list.

- Permission: `tasks.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `status` | `"open"` or `"done"` | no | Default: `"open"`. |
| `ownerId` | string | no |  |
| `entity` | `"person"` or `"company"` or `"deal"` | no |  |
| `recordId` | string | no |  |
| `dueBefore` | string | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

### `POST /tasks`

Creates a task. Without an owner, the task belongs to the caller.

- Permission: `tasks.write` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `title` | string, 300 characters at most | yes |  |
| `notes` | string, 5000 characters at most or null | no |  |
| `dueDate` | string or null | no |  |
| `ownerId` | string or null | no |  |
| `entity` | `"person"` or `"company"` or `"deal"` or null | no | Default: `null`. |
| `recordId` | string or null | no | Default: `null`. |

### `PATCH /tasks/:id`

Changes a task. `done: true` completes it; `done: false` opens it again.

- Permission: `tasks.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `title` | string, 300 characters at most | no |  |
| `notes` | string, 5000 characters at most or null | no |  |
| `dueDate` | string or null | no |  |
| `ownerId` | string or null | no |  |
| `done` | boolean | no |  |

### `DELETE /tasks/:id`

Deletes a task.

- Permission: `tasks.write` (admin, member)
- Success status: 200

## Search

### `GET /search`

Searches people, companies, deals and notes by words. Every word must match; a word may be a prefix.

- Permission: `search` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `q` | string, 100 characters at most | yes |  |
| `types` | string, 60 characters at most | no |  |
| `limit` | integer, 1 to 20 | no | Default: `6`. |

## Custom fields

### `GET /fields`

Lists the custom fields, archived fields included.

- Permission: `config.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `entity` | `"person"` or `"company"` or `"deal"` | no |  |

### `POST /fields`

Creates a custom field for people, companies or deals. The type cannot change later.

- Permission: `config.write` (admin)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `entity` | `"person"` or `"company"` or `"deal"` | yes |  |
| `label` | string, 60 characters at most | yes |  |
| `type` | `"text"` or `"number"` or `"date"` or `"select"` or `"multiselect"` or `"url"` | yes |  |
| `options` | list of object, 50 at most | no |  |

### `PATCH /fields/:id`

Renames, archives or moves a custom field, or replaces its options. An option that is left out is removed; records keep the removed value but do not show it.

- Permission: `config.write` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `label` | string, 60 characters at most | no |  |
| `options` | list of object, 50 at most | no |  |
| `archived` | boolean | no |  |
| `position` | number | no |  |

### `DELETE /fields/:id`

Deletes a custom field. The values stay in the records, hidden; they are not shown again if a new field gets the same label.

- Permission: `config.write` (admin)
- Success status: 200

## Tags

### `GET /tags`

Lists the tags.

- Permission: `config.read` (admin, member; also a `read` token)
- Success status: 200

### `POST /tags`

Creates a tag. Any member can create a tag.

- Permission: `records.write` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `name` | string, 40 characters at most | yes |  |
| `color` | `"gray"` or `"red"` or `"amber"` or `"green"` or `"blue"` or `"violet"` or `"pink"` | no | Default: `"gray"`. |

### `PATCH /tags/:id`

Renames a tag or changes its colour.

- Permission: `config.write` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 40 characters at most | no |  |
| `color` | `"gray"` or `"red"` or `"amber"` or `"green"` or `"blue"` or `"violet"` or `"pink"` | no |  |

### `DELETE /tags/:id`

Deletes a tag and removes it from its records. Works for a tag on 5000 records at most.

- Permission: `config.write` (admin)
- Success status: 200

## Saved views

### `GET /views`

Lists the saved views of the caller and the shared views.

- Permission: `views.read` (admin, member; also a `read` token)
- Success status: 200

### `POST /views`

Saves a view: a filter, a sort order and a column choice for one kind of record.

- Permission: `views.write` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `entity` | `"person"` or `"company"` or `"deal"` | yes |  |
| `name` | string, 60 characters at most | yes |  |
| `shared` | boolean | no | Default: `false`. |
| `config` | object | yes |  |

### `PATCH /views/:id`

Renames a view, shares it, or replaces its filter, sort order and columns.

- Permission: `views.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 60 characters at most | no |  |
| `shared` | boolean | no |  |
| `config` | object | no |  |

### `DELETE /views/:id`

Deletes a saved view.

- Permission: `views.write` (admin, member)
- Success status: 200

## Import

### `GET /imports`

Lists the 20 newest imports of the workspace.

- Permission: `records.import` (admin, member)
- Success status: 200

### `POST /imports`

Starts an import. The client then sends the rows in order with `imports.batch`. The client may set the ID (UUIDv7).

- Permission: `records.import` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `entity` | `"person"` or `"company"` or `"deal"` | yes |  |
| `fileName` | string, 200 characters at most | yes |  |
| `totalRows` | integer, 1 to 1000000 | yes |  |
| `options` | object | yes |  |

### `POST /imports/preview`

Shows what an import does with the first rows of a file: create, update, skip or error. It writes nothing.

- Permission: `records.import` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `entity` | `"person"` or `"company"` or `"deal"` | yes |  |
| `options` | object | yes |  |
| `rows` | list of object, 20 at most | yes |  |

### `GET /imports/:id`

Returns one import with its progress, its counts and its first 100 errors.

- Permission: `records.import` (admin, member)
- Success status: 200

### `POST /imports/:id/batch`

Imports the next rows of a file, 200 rows at most. `firstRow` must be the `nextRow` of the import. The result has status `paused` when the daily write limit is reached.

- Permission: `records.import` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `firstRow` | integer, 0 to 9007199254740991 | yes |  |
| `rows` | list of object, 200 at most | yes |  |

### `POST /imports/:id/cancel`

Stops an import. The records that it made stay.

- Permission: `records.import` (admin, member)
- Success status: 200

## Merge

### `POST /merge`

Merges two duplicate records. The record `keepId` stays and gets the timeline, tasks, tags and links of `removeId`. An empty field of the kept record gets the value of the removed record. `take` lists the fields where the removed record wins.

- Permission: `records.merge` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `entity` | `"person"` or `"company"` or `"deal"` | yes |  |
| `keepId` | string | yes |  |
| `removeId` | string | yes |  |
| `take` | list of string, 60 characters at most, 80 at most | no | Default: `[]`. |

## Audit log

### `GET /audit`

Lists every change in the workspace, newest first: record changes, timeline entries and configuration changes. The text of notes and emails is not in the result. Admin only.

- Permission: `audit.read` (admin; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

## API tokens

### `GET /tokens`

Lists the API tokens of the caller that are not revoked. With `all=true`, an admin gets the tokens of all users. The secrets are not in the result.

- Permission: `tokens.self` (admin, member)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `all` | `"true"` or `"false"` | no |  |

### `POST /tokens`

Creates an API token for the caller. The result has the token. The token cannot be read again. A token with the scope `read` cannot change data.

- Permission: `tokens.self` (admin, member)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 80 characters at most | yes |  |
| `scope` | `"full"` or `"read"` | no | Default: `"full"`. |

### `DELETE /tokens/:id`

Revokes an API token. The token stops at once. A member revokes own tokens; an admin revokes any token.

- Permission: `tokens.self` (admin, member)
- Success status: 200

## Dashboard

### `GET /dashboard`

Returns the numbers of the dashboard: the open value of each stage, the deals won and lost on each day, and the activity of each user. `tz` is the offset of the viewer from UTC in minutes.

- Permission: `dashboard.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `pipelineId` | string | no |  |
| `days` | integer, 7 to 366 | no | Default: `90`. |
| `tz` | integer, -840 to 840 | no | Default: `0`. |

## Email

### `GET /emails/unmatched`

Lists the logged emails that match no person, newest first.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

### `POST /emails/:id/link`

Puts an unmatched email on the timeline of a person.

- Permission: `records.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `personId` | string | yes |  |

## Inbox

### `PATCH /inbox/addresses`

Sets the addresses that the shared inbox receives and the address that replies come from. An empty list goes back to the INBOX_ADDRESS secret. Each address needs an Email Routing rule to this Worker.

- Permission: `config.write` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `addresses` | list of string, 254 characters at most, 10 at most | yes |  |
| `replyFrom` | string, 254 characters at most | no |  |

### `GET /conversations`

Lists the conversations of the shared inbox with one status, newest message first. `assigneeId` is a user ID or `none`.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

Query parameters:

| Field | Type | Required | Notes |
|---|---|---|---|
| `status` | `"open"` or `"closed"` | no | Default: `"open"`. |
| `assigneeId` | string or `"none"` | no |  |
| `cursor` | string, 600 characters at most | no |  |
| `limit` | integer, 1 to 100 | no | Default: `50`. |

### `GET /conversations/:id`

Returns one conversation with its newest 200 messages, oldest first. It does not mark it as read.

- Permission: `records.read` (admin, member; also a `read` token)
- Success status: 200

### `PATCH /conversations/:id`

Changes the status, the assigned member, the read flag or the person of a conversation. A new person also gets the emails of the conversation that have no person.

- Permission: `records.write` (admin, member)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `status` | `"open"` or `"closed"` | no |  |
| `assigneeId` | string or null | no |  |
| `unread` | boolean | no |  |
| `personId` | string | no |  |

### `POST /conversations/:id/replies`

Sends a reply to the contact of a conversation through the email provider, and adds it to the conversation. Only a signed-in member can send; an API token cannot. The same `id` a second time sends nothing.

- Permission: `email.send` (admin, member; not with an API token)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `messageId` | string | no |  |
| `text` | string, 20000 characters at most | yes |  |
| `cc` | list of string, 254 characters at most, 5 at most | no | Default: `[]`. |

## Webhooks

### `GET /webhooks`

Lists the outbound webhooks. The secrets are not in the result.

- Permission: `integrations.manage` (admin)
- Success status: 200

### `POST /webhooks`

Creates an outbound webhook. The result has the signing secret. The secret cannot be read again.

- Permission: `integrations.manage` (admin)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `url` | string, 500 characters at most | yes |  |
| `events` | list of `"*"` or `"person.created"` or `"person.updated"` or `"person.deleted"` or `"company.created"` or `"company.updated"` or `"company.deleted"` or `"deal.created"` or `"deal.updated"` or `"deal.stage_changed"` or `"deal.won"` or `"deal.lost"` or `"deal.deleted"` or `"task.created"` or `"task.completed"` or `"activity.created"` or `"lead.captured"` or `"record.merged"` or `"import.completed"`, 18 at most | no |  |

### `POST /webhooks/:id/test`

Sends a `ping` event to a webhook now and returns the result. A failure is not sent again.

- Permission: `integrations.manage` (admin)
- Success status: 200

### `PATCH /webhooks/:id`

Changes the address, the events or the state of a webhook. Switching it on clears its errors.

- Permission: `integrations.manage` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `url` | string, 500 characters at most | no |  |
| `events` | list of `"*"` or `"person.created"` or `"person.updated"` or `"person.deleted"` or `"company.created"` or `"company.updated"` or `"company.deleted"` or `"deal.created"` or `"deal.updated"` or `"deal.stage_changed"` or `"deal.won"` or `"deal.lost"` or `"deal.deleted"` or `"task.created"` or `"task.completed"` or `"activity.created"` or `"lead.captured"` or `"record.merged"` or `"import.completed"`, 18 at most | no |  |
| `active` | boolean | no |  |

### `DELETE /webhooks/:id`

Deletes a webhook and the deliveries that wait for a retry.

- Permission: `integrations.manage` (admin)
- Success status: 200

## Inbound webhooks

### `GET /inbound-hooks`

Lists the inbound webhook addresses. The secrets are not in the result.

- Permission: `integrations.manage` (admin)
- Success status: 200

### `POST /inbound-hooks`

Creates an inbound webhook address. The result has the signing secret. The secret cannot be read again.

- Permission: `integrations.manage` (admin)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `adapter` | `"calcom"` or `"generic"` | yes |  |
| `name` | string, 80 characters at most | yes |  |

### `PATCH /inbound-hooks/:id`

Renames an inbound webhook address, or switches it on or off.

- Permission: `integrations.manage` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 80 characters at most | no |  |
| `active` | boolean | no |  |

### `DELETE /inbound-hooks/:id`

Deletes an inbound webhook address. The address stops to accept events.

- Permission: `integrations.manage` (admin)
- Success status: 200

## Lead forms

### `GET /lead-forms`

Lists the lead forms. The form keys are not in the result.

- Permission: `integrations.manage` (admin)
- Success status: 200

### `POST /lead-forms`

Creates a lead form. The result has the form key. The key cannot be read again.

- Permission: `integrations.manage` (admin)
- Success status: 201

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no |  |
| `name` | string, 80 characters at most | yes |  |
| `ownerId` | string or null | no | Default: `null`. |
| `tagIds` | list of string, 20 at most | no | Default: `[]`. |
| `dailyCap` | integer, 1 to 10000 | no | Default: `200`. |

### `PATCH /lead-forms/:id`

Changes the name, the owner, the tags, the daily limit or the state of a lead form.

- Permission: `integrations.manage` (admin)
- Success status: 200

JSON body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string, 80 characters at most | no |  |
| `ownerId` | string or null | no |  |
| `tagIds` | list of string, 20 at most | no |  |
| `dailyCap` | integer, 1 to 10000 | no |  |
| `active` | boolean | no |  |

### `DELETE /lead-forms/:id`

Deletes a lead form. Its address stops to accept leads. The people that it created stay.

- Permission: `integrations.manage` (admin)
- Success status: 200

## MCP server

The address is `https://<your-crm-host>/ext/mcp`. The transport is Streamable HTTP, without sessions.
A client sends each message as one `POST` request with the same `Authorization` header.

Example for Claude Code:

```sh
claude mcp add --transport http crm https://<your-crm-host>/ext/mcp --header "Authorization: Bearer $CRM_TOKEN"
```

A tool returns JSON as text. When a tool fails, the result has `isError: true` and the same error body as the REST API.

### `search`

Finds people, companies, deals and notes by words. Each hit has the type, the ID and a title. Use `get_record` to read a hit.

- Changes data: no

| Argument | Type | Required | Notes |
|---|---|---|---|
| `query` | string | yes | Words to find. A word matches from its start. |
| `types` | list of `"person"` or `"company"` or `"deal"` or `"note"` | no | Limits the result to these types. Default: all types. |
| `limit` | integer, 1 to 20 | no | Hits for each type. Default: 6. |

### `get_record`

Gets one person, company or deal with all fields, and the newest entries of its timeline (notes, calls, meetings, emails, changes).

- Changes data: no

| Argument | Type | Required | Notes |
|---|---|---|---|
| `type` | `"person"` or `"company"` or `"deal"` | yes |  |
| `id` | string | yes | The ID of the record (a UUID) |
| `timeline` | integer, 0 to 50 | no | Timeline entries to get. Default: 10. |

### `list_pipelines`

Lists the pipelines with their stages, and the IDs that other tools need: users (for an owner), tags, custom fields and the currency of deal values.

- Changes data: no

### `list_tasks`

Lists tasks. Open tasks come in the order of their due date. Use `ownerId` for the tasks of one user, or `type` and `recordId` for the tasks of one record.

- Changes data: no

| Argument | Type | Required | Notes |
|---|---|---|---|
| `status` | `"open"` or `"done"` | no | Default: open |
| `ownerId` | string | no |  |
| `type` | `"person"` or `"company"` or `"deal"` | no |  |
| `recordId` | string | no |  |
| `limit` | integer, 1 to 100 | no |  |
| `cursor` | string | no | `nextCursor` of the page before |

### `create_person`

Creates a person. Search first: a second person with the same email address is refused. A person needs a first name, a last name or an email address.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `firstName` | string | no |  |
| `lastName` | string | no |  |
| `email` | string or null | no | The primary email address. It is unique. |
| `phone` | string or null | no |  |
| `title` | string or null | no | The job title |
| `companyId` | string or null | no | The ID of the company of the person |
| `ownerId` | string or null | no | The user ID of the owner. Default: the user of the token. |
| `custom` | object | no | Values of custom fields, by field ID. `list_pipelines` lists the custom fields. |
| `tagIds` | list of string | no | Tag IDs. `list_pipelines` lists the tags. |

### `update_person`

Changes fields of a person. Fields that are not given stay as they are.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | The ID of the record (a UUID) |
| `firstName` | string | no |  |
| `lastName` | string | no |  |
| `email` | string or null | no | The primary email address. It is unique. |
| `phone` | string or null | no |  |
| `title` | string or null | no | The job title |
| `companyId` | string or null | no | The ID of the company of the person |
| `ownerId` | string or null | no | The user ID of the owner. Default: the user of the token. |
| `custom` | object | no | Values of custom fields, by field ID. `list_pipelines` lists the custom fields. |
| `tagIds` | list of string | no | Tag IDs. `list_pipelines` lists the tags. |

### `create_company`

Creates a company. Search first, so that you do not make a duplicate.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes |  |
| `domain` | string or null | no | The web domain, for example example.com |
| `phone` | string or null | no |  |
| `address` | string or null | no |  |
| `ownerId` | string or null | no |  |
| `custom` | object | no | Values of custom fields, by field ID. `list_pipelines` lists the custom fields. |
| `tagIds` | list of string | no | Tag IDs. `list_pipelines` lists the tags. |

### `update_company`

Changes fields of a company. Fields that are not given stay as they are.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | The ID of the record (a UUID) |
| `name` | string | no |  |
| `domain` | string or null | no | The web domain, for example example.com |
| `phone` | string or null | no |  |
| `address` | string or null | no |  |
| `ownerId` | string or null | no |  |
| `custom` | object | no | Values of custom fields, by field ID. `list_pipelines` lists the custom fields. |
| `tagIds` | list of string | no | Tag IDs. `list_pipelines` lists the tags. |

### `create_deal`

Creates an open deal in a stage of a pipeline.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes |  |
| `pipelineId` | string | no | Default: the first pipeline |
| `stageId` | string | no | Default: the first stage of the pipeline |
| `value` | integer, 0 to 9007199254740991 | no | The value in the smallest unit of the currency, for example cents: 150000 is 1,500.00 |
| `ownerId` | string or null | no |  |
| `companyId` | string or null | no |  |
| `personIds` | list of string | no | The people of the deal |
| `expectedCloseDate` | string or null | no |  |
| `custom` | object | no | Values of custom fields, by field ID. `list_pipelines` lists the custom fields. |
| `tagIds` | list of string | no | Tag IDs. `list_pipelines` lists the tags. |

### `update_deal`

Changes fields of a deal. `stageId` moves the deal to another stage. `status` won or lost closes the deal; `status` open opens it again.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | The ID of the record (a UUID) |
| `name` | string | no |  |
| `pipelineId` | string | no | Default: the first pipeline |
| `stageId` | string | no | Default: the first stage of the pipeline |
| `value` | integer, 0 to 9007199254740991 | no | The value in the smallest unit of the currency, for example cents: 150000 is 1,500.00 |
| `ownerId` | string or null | no |  |
| `companyId` | string or null | no |  |
| `personIds` | list of string | no | The people of the deal |
| `expectedCloseDate` | string or null | no |  |
| `custom` | object | no | Values of custom fields, by field ID. `list_pipelines` lists the custom fields. |
| `tagIds` | list of string | no | Tag IDs. `list_pipelines` lists the tags. |
| `status` | `"open"` or `"won"` or `"lost"` | no |  |
| `outcomeReason` | string or null | no | Why the deal was won or lost |

### `add_note`

Adds an entry to the timeline of a person, a company or a deal.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `type` | `"person"` or `"company"` or `"deal"` | yes | The type of the record |
| `recordId` | string | yes | The ID of the record (a UUID) |
| `kind` | `"note"` or `"call"` or `"meeting"` | no | Default: note |
| `body` | string | yes | The text of the entry |
| `title` | string | no | A short title, for a call or a meeting |

### `create_task`

Creates a task, with or without a link to a record. Default owner: the user of the token.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `title` | string | yes |  |
| `notes` | string or null | no |  |
| `dueDate` | string or null | no |  |
| `ownerId` | string or null | no |  |
| `type` | `"person"` or `"company"` or `"deal"` | no | The type of the linked record. Needs `recordId`. |
| `recordId` | string | no |  |

### `update_task`

Changes a task. `done: true` completes it; `done: false` opens it again.

- Changes data: yes

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | The ID of the record (a UUID) |
| `title` | string | no |  |
| `notes` | string or null | no |  |
| `dueDate` | string or null | no |  |
| `ownerId` | string or null | no |  |
| `done` | boolean | no |  |
