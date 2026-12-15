import { accessVerifier, type AccessVerifier } from "./auth/access";
import type { Principal } from "./auth/principal";
import type { Ctx } from "./context";
import { loadConfig, type AppConfig, type AppEnv } from "./env";
import { runJob } from "./jobs/run";
import {
  cloudflareMailSender,
  d1Database,
  disabledFiles,
  fetchClient,
  systemClock,
  waitUntilQueue,
} from "./platform/cloudflare";
import { brevoSender, disabledMailSender, resendSender } from "./platform/mail";
import type { Clock, Database, Files, HttpClient, MailSender } from "./platform/ports";

/** The parts of the app that depend on the platform. A test replaces any of them. */
export interface Deps {
  config: AppConfig;
  /** Opens the database for one request. Not called when the app fails closed. */
  openDb: () => Database;
  /** Null when Access is not configured. */
  verifyAccess: AccessVerifier | null;
  clock: Clock;
  files: Files;
  http: HttpClient;
  mail: MailSender;
}

/** The adapter of the provider that `loadConfig` selected. See docs/plans/email-inbox.md. */
function mailSender(env: AppEnv, config: AppConfig, http: HttpClient): MailSender {
  const key = (env.MAIL_API_KEY ?? "").trim();
  switch (config.mailProvider) {
    case "resend":
      return resendSender(http, key);
    case "brevo":
      return brevoSender(http, key);
    case "cloudflare":
      return env.SEND_EMAIL ? cloudflareMailSender(env.SEND_EMAIL) : disabledMailSender;
    case null:
      return disabledMailSender;
  }
}

export function depsFromEnv(env: AppEnv): Deps {
  const config = loadConfig(env);
  return {
    config,
    openDb: () => d1Database(env.DB),
    verifyAccess: config.access ? accessVerifier(config.access) : null,
    clock: systemClock,
    files: disabledFiles,
    http: fetchClient,
    mail: mailSender(env, config, fetchClient),
  };
}

export function makeCtx(
  deps: Deps,
  principal: Principal,
  execution: Pick<ExecutionContext, "waitUntil">,
  db: Database = deps.openDb(),
): Ctx {
  const ctx: Ctx = {
    db,
    files: deps.files,
    clock: deps.clock,
    http: deps.http,
    mail: deps.mail,
    config: deps.config,
    principal,
    jobs: waitUntilQueue(execution, (job) => runJob(ctx, job)),
  };
  return ctx;
}
