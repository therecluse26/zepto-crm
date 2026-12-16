import type { Principal } from "./auth/principal";
import type { AppConfig } from "./env";
import type { Clock, Database, Files, HttpClient, JobQueue, MailSender } from "./platform/ports";

/**
 * Everything that a service function needs. The business logic uses only this object, so it runs the
 * same way from the REST API, the MCP server, the email handler, the cron job and the tests.
 */
export interface Ctx {
  db: Database;
  jobs: JobQueue;
  files: Files;
  clock: Clock;
  http: HttpClient;
  mail: MailSender;
  config: AppConfig;
  principal: Principal;
}

/** The UTC day of a time, as `YYYY-MM-DD`. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
