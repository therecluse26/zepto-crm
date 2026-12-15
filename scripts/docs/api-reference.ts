/**
 * Writes docs/api-reference.md from the route table. Run: `pnpm docs:api`.
 * The route table is the one that the Worker mounts, so the reference cannot name a route that does
 * not exist. `pnpm check` runs this script with `--check` and fails when the file is not current.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { API_TOKEN_PREFIX, PRODUCT_NAME } from "../../src/shared/config";
import { FILTER_OPS } from "../../src/shared/types";
import { can } from "../../src/worker/auth/policy";
import type { Principal } from "../../src/worker/auth/principal";
import { apiRoutes, type RouteDef } from "../../src/worker/http/routes";
import { MCP_TOOLS } from "../../src/worker/mcp/server";

interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  items?: JsonSchema;
  description?: string;
  default?: unknown;
  format?: string;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  additionalProperties?: boolean | JsonSchema;
}

const schemaOf = (schema: z.ZodType): JsonSchema =>
  z.toJSONSchema(schema, { io: "input", unrepresentable: "any", reused: "inline" }) as JsonSchema;

/** A short, readable type for one field. */
function typeOf(schema: JsonSchema): string {
  if (schema.const !== undefined) return `\`${JSON.stringify(schema.const)}\``;
  if (schema.enum) return schema.enum.map((value) => `\`${JSON.stringify(value)}\``).join(" or ");
  const union = schema.anyOf ?? schema.oneOf;
  if (union) return [...new Set(union.map(typeOf))].join(" or ");
  if (schema.allOf) return [...new Set(schema.allOf.map(typeOf))].join(" and ");
  if (Array.isArray(schema.type)) return schema.type.join(" or ");
  if (schema.type === "array") {
    const max = schema.maxItems === undefined ? "" : `, ${schema.maxItems} at most`;
    return `list of ${schema.items ? typeOf(schema.items) : "any"}${max}`;
  }
  if (schema.type === "string") {
    if (schema.format === "uuid") return "ID";
    return schema.maxLength === undefined ? "string" : `string, ${schema.maxLength} characters at most`;
  }
  if (schema.type === "integer" || schema.type === "number") {
    const range =
      schema.minimum !== undefined && schema.maximum !== undefined
        ? `, ${schema.minimum} to ${schema.maximum}`
        : "";
    return `${schema.type}${range}`;
  }
  if (schema.type === "object") return "object";
  return schema.type ?? "any";
}

function fieldRows(schema: JsonSchema, skip: ReadonlySet<string>): string[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {})
    .filter(([name]) => !skip.has(name))
    .map(([name, field]) => {
      const need = required.has(name) && field.default === undefined ? "yes" : "no";
      const preset = field.default === undefined ? "" : ` Default: \`${JSON.stringify(field.default)}\`.`;
      const note = `${field.description ?? ""}${preset}`.trim().replaceAll("|", "\\|");
      const type =
        name === "filter" ? "[filter](#filters), as JSON text" : typeOf(field).replaceAll("|", "\\|");
      return `| \`${name}\` | ${type} | ${need} | ${note} |`;
    });
}

const person = (
  role: "admin" | "member",
  scope: "full" | "read",
  via: "access" | "token" = "token",
): Principal => ({
  kind: "user",
  via,
  scope,
  user: {
    id: "u",
    email: "u@example.com",
    name: "U",
    role,
    status: "active",
    createdAt: 0,
    lastSeenDay: null,
  },
});

function callers(route: RouteDef): string {
  const permission = route.service.permission;
  // The browser first: some permissions (`email.send`) are for a member in the browser only.
  const member = can(person("member", "full", "access"), permission);
  const read = can(person("admin", "read"), permission);
  const token = can(person("admin", "full"), permission);
  const who = member ? "admin, member" : "admin";
  if (!token) return `${who}; not with an API token`;
  return read ? `${who}; also a \`read\` token` : who;
}

const slug = (text: string) => text.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");

function routeSection(route: RouteDef): string {
  const params = new Set([...route.path.matchAll(/:([a-zA-Z]+)/g)].map((match) => match[1] ?? ""));
  const where = route.method === "GET" || route.method === "DELETE" ? "Query parameters" : "JSON body";
  const rows = fieldRows(schemaOf(route.service.input), params);
  const lines = [
    `### \`${route.method} ${route.path}\``,
    "",
    route.service.summary,
    "",
    `- Permission: \`${route.service.permission}\` (${callers(route)})`,
    `- Success status: ${route.created ? "201" : "200"}`,
  ];
  if (rows.length > 0) {
    lines.push("", `${where}:`, "", "| Field | Type | Required | Notes |", "|---|---|---|---|", ...rows);
  }
  return lines.join("\n");
}

function toolSection(tool: (typeof MCP_TOOLS)[number]): string {
  const rows = fieldRows(schemaOf(tool.input), new Set());
  const lines = [
    `### \`${tool.name}\``,
    "",
    tool.description,
    "",
    `- Changes data: ${tool.readOnly ? "no" : "yes"}`,
  ];
  if (rows.length > 0) {
    lines.push("", "| Argument | Type | Required | Notes |", "|---|---|---|---|", ...rows);
  }
  return lines.join("\n");
}

export function apiReference(): string {
  const groups = [...new Set(apiRoutes.map((route) => route.group))];
  const example = `${API_TOKEN_PREFIX}_0193a5e2c0de7000800000000000abcd_…`;
  const parts = [
    `# API reference`,
    "",
    "<!-- This file is generated. Do not edit it. Change the services, then run `pnpm docs:api`. -->",
    "",
    `The REST API and the MCP server of ${PRODUCT_NAME} use the same services as the app.`,
    "They have the same permission checks and the same input rules.",
    "",
    "## Sign-in",
    "",
    "Make an API token in the app: **Settings → API tokens**. The app shows the token one time.",
    "Send the token in a header with each request:",
    "",
    "```",
    `Authorization: Bearer ${example}`,
    "```",
    "",
    "- A token acts as the user who made it. It has the role of that user.",
    "- A token with the scope `read` cannot change data.",
    "- A token cannot make, list or revoke tokens.",
    "- A revoked token stops at once. The tokens of a disabled user stop too.",
    "- A wrong token gives status 401.",
    "",
    "## REST API",
    "",
    "The base address is `https://<your-crm-host>/ext/api/v1`.",
    "",
    "```sh",
    `curl -H "Authorization: Bearer $CRM_TOKEN" "https://<your-crm-host>/ext/api/v1/people?limit=10"`,
    "```",
    "",
    "- Send and get JSON. A `POST`, `PATCH` or `PUT` request needs `Content-Type: application/json`.",
    "- An ID is a UUIDv7 as lowercase text. A client can set the `id` of a new record.",
    "  A second create request with the same `id` returns the first result.",
    "- A time is a number: milliseconds since 1970-01-01 in UTC. A date is text: `YYYY-MM-DD`.",
    "- A deal value is a whole number in the smallest unit of the workspace currency (for example cents).",
    "- A list gives `items` and `nextCursor`. Send `nextCursor` as `cursor` to get the next page.",
    "  `nextCursor` is `null` on the last page. `limit` is 50 by default and 100 at most.",
    "",
    "### Errors",
    "",
    'An error has this body: `{ "error": { "code": "…", "message": "…", "details": … } }`.',
    "",
    "| Status | Code | Meaning |",
    "|---|---|---|",
    "| 400 | `bad_request` | The request cannot be read. |",
    "| 401 | `unauthenticated` | The token is missing or not valid. |",
    "| 403 | `forbidden` | The user or the token scope does not have the permission. |",
    "| 404 | `not_found` | The record or the route does not exist. |",
    "| 409 | `conflict` | The change conflicts with data that exists, for example a second person with the same email. |",
    "| 422 | `validation_failed` | The input is not valid. `details` lists each field. |",
    "| 422 | `too_many_rows` | The sort needs a narrower filter. The message tells what to add. |",
    "| 429 | `write_budget_reached` | The database reached a daily limit of the Cloudflare plan. The limit resets at 00:00 UTC. |",
    "| 422, 429, 502, 503 | `email_not_sent` | The email provider did not send a reply. `details.kind` is `rejected`, `quota`, `temporary`, `config` or `unknown`; with `unknown` the email was possibly sent. |",
    "| 500 | `internal` | The Worker failed. The body has no details. |",
    "| 503 | `access_not_configured` | Cloudflare Access is not set up. The Worker serves no data. |",
    "",
    "### Filters",
    "",
    "A list route accepts a `filter`. In a query string, the filter is JSON text that is URL-encoded.",
    "",
    '- A condition: `{ "field": "ownerId", "op": "eq", "value": "<user ID>" }`',
    '- A group: `{ "and": [ … ] }`, `{ "or": [ … ] }` or `{ "not": … }`',
    `- Operators: ${FILTER_OPS.map((op) => `\`${op}\``).join(", ")}`,
    "- A field is a built-in field of the record, `custom.<field ID>` or `tag`.",
    "  A tag condition uses `has` or `hasNot` with a tag ID.",
    "",
    "### Routes",
    "",
    ...groups.map((group) => `- [${group}](#${slug(group)})`),
    "",
    ...groups.flatMap((group) => [
      `## ${group}`,
      "",
      ...apiRoutes.filter((route) => route.group === group).flatMap((route) => [routeSection(route), ""]),
    ]),
    "## MCP server",
    "",
    "The address is `https://<your-crm-host>/ext/mcp`. The transport is Streamable HTTP, without sessions.",
    "A client sends each message as one `POST` request with the same `Authorization` header.",
    "",
    "Example for Claude Code:",
    "",
    "```sh",
    `claude mcp add --transport http ${PRODUCT_NAME} https://<your-crm-host>/ext/mcp --header "Authorization: Bearer $CRM_TOKEN"`,
    "```",
    "",
    "A tool returns JSON as text. When a tool fails, the result has `isError: true` and the same error body as the REST API.",
    "",
    ...MCP_TOOLS.flatMap((tool) => [toolSection(tool), ""]),
  ];
  return parts.join("\n").replace(/\n+$/, "\n");
}

if (process.argv[1]?.endsWith("api-reference.ts")) {
  // pnpm runs a script in the root directory of the package.
  const file = "docs/api-reference.md";
  const text = apiReference();
  if (process.argv.includes("--check")) {
    if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
      console.error("docs/api-reference.md is not current. Run `pnpm docs:api`.");
      process.exit(1);
    }
  } else {
    writeFileSync(file, text);
    console.log(`docs/api-reference.md: ${apiRoutes.length} routes, ${MCP_TOOLS.length} MCP tools`);
  }
}
