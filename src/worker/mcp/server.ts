import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ENTITIES, PRODUCT_NAME } from "../../shared/config";
import type { Ctx } from "../context";
import { AppError } from "../errors";
import { createCompany, getCompany, updateCompany } from "../services/companies";
import { createDeal, getDeal, updateDeal } from "../services/deals";
import { createPerson, getPerson, updatePerson } from "../services/people";
import { bootstrap } from "../services/bootstrap";
import { search } from "../services/search";
import type { AnyService } from "../services/service";
import { createTask, listTasks, updateTask } from "../services/tasks";
import { createActivity, listTimeline } from "../services/timeline";

/**
 * The MCP server. See docs/decisions.md D-118 to D-120.
 *
 * A tool is a thin cover over a service. The service checks the permission and validates the input
 * again, so a tool cannot do more than the REST API with the same token.
 */
const id = z.string().describe("The ID of the record (a UUID)");
const optionalId = z.string().nullable().optional();
const date = z.string().describe("A calendar date, YYYY-MM-DD").nullable().optional();
const custom = z
  .record(z.string(), z.unknown())
  .optional()
  .describe("Values of custom fields, by field ID. `list_pipelines` lists the custom fields.");
const tagIds = z.array(z.string()).optional().describe("Tag IDs. `list_pipelines` lists the tags.");

const personFields = {
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().nullable().optional().describe("The primary email address. It is unique."),
  phone: z.string().nullable().optional(),
  title: z.string().nullable().optional().describe("The job title"),
  companyId: optionalId.describe("The ID of the company of the person"),
  ownerId: optionalId.describe("The user ID of the owner. Default: the user of the token."),
  custom,
  tagIds,
};
const companyFields = {
  domain: z.string().nullable().optional().describe("The web domain, for example example.com"),
  phone: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  ownerId: optionalId,
  custom,
  tagIds,
};
const dealFields = {
  pipelineId: z.string().optional().describe("Default: the first pipeline"),
  stageId: z.string().optional().describe("Default: the first stage of the pipeline"),
  value: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("The value in the smallest unit of the currency, for example cents: 150000 is 1,500.00"),
  ownerId: optionalId,
  companyId: optionalId,
  personIds: z.array(z.string()).optional().describe("The people of the deal"),
  expectedCloseDate: date,
  custom,
  tagIds,
};

interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  /** True if the tool changes no data. A token with the scope `read` can call it. */
  readOnly: boolean;
  run: (ctx: Ctx, input: Record<string, unknown>) => Promise<unknown>;
}

const call =
  (service: AnyService) =>
  (ctx: Ctx, input: Record<string, unknown>): Promise<unknown> =>
    service(ctx, input);

const GETTERS = { person: getPerson, company: getCompany, deal: getDeal } as const;

export const MCP_TOOLS: ToolDef[] = [
  {
    name: "search",
    title: "Search the CRM",
    description:
      "Finds people, companies, deals and notes by words. Each hit has the type, the ID and a title. Use `get_record` to read a hit.",
    input: z.object({
      query: z.string().describe("Words to find. A word matches from its start."),
      types: z
        .array(z.enum(["person", "company", "deal", "note"]))
        .optional()
        .describe("Limits the result to these types. Default: all types."),
      limit: z.number().int().min(1).max(20).optional().describe("Hits for each type. Default: 6."),
    }),
    readOnly: true,
    run: (ctx, input) =>
      search(ctx, {
        q: input.query,
        types: Array.isArray(input.types) ? input.types.join(",") : undefined,
        limit: input.limit,
      }),
  },
  {
    name: "get_record",
    title: "Read a record",
    description:
      "Gets one person, company or deal with all fields, and the newest entries of its timeline (notes, calls, meetings, emails, changes).",
    input: z.object({
      type: z.enum(ENTITIES),
      id,
      timeline: z.number().int().min(0).max(50).optional().describe("Timeline entries to get. Default: 10."),
    }),
    readOnly: true,
    run: async (ctx, input) => {
      const entity = input.type as keyof typeof GETTERS;
      const record: unknown = await GETTERS[entity](ctx, { id: input.id });
      const limit = typeof input.timeline === "number" ? input.timeline : 10;
      if (limit === 0) return { record, timeline: [] };
      const timeline = await listTimeline(ctx, { entity, id: input.id, limit });
      return { record, timeline: timeline.items, moreTimeline: timeline.nextCursor !== null };
    },
  },
  {
    name: "list_pipelines",
    title: "List the pipelines",
    description:
      "Lists the pipelines with their stages, and the IDs that other tools need: users (for an owner), tags, custom fields and the currency of deal values.",
    input: z.object({}),
    readOnly: true,
    run: async (ctx) => {
      const boot = await bootstrap(ctx, {});
      return {
        pipelines: boot.pipelines,
        users: boot.users.filter((user) => user.status === "active").map(({ id, name }) => ({ id, name })),
        tags: boot.tags,
        customFields: boot.fields,
        currency: boot.workspace.currency,
        me: boot.user.id,
      };
    },
  },
  {
    name: "list_tasks",
    title: "List tasks",
    description:
      "Lists tasks. Open tasks come in the order of their due date. Use `ownerId` for the tasks of one user, or `type` and `recordId` for the tasks of one record.",
    input: z.object({
      status: z.enum(["open", "done"]).optional().describe("Default: open"),
      ownerId: z.string().optional(),
      type: z.enum(ENTITIES).optional(),
      recordId: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().optional().describe("`nextCursor` of the page before"),
    }),
    readOnly: true,
    run: (ctx, { type, ...rest }) => listTasks(ctx, { ...rest, entity: type }),
  },
  {
    name: "create_person",
    title: "Create a person",
    description:
      "Creates a person. Search first: a second person with the same email address is refused. A person needs a first name, a last name or an email address.",
    input: z.object(personFields),
    readOnly: false,
    run: call(createPerson),
  },
  {
    name: "update_person",
    title: "Change a person",
    description: "Changes fields of a person. Fields that are not given stay as they are.",
    input: z.object({ id, ...personFields }),
    readOnly: false,
    run: call(updatePerson),
  },
  {
    name: "create_company",
    title: "Create a company",
    description: "Creates a company. Search first, so that you do not make a duplicate.",
    input: z.object({ name: z.string(), ...companyFields }),
    readOnly: false,
    run: call(createCompany),
  },
  {
    name: "update_company",
    title: "Change a company",
    description: "Changes fields of a company. Fields that are not given stay as they are.",
    input: z.object({ id, name: z.string().optional(), ...companyFields }),
    readOnly: false,
    run: call(updateCompany),
  },
  {
    name: "create_deal",
    title: "Create a deal",
    description: "Creates an open deal in a stage of a pipeline.",
    input: z.object({ name: z.string(), ...dealFields }),
    readOnly: false,
    run: call(createDeal),
  },
  {
    name: "update_deal",
    title: "Change a deal",
    description:
      "Changes fields of a deal. `stageId` moves the deal to another stage. `status` won or lost closes the deal; `status` open opens it again.",
    input: z.object({
      id,
      name: z.string().optional(),
      ...dealFields,
      status: z.enum(["open", "won", "lost"]).optional(),
      outcomeReason: z.string().nullable().optional().describe("Why the deal was won or lost"),
    }),
    readOnly: false,
    run: call(updateDeal),
  },
  {
    name: "add_note",
    title: "Add a note, a call or a meeting",
    description: "Adds an entry to the timeline of a person, a company or a deal.",
    input: z.object({
      type: z.enum(ENTITIES).describe("The type of the record"),
      recordId: id,
      kind: z.enum(["note", "call", "meeting"]).optional().describe("Default: note"),
      body: z.string().describe("The text of the entry"),
      title: z.string().optional().describe("A short title, for a call or a meeting"),
    }),
    readOnly: false,
    run: (ctx, { type, kind, ...rest }) =>
      createActivity(ctx, { ...rest, entity: type, kind: kind ?? "note" }),
  },
  {
    name: "create_task",
    title: "Create a task",
    description: "Creates a task, with or without a link to a record. Default owner: the user of the token.",
    input: z.object({
      title: z.string(),
      notes: z.string().nullable().optional(),
      dueDate: date,
      ownerId: optionalId,
      type: z.enum(ENTITIES).optional().describe("The type of the linked record. Needs `recordId`."),
      recordId: z.string().optional(),
    }),
    readOnly: false,
    run: (ctx, { type, recordId, ...rest }) =>
      createTask(ctx, { ...rest, entity: type ?? null, recordId: recordId ?? null }),
  },
  {
    name: "update_task",
    title: "Change or complete a task",
    description: "Changes a task. `done: true` completes it; `done: false` opens it again.",
    input: z.object({
      id,
      title: z.string().optional(),
      notes: z.string().nullable().optional(),
      dueDate: date,
      ownerId: optionalId,
      done: z.boolean().optional(),
    }),
    readOnly: false,
    run: call(updateTask),
  },
];

function buildServer(ctx: Ctx): McpServer {
  const server = new McpServer({ name: PRODUCT_NAME, version: "1.0.0" });
  for (const tool of MCP_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          readOnlyHint: tool.readOnly,
          destructiveHint: false,
          idempotentHint: tool.readOnly,
          openWorldHint: false,
        },
      },
      async (input) => {
        try {
          const output = await tool.run(ctx, input);
          return { content: [{ type: "text" as const, text: JSON.stringify(output) }] };
        } catch (error) {
          // The model gets the reason, so that it can correct the call. Other errors stay internal.
          if (!(error instanceof AppError)) {
            console.error("mcp tool error", tool.name, error);
          }
          const body =
            error instanceof AppError
              ? { error: { code: error.code, message: error.message, details: error.details } }
              : { error: { code: "internal", message: "Internal error" } };
          return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(body) }] };
        }
      },
    );
  }
  return server;
}

/**
 * Serves one MCP request (Streamable HTTP, stateless). Each request gets its own server instance with
 * the `ctx` of the token, so no state of one user can reach another user. No Durable Object is used.
 */
export function handleMcp(ctx: Ctx, request: Request): Promise<Response> {
  const handler = createMcpHandler(() => buildServer(ctx), {
    keepAliveMs: 0,
    maxRequestBodySize: 1024 * 1024,
  });
  return handler.fetch(request);
}
