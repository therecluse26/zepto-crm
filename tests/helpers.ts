import { env } from "cloudflare:workers";
import { uuidv7 } from "../src/shared/id";
import type { Principal, Role, User } from "../src/worker/auth/principal";
import type { Ctx } from "../src/worker/context";
import type { Deps } from "../src/worker/deps";
import { loadConfig, type AppConfig, type AppEnv } from "../src/worker/env";
import { runJob } from "../src/worker/jobs/run";
import { d1Database, disabledFiles } from "../src/worker/platform/cloudflare";
import { disabledMailSender } from "../src/worker/platform/mail";
import type { Clock, HttpClient, InboundMail, Job } from "../src/worker/platform/ports";
import { sql } from "../src/worker/platform/sql";

export const TEAM = "https://team.cloudflareaccess.com";
export const AUD = "test-audience-tag";

export function testEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return { DB: env.DB, ENVIRONMENT: "production", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...overrides };
}

/** A clock that a test can move. */
export function fakeClock(
  start = Date.UTC(2026, 10, 18, 15, 0, 0),
): Clock & { ms: number; advance(ms: number): void } {
  return {
    ms: start,
    now() {
      return this.ms;
    },
    advance(ms: number) {
      this.ms += ms;
    },
  };
}

export interface RecordedCall {
  url: string;
  init: RequestInit;
}

/** An HTTP client that records calls and answers with `respond`. */
export function fakeHttp(
  respond: (url: string) => Response = () => new Response("ok"),
): HttpClient & { calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    fetch(url, init) {
      calls.push({ url, init });
      return Promise.resolve(respond(url));
    },
  };
}

export function testDeps(overrides: Partial<Deps> & { env?: Partial<AppEnv> } = {}): Deps {
  const config: AppConfig = overrides.config ?? loadConfig(testEnv(overrides.env));
  return {
    config,
    openDb: () => d1Database(env.DB),
    verifyAccess: null,
    clock: fakeClock(),
    files: disabledFiles,
    http: fakeHttp(),
    mail: disabledMailSender,
    ...overrides,
  };
}

/** Collects the work that a service starts with `waitUntil`, so a test can wait for it. */
export function fakeExecution(): ExecutionContext & { settle(): Promise<void> } {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
    passThroughOnException() {},
    props: {},
    async settle() {
      while (pending.length > 0) await pending.shift();
    },
  } as unknown as ExecutionContext & { settle(): Promise<void> };
}

export async function makeUser(
  role: Role = "member",
  email = `${role}-${uuidv7().slice(-6)}@example.com`,
): Promise<User> {
  const user: User = {
    id: uuidv7(),
    email,
    name: role === "admin" ? "Ada Admin" : "Mel Member",
    role,
    status: "active",
    createdAt: Date.now(),
    lastSeenDay: null,
  };
  await d1Database(env.DB).run(
    sql`INSERT INTO users (id, email, name, role, status, createdAt) VALUES (${user.id}, ${user.email}, ${user.name}, ${user.role}, 'active', ${user.createdAt})`,
  );
  return user;
}

export interface TestCtx extends Ctx {
  /** Jobs that services queued. A test runs them with `runJobs()`. */
  queued: Job[];
  runJobs(): Promise<void>;
  http: HttpClient & { calls: RecordedCall[] };
  clock: ReturnType<typeof fakeClock>;
}

/** A service context for a user (default: a new admin) or for another principal. */
export async function testCtx(who: Role | Principal = "admin", deps: Partial<Deps> = {}): Promise<TestCtx> {
  const principal: Principal =
    typeof who === "string" ? { kind: "user", user: await makeUser(who), via: "access", scope: "full" } : who;
  const base = testDeps(deps);
  const queued: Job[] = [];
  const ctx: TestCtx = {
    db: d1Database(env.DB),
    files: base.files,
    clock: (deps.clock as TestCtx["clock"] | undefined) ?? fakeClock(),
    http: (deps.http as TestCtx["http"] | undefined) ?? fakeHttp(),
    mail: base.mail,
    config: base.config,
    principal,
    queued,
    jobs: { enqueue: (job) => void queued.push(job) },
    async runJobs() {
      while (queued.length > 0) {
        const job = queued.shift();
        if (job) await runJob(ctx, job);
      }
    },
  };
  return ctx;
}

/** The same context for another user. */
export function asUser(ctx: TestCtx, user: User, scope: "full" | "read" = "full"): TestCtx {
  return { ...ctx, principal: { kind: "user", user, via: "access", scope } };
}

/** Reads the rows that a block of work cost, from the meter of the context. */
export async function cost(
  ctx: Ctx,
  work: () => Promise<unknown>,
): Promise<{ read: number; written: number }> {
  const before = { ...ctx.db.meter };
  await work();
  return {
    read: ctx.db.meter.rowsRead - before.rowsRead,
    written: ctx.db.meter.rowsWritten - before.rowsWritten,
  };
}

/** Inserts many people with one statement. Tests of the list engine need a large table. */
export async function bulkPeople(
  ctx: Ctx,
  count: number,
  make?: (i: number) => Record<string, unknown>,
): Promise<void> {
  const now = ctx.clock.now();
  for (let start = 0; start < count; start += 500) {
    const rows = Array.from({ length: Math.min(500, count - start) }, (_, k) => {
      const i = start + k;
      return {
        id: uuidv7(now),
        firstName: `First${String(i).padStart(5, "0")}`,
        lastName: `Last${String(i).padStart(5, "0")}`,
        email: `p${i}@bulk.example`,
        title: i % 10 === 0 ? "Manager" : "Engineer",
        ...make?.(i),
      };
    });
    await ctx.db.run(
      sql`INSERT INTO people (id, firstName, lastName, sortName, email, title, companyId, custom, tagIds, createdAt, updatedAt)
          SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.firstName'), json_extract(j.value, '$.lastName'),
            lower(json_extract(j.value, '$.lastName') || ' ' || json_extract(j.value, '$.firstName')),
            json_extract(j.value, '$.email'), json_extract(j.value, '$.title'), json_extract(j.value, '$.companyId'),
            COALESCE(json_extract(j.value, '$.custom'), '{}'), '[]', ${now}, ${now}
          FROM json_each(${JSON.stringify(rows)}) AS j`,
    );
  }
}

/** An inbound email from raw text. A test reads `rejected` to see the bounce reason. */
export function inboundMessage(raw: string, to: string): InboundMail & { rejected: string | null } {
  const text = raw.trim().replace(/\r?\n/g, "\r\n");
  const bytes = new TextEncoder().encode(text);
  const headers = new Headers();
  for (const line of (text.split("\r\n\r\n")[0] ?? "").split("\r\n")) {
    const at = line.indexOf(":");
    if (at > 0 && !/^\s/.test(line)) headers.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  return {
    from: "bounce@mail.example",
    to,
    headers,
    raw: new Blob([bytes]).stream() as ReadableStream<Uint8Array>,
    rawSize: bytes.length,
    rejected: null,
    reject(reason) {
      this.rejected = reason;
    },
  };
}

/** The first header that Email Routing adds to each message: the sender's domain passed DMARC. */
export const DMARC_PASS = "Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass\n";
