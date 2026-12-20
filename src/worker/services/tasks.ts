import { z } from "zod";
import { ENTITIES } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { Page, Task } from "../../shared/types";
import { actorId } from "../auth/principal";
import type { Ctx } from "../context";
import { decodeCursor, encodeCursor } from "../db/cursor";
import { notFound } from "../errors";
import { and, ident, sql, type Sql } from "../platform/sql";
import { ENTITY_TABLE, existsQuery, invalidField, updateStatement } from "./records/common";
import { emit } from "./events";
import { defineService } from "./service";
import { isCalendarDate, zCursor, zId, zLimit, zOptDate, zOptText, zText } from "./zod";

const SELECT = sql`t.id, t.title, t.notes, t.dueDate, t.doneAt, t.ownerId, t.entity, t.recordId, t.createdBy, t.createdAt,
  t.updatedAt, CASE t.entity
    WHEN 'person' THEN (SELECT trim(p.firstName || ' ' || p.lastName) FROM people p WHERE p.id = t.recordId)
    WHEN 'company' THEN (SELECT c.name FROM companies c WHERE c.id = t.recordId)
    WHEN 'deal' THEN (SELECT d.name FROM deals d WHERE d.id = t.recordId) END AS recordName`;

function fromRow(row: Record<string, unknown>): Task {
  return {
    id: row.id as string,
    title: row.title as string,
    notes: (row.notes as string | null) ?? null,
    dueDate: (row.dueDate as string | null) ?? null,
    doneAt: (row.doneAt as number | null) ?? null,
    ownerId: (row.ownerId as string | null) ?? null,
    entity: (row.entity as Task["entity"]) ?? null,
    recordId: (row.recordId as string | null) ?? null,
    recordName: row.recordId ? (row.recordName as string | null) || "Unnamed" : null,
    createdBy: (row.createdBy as string | null) ?? null,
    createdAt: row.createdAt as number,
    updatedAt: row.updatedAt as number,
  };
}

const openCursor = z.object({ d: z.string(), id: z.string() });
const doneCursor = z.object({ t: z.number(), id: z.string() });

/** Open tasks without a due date sort after all dated tasks. */
const NO_DATE = "9999-12-31";

export const listTasks = defineService({
  name: "tasks.list",
  summary:
    "Lists tasks. Open tasks come in the order of their due date; done tasks come newest first. `ownerId`, a record and `dueBefore` limit the list.",
  permission: "tasks.read",
  input: z
    .object({
      status: z.enum(["open", "done"]).default("open"),
      ownerId: zId.optional(),
      entity: z.enum(ENTITIES).optional(),
      recordId: zId.optional(),
      /** Only tasks due before this date, for example today's date for the overdue tasks. A task without a due date is left out. */
      dueBefore: z.string().refine(isCalendarDate, "Must be a date in the form YYYY-MM-DD").optional(),
      cursor: zCursor,
      limit: zLimit,
    })
    // One without the other used to be ignored, so the list showed every task.
    .refine((v) => (v.entity === undefined) === (v.recordId === undefined), {
      message: "A record filter needs `entity` and `recordId`",
      path: ["recordId"],
    }),
  run: async (ctx, input): Promise<Page<Task>> => {
    const conditions: Sql[] = [];
    if (input.ownerId) conditions.push(sql`t.ownerId = ${input.ownerId}`);
    if (input.entity && input.recordId) {
      conditions.push(sql`t.recordId = ${input.recordId} AND t.entity = ${input.entity}`);
    }
    if (input.dueBefore) conditions.push(sql`t.dueDate < ${input.dueBefore}`);
    let rows: Record<string, unknown>[];
    let next: (row: Record<string, unknown>) => unknown;
    if (input.status === "open") {
      const cursor = decodeCursor(input.cursor, openCursor);
      const due = sql`COALESCE(t.dueDate, ${NO_DATE})`;
      if (cursor) conditions.push(sql`(${due}, t.id) > (${cursor.d}, ${cursor.id})`);
      rows = await ctx.db.all(
        sql`SELECT ${SELECT} FROM tasks t WHERE t.doneAt IS NULL AND ${and(conditions)}
            ORDER BY ${due}, t.id LIMIT ${input.limit + 1}`,
      );
      next = (row) => ({ d: (row.dueDate as string | null) ?? NO_DATE, id: row.id });
    } else {
      const cursor = decodeCursor(input.cursor, doneCursor);
      if (cursor) conditions.push(sql`(t.doneAt, t.id) < (${cursor.t}, ${cursor.id})`);
      rows = await ctx.db.all(
        sql`SELECT ${SELECT} FROM tasks t WHERE t.doneAt IS NOT NULL AND ${and(conditions)}
            ORDER BY t.doneAt DESC, t.id DESC LIMIT ${input.limit + 1}`,
      );
      next = (row) => ({ t: row.doneAt, id: row.id });
    }
    const page = rows.slice(0, input.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(fromRow),
      nextCursor: rows.length > input.limit && last ? encodeCursor(next(last)) : null,
    };
  },
});

async function findTask(ctx: Ctx, id: string): Promise<Task | null> {
  const row = await ctx.db.first(sql`SELECT ${SELECT} FROM tasks t WHERE t.id = ${id}`);
  return row ? fromRow(row) : null;
}

export const createTask = defineService({
  name: "tasks.create",
  summary: "Creates a task. Without an owner, the task belongs to the caller.",
  permission: "tasks.write",
  input: z
    .object({
      id: zId.optional(),
      title: zText(300),
      notes: zOptText(5000).default(null),
      dueDate: zOptDate.default(null),
      ownerId: zId.nullable().optional(),
      entity: z.enum(ENTITIES).nullable().default(null),
      recordId: zId.nullable().default(null),
    })
    .refine((v) => (v.entity === null) === (v.recordId === null), {
      message: "A record link needs `entity` and `recordId`",
      path: ["recordId"],
    }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const ownerId = input.ownerId === undefined ? actorId(ctx.principal) : input.ownerId;
    const [existing, owner, record] = await ctx.db.batch([
      sql`SELECT ${SELECT} FROM tasks t WHERE t.id = ${id}`,
      existsQuery("users", ownerId),
      input.entity
        ? sql`SELECT 1 AS ok FROM ${ident(ENTITY_TABLE[input.entity])} WHERE id = ${input.recordId}`
        : sql`SELECT 1 AS ok`,
    ]);
    if (existing?.rows[0]) return fromRow(existing.rows[0]);
    if (ownerId && !owner?.rows[0]) throw invalidField("ownerId", "This user does not exist");
    if (!record?.rows[0]) throw invalidField("recordId", "This record does not exist");
    const results = await ctx.db.batch([
      sql`INSERT INTO tasks (id, title, notes, dueDate, doneAt, ownerId, entity, recordId, createdBy, createdAt, updatedAt)
          VALUES (${id}, ${input.title}, ${input.notes}, ${input.dueDate}, NULL, ${ownerId}, ${input.entity},
            ${input.recordId}, ${actorId(ctx.principal)}, ${now}, ${now})`,
      sql`SELECT ${SELECT} FROM tasks t WHERE t.id = ${id}`,
    ]);
    const row = results[1]?.rows[0];
    if (!row) throw notFound("The task");
    const task = fromRow(row);
    emit(ctx, "task.created", { task });
    return task;
  },
});

export const updateTask = defineService({
  name: "tasks.update",
  summary: "Changes a task. `done: true` completes it; `done: false` opens it again.",
  permission: "tasks.write",
  input: z.object({
    id: zId,
    title: zText(300).optional(),
    notes: zOptText(5000).optional(),
    dueDate: zOptDate.optional(),
    ownerId: zId.nullable().optional(),
    done: z.boolean().optional(),
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const current = await findTask(ctx, input.id);
    if (!current) throw notFound("The task");
    const set: Record<string, unknown> = {};
    if (input.title !== undefined && input.title !== current.title) set.title = input.title;
    if (input.notes !== undefined && input.notes !== current.notes) set.notes = input.notes;
    if (input.dueDate !== undefined && input.dueDate !== current.dueDate) set.dueDate = input.dueDate;
    if (input.ownerId !== undefined && input.ownerId !== current.ownerId) {
      if (input.ownerId) {
        const owner = await ctx.db.first(existsQuery("users", input.ownerId));
        if (!owner) throw invalidField("ownerId", "This user does not exist");
      }
      set.ownerId = input.ownerId;
    }
    if (input.done !== undefined && input.done !== (current.doneAt !== null))
      set.doneAt = input.done ? now : null;
    if (Object.keys(set).length === 0) return current;
    set.updatedAt = now;
    const results = await ctx.db.batch([
      updateStatement("tasks", current.id, set),
      sql`SELECT ${SELECT} FROM tasks t WHERE t.id = ${current.id}`,
    ]);
    const row = results[1]?.rows[0];
    if (!row) throw notFound("The task");
    const task = fromRow(row);
    if (typeof set.doneAt === "number") emit(ctx, "task.completed", { task });
    return task;
  },
});

export const deleteTask = defineService({
  name: "tasks.delete",
  summary: "Deletes a task.",
  permission: "tasks.write",
  input: z.object({ id: zId }),
  run: async (ctx, { id }) => {
    const result = await ctx.db.run(sql`DELETE FROM tasks WHERE id = ${id}`);
    if (result.changes === 0) throw notFound("The task");
    return { deleted: 1 };
  },
});
