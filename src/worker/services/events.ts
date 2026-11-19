import type { WEBHOOK_EVENTS } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { Ctx } from "../context";

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** The JSON body of one outbound webhook delivery. */
export interface EventEnvelope {
  /** The same ID in every delivery attempt of one event. A receiver uses it to drop a repeat. */
  id: string;
  event: WebhookEvent | "ping";
  /** ISO 8601 time in UTC. */
  occurredAt: string;
  data: Record<string, unknown>;
}

export const EMIT_JOB = "webhook.emit";

/**
 * Tells the outbound webhooks that something happened. The work runs after the response, so it adds no
 * time to the request. A service calls this only after its change is in the database.
 */
export function emit(ctx: Ctx, event: WebhookEvent, data: Record<string, unknown>): void {
  const now = ctx.clock.now();
  const envelope: EventEnvelope = { id: uuidv7(now), event, occurredAt: new Date(now).toISOString(), data };
  ctx.jobs.enqueue({ type: EMIT_JOB, payload: envelope });
}
