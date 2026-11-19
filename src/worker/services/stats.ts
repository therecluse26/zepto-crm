import { z } from "zod";
import type { Dashboard } from "../../shared/types";
import { utcDay, type Ctx } from "../context";
import { sql } from "../platform/sql";
import { loadPipelines } from "./pipelines";
import { invalidField } from "./records/common";
import { defineService } from "./service";
import { zId } from "./zod";

const DAY = 86_400_000;

/** The kinds of timeline entry that the dashboard counts for each user. */
export const COUNTED_KINDS = ["note", "call", "meeting", "email"] as const;

/**
 * Adds the new timeline entries to `stats_daily`: one row for each UTC day, user and kind.
 *
 * The work is one `INSERT … SELECT … GROUP BY` over the rows after a mark. The mark is the `pk` of the
 * last counted row. The mark and the counts change in one batch, so no row is counted two times.
 * A run with no new rows reads two rows and writes nothing. The cron job and the dashboard call it.
 */
export async function rollupStats(ctx: Ctx): Promise<{ counted: number }> {
  const [markRow, lastRow] = await ctx.db.batch([
    sql`SELECT value FROM settings WHERE key = 'statsMark'`,
    sql`SELECT MAX(pk) AS pk FROM activity`,
  ]);
  const mark = Number(markRow?.rows[0]?.value ?? 0);
  const last = (lastRow?.rows[0]?.pk as number | null) ?? 0;
  if (last <= mark) return { counted: 0 };
  await ctx.db.batch([
    sql`INSERT INTO stats_daily (day, userId, metric, value)
        SELECT strftime('%Y-%m-%d', occurredAt / 1000, 'unixepoch'), COALESCE(actorId, '-'), kind, COUNT(*)
        FROM activity
        WHERE pk > ${mark} AND pk <= ${last} AND kind IN ('note', 'call', 'meeting', 'email')
        GROUP BY 1, 2, 3
        ON CONFLICT (day, userId, metric) DO UPDATE SET value = value + excluded.value`,
    sql`INSERT INTO settings (key, value) VALUES ('statsMark', ${String(last)})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ]);
  return { counted: last - mark };
}

export const getDashboard = defineService({
  name: "dashboard.get",
  summary:
    "Returns the numbers of the dashboard: the open value of each stage, the deals won and lost on each day, and the activity of each user. `tz` is the offset of the viewer from UTC in minutes.",
  permission: "dashboard.read",
  input: z.object({
    pipelineId: zId.optional(),
    days: z.coerce.number().int().min(7).max(366).default(90),
    tz: z.coerce.number().int().min(-840).max(840).default(0),
  }),
  run: async (ctx, input): Promise<Dashboard> => {
    await rollupStats(ctx);
    const now = ctx.clock.now();
    const shift = input.tz * 60_000;
    // The period ends today and starts at the start of a day of the viewer.
    const today = Math.floor((now + shift) / DAY);
    const from = (today - input.days + 1) * DAY - shift;

    const pipelines = await loadPipelines(ctx.db);
    const pipeline = input.pipelineId
      ? pipelines.find((p) => p.id === input.pipelineId)
      : pipelines.find((p) => p.archivedAt === null);
    if (!pipeline) throw invalidField("pipelineId", "This pipeline does not exist");

    const [open, closed, activity] = await ctx.db.batch([
      sql`SELECT stageId, COUNT(*) AS count, COALESCE(SUM(value), 0) AS value FROM deals
          WHERE pipelineId = ${pipeline.id} AND status = 'open' GROUP BY stageId`,
      sql`SELECT CAST((closedAt + ${shift}) / ${DAY} AS INTEGER) AS day, status, ownerId,
            COUNT(*) AS count, COALESCE(SUM(value), 0) AS value
          FROM deals INDEXED BY deals_closed
          WHERE pipelineId = ${pipeline.id} AND closedAt >= ${from} AND closedAt IS NOT NULL
            AND status IN ('won', 'lost')
          GROUP BY 1, 2, 3`,
      sql`SELECT userId, metric, SUM(value) AS value FROM stats_daily
          WHERE day >= ${utcDay(from)} GROUP BY userId, metric`,
    ]);

    const stages = pipeline.stages.map((stage) => {
      const row = open?.rows.find((r) => r.stageId === stage.id);
      return {
        stageId: stage.id,
        name: stage.name,
        count: (row?.count as number | undefined) ?? 0,
        value: (row?.value as number | undefined) ?? 0,
      };
    });

    const days = new Map<number, Dashboard["closed"][number]>();
    const users = new Map<string, Dashboard["users"][number]>();
    const user = (id: string) => {
      let entry = users.get(id);
      if (!entry) {
        entry = { userId: id, note: 0, call: 0, meeting: 0, email: 0, won: 0, wonValue: 0 };
        users.set(id, entry);
      }
      return entry;
    };
    for (const row of closed?.rows ?? []) {
      const dayNumber = row.day as number;
      let day = days.get(dayNumber);
      if (!day) {
        day = { day: utcDay(dayNumber * DAY), won: 0, wonValue: 0, lost: 0, lostValue: 0 };
        days.set(dayNumber, day);
      }
      const count = row.count as number;
      const value = row.value as number;
      if (row.status === "won") {
        day.won += count;
        day.wonValue += value;
        if (typeof row.ownerId === "string") {
          user(row.ownerId).won += count;
          user(row.ownerId).wonValue += value;
        }
      } else {
        day.lost += count;
        day.lostValue += value;
      }
    }
    for (const row of activity?.rows ?? []) {
      const metric = row.metric as (typeof COUNTED_KINDS)[number];
      if (row.userId === "-" || !COUNTED_KINDS.includes(metric)) continue;
      user(row.userId as string)[metric] += row.value as number;
    }

    return {
      pipelineId: pipeline.id,
      days: input.days,
      from: utcDay(from + shift),
      to: utcDay(today * DAY),
      stages,
      closed: [...days.entries()].sort((a, b) => a[0] - b[0]).map(([, day]) => day),
      users: [...users.values()],
    };
  },
});
