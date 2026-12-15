import { MAIL_SEND_TIMEOUT_MS } from "../../shared/config";
import { threadingHeaders } from "./mail";
import {
  MailSendError,
  type Clock,
  type Database,
  type Files,
  type HttpClient,
  type InboundMail,
  type JobQueue,
  type MailErrorKind,
  type MailSender,
  type Meter,
  type StoredFile,
} from "./ports";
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

/**
 * Error codes of the `send_email` binding. Source:
 * https://developers.cloudflare.com/email-service/api/send-emails/workers-api/#error-codes
 * A code that is not in the list is `rejected`.
 */
const SEND_EMAIL_KINDS: Record<string, MailErrorKind> = {
  E_DAILY_LIMIT_EXCEEDED: "quota",
  E_INTERNAL_SERVER_ERROR: "temporary",
  E_RECIPIENT_PLAN_RESTRICTED: "config",
  E_SENDER_NOT_VERIFIED: "config",
  E_ACCOUNT_SUSPENDED: "config",
  E_RECIPIENT_NOT_ALLOWED: "config",
};

/**
 * Cloudflare Email Sending through a `send_email` binding. Sending to any recipient needs Workers Paid.
 * On the free plan the binding throws `E_RECIPIENT_PLAN_RESTRICTED`, which is a `config` error.
 */
/** The promise, or an error without a code after `ms`. A send without a result has the kind `unknown`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${ms / 1000} seconds`)), ms);
  });
  return Promise.race([promise, late]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function cloudflareMailSender(binding: SendEmail): MailSender {
  return {
    provider: "cloudflare",
    enabled: true,
    threading: true,
    async send(mail) {
      const headers = threadingHeaders(mail);
      try {
        const result = await withTimeout(
          binding.send({
            from: mail.from,
            to: mail.to,
            ...(mail.cc.length > 0 ? { cc: mail.cc } : {}),
            ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
            subject: mail.subject,
            text: mail.text,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
          }),
          MAIL_SEND_TIMEOUT_MS,
        );
        return { providerId: result.messageId };
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        const message = err instanceof Error ? err.message.replace(/\s+/g, " ").slice(0, 300) : "no reason";
        // Without a code, the error can come after the send. Nobody knows if the email went out.
        if (typeof code !== "string") {
          throw new MailSendError("unknown", `Cloudflare Email Sending failed: ${message}`);
        }
        throw new MailSendError(
          SEND_EMAIL_KINDS[code] ?? "rejected",
          `Cloudflare Email Sending refused the email (${code}): ${message}`,
          code,
        );
      }
    },
  };
}
