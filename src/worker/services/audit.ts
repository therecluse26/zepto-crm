import { z } from "zod";
import type { Page, TimelineItem } from "../../shared/types";
import { decodeCursor, encodeCursor } from "../db/cursor";
import { sql } from "../platform/sql";
import { defineService } from "./service";
import { timelineFromRow } from "./timeline";
import { zCursor, zLimit } from "./zod";

/** `data` above this size is left out of the list, for example the snapshot of 200 deleted records. */
const DATA_MAX = 4000;

const cursorSchema = z.object({ pk: z.number() });

/**
 * The audit log: every row of `activity`, newest first. The table holds the record changes, the
 * timeline entries and the configuration changes (kinds that start with `audit.`).
 *
 * The integer key follows the order of creation, so one page reads only its own rows.
 * The text of notes and emails is not in the result. See docs/decisions.md D-126.
 */
export const listAudit = defineService({
  name: "audit.list",
  summary:
    "Lists every change in the workspace, newest first: record changes, timeline entries and configuration changes. The text of notes and emails is not in the result. Admin only.",
  permission: "audit.read",
  input: z.object({ cursor: zCursor, limit: zLimit }),
  run: async (ctx, input): Promise<Page<TimelineItem>> => {
    const cursor = decodeCursor(input.cursor, cursorSchema);
    const after = cursor ? sql`WHERE a.pk < ${cursor.pk}` : sql``;
    const rows = await ctx.db.all(sql`
      SELECT a.pk, a.id, a.kind, a.occurredAt, a.createdAt, a.actorId, a.personId, a.companyId, a.dealId, a.title,
        NULL AS body, 0 AS bodyTruncated,
        CASE
          WHEN a.kind = 'email' THEN json_object('direction', json_extract(a.data, '$.direction'),
                                                 'from', json_extract(a.data, '$.from'))
          WHEN length(a.data) > ${DATA_MAX} THEN NULL
          ELSE a.data
        END AS data,
        (SELECT p.firstName || ' ' || p.lastName FROM people p WHERE p.id = a.personId) AS personName,
        (SELECT c.name FROM companies c WHERE c.id = a.companyId) AS companyName,
        (SELECT d.name FROM deals d WHERE d.id = a.dealId) AS dealName
      FROM activity a ${after}
      ORDER BY a.pk DESC LIMIT ${input.limit + 1}`);
    const page = rows.slice(0, input.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(timelineFromRow),
      nextCursor: rows.length > input.limit && last ? encodeCursor({ pk: last.pk }) : null,
    };
  },
});
