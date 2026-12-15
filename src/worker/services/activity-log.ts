import { uuidv7 } from "../../shared/id";
import { actorId } from "../auth/principal";
import type { Ctx } from "../context";
import { sql, type Sql } from "../platform/sql";

export interface ActivityEntry {
  /** Made by the server if it is missing. */
  id?: string;
  kind: string;
  occurredAt?: number;
  personId?: string | null;
  companyId?: string | null;
  dealId?: string | null;
  title?: string | null;
  body?: string | null;
  data?: unknown;
  externalId?: string | null;
  /** The inbox conversation of an email. */
  conversationId?: string | null;
  /** Overrides the actor. Inbound integrations pass the matched user or null. */
  actorId?: string | null;
}

/**
 * The INSERT for one timeline or audit row. A service adds it to the same batch as the change itself,
 * so the change and its log entry are written together or not at all.
 */
export function activityInsert(ctx: Ctx, e: ActivityEntry): Sql {
  const now = ctx.clock.now();
  return sql`INSERT INTO activity (id, kind, occurredAt, createdAt, actorId, personId, companyId, dealId, title, body, data, externalId, conversationId)
    VALUES (${e.id ?? uuidv7(now)}, ${e.kind}, ${e.occurredAt ?? now}, ${now},
      ${e.actorId !== undefined ? e.actorId : actorId(ctx.principal)},
      ${e.personId ?? null}, ${e.companyId ?? null}, ${e.dealId ?? null},
      ${e.title ?? null}, ${e.body ?? null}, ${e.data === undefined ? null : JSON.stringify(e.data)}, ${e.externalId ?? null},
      ${e.conversationId ?? null})`;
}

/** An audit row for a workspace change, for example `audit.user_role_changed`. It has no record link. */
export function auditInsert(ctx: Ctx, kind: string, title: string, data?: unknown): Sql {
  return activityInsert(ctx, { kind: `audit.${kind}`, title, data });
}
