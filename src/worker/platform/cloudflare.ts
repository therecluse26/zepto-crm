import type { Clock, Database, Files, HttpClient, InboundMail, JobQueue, Meter, StoredFile } from "./ports";
import type { Sql } from "./sql";

/**
 * Cloudflare implementations of the ports. This file and `src/worker/index.ts` are the only files that
 * use Cloudflare bindings.
 */

interface D1Meta {
  rows_read?: number;
  rows_written?: number;
  changes?: number;
}

export function d1Database(d1: D1Database): Database {
  const meter: Meter = { rowsRead: 0, rowsWritten: 0, queries: 0 };

  const count = (meta: D1Meta | undefined) => {
    meter.queries++;
    meter.rowsRead += meta?.rows_read ?? 0;
    meter.rowsWritten += meta?.rows_written ?? 0;
  };
  const prepare = (q: Sql) => d1.prepare(q.text).bind(...q.params);

  return {
    meter,
    async all<T>(q: Sql): Promise<T[]> {
      const res = await prepare(q).all<T>();
      count(res.meta);
      return res.results;
    },
    async first<T>(q: Sql): Promise<T | null> {
      const res = await prepare(q).all<T>();
      count(res.meta);
      return res.results[0] ?? null;
    },
    async run(q: Sql) {
      const res = await prepare(q).run();
      count(res.meta);
      return { changes: res.meta.changes };
    },
    async batch(queries: readonly Sql[]) {
      if (queries.length === 0) return [];
      const res = await d1.batch<Record<string, unknown>>(queries.map(prepare));
      return res.map((r) => {
        count(r.meta);
        return { rows: r.results, changes: r.meta.changes };
      });
    },
  };
}

/** Runs each job after the response is sent. A failed job is logged; the job itself must store a retry. */
export function waitUntilQueue(
  ctx: Pick<ExecutionContext, "waitUntil">,
  handle: (job: { type: string; payload: unknown }) => Promise<void>,
): JobQueue {
  return {
    enqueue(job) {
      ctx.waitUntil(
        handle(job).catch((err: unknown) => {
          console.error("job failed", job.type, err);
        }),
      );
    },
  };
}

export const disabledFiles: Files = {
  enabled: false,
  put(): Promise<void> {
    return Promise.reject(new Error("File storage is not enabled"));
  },
  get(): Promise<StoredFile | null> {
    return Promise.resolve(null);
  },
  delete(): Promise<void> {
    return Promise.resolve();
  },
};

export const systemClock: Clock = { now: () => Date.now() };

export const fetchClient: HttpClient = {
  fetch: (url, init) => fetch(url, init),
};

export function inboundMail(message: ForwardableEmailMessage): InboundMail {
  return {
    from: message.from,
    to: message.to,
    headers: message.headers,
    raw: message.raw,
    rawSize: message.rawSize,
    reject: (reason) => {
      message.setReject(reason);
    },
  };
}
