import type { Ctx } from "../context";
import type { Job } from "../platform/ports";

export type JobHandler = (ctx: Ctx, payload: unknown) => Promise<void>;

const handlers = new Map<string, JobHandler>();

/** A module registers the jobs that it can run. */
export function registerJob(type: string, handler: JobHandler): void {
  handlers.set(type, handler);
}

export async function runJob(ctx: Ctx, job: Job): Promise<void> {
  const handler = handlers.get(job.type);
  if (!handler) throw new Error(`No handler for job type ${job.type}`);
  await handler(ctx, job.payload);
}
