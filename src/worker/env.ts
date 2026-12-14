import { IMPORT_DAILY_WRITE_CAP, INBOX_DAILY_CAP } from "../shared/config";
import { MAIL_PROVIDERS, type MailProvider } from "./platform/ports";

/** Bindings and variables of the Worker. Secrets are optional: the app fails closed without them. */
export interface AppEnv {
  DB: D1Database;
  /** `production` in wrangler.jsonc. Only `.dev.vars` sets `development`. */
  ENVIRONMENT?: string;
  /** For example `https://my-team.cloudflareaccess.com`. */
  ACCESS_TEAM_DOMAIN?: string;
  /** The "Application Audience (AUD) Tag" of the Access application. */
  ACCESS_AUD?: string;
  /** Optional. Comma-separated addresses that become admins. Without it, the first user becomes admin. */
  ADMIN_EMAILS?: string;
  /** Optional. Rows that imports may write in one UTC day. `0` removes the limit. Default: 80000. */
  IMPORT_DAILY_WRITE_CAP?: string;
  /** Optional. The shared address of the inbox, for example `inbox@your-domain.com`. */
  INBOX_ADDRESS?: string;
  /** Optional. Emails that the inbox accepts in one UTC day. `0` removes the limit. Default: 500. */
  INBOX_DAILY_CAP?: string;
  /** Optional. `resend`, `brevo` or `cloudflare`. Without it, the CRM sends no email. */
  MAIL_PROVIDER?: string;
  /** Secret. The API key of Resend or Brevo. Cloudflare needs no key. */
  MAIL_API_KEY?: string;
  /** Optional `send_email` binding. Only for `MAIL_PROVIDER=cloudflare`, which needs Workers Paid. */
  SEND_EMAIL?: SendEmail;
  /** Local development only. See docs/decisions.md D-13. */
  DEV_AUTH_BYPASS?: string;
  DEV_USER_EMAIL?: string;
  /** Local development only. Extra origins for the Vite dev server, comma-separated. */
  DEV_ALLOWED_ORIGINS?: string;
}

export interface AccessConfig {
  /** `https://<team>.cloudflareaccess.com` */
  issuer: string;
  aud: string;
  certsUrl: string;
}

export interface AppConfig {
  environment: "production" | "development";
  /** Null when Access is not configured. The app then serves the setup page and no data. */
  access: AccessConfig | null;
  /** Set only in development with the bypass flag. A request must also come from a loopback host. */
  devBypass: { email: string } | null;
  adminEmails: string[];
  devAllowedOrigins: string[];
  /** Rows that imports may write in one UTC day. 0 means no limit. See docs/decisions.md D-40. */
  importDailyWriteCap: number;
  /** The shared inbox address in lowercase, or null. */
  inboxAddress: string | null;
  /** Emails that the inbox accepts in one UTC day. 0 means no limit. */
  inboxDailyCap: number;
  /**
   * The provider that sends email, or null. It is null unless the inbox address is set and the provider has
   * what it needs: an API key for Resend and Brevo, the `SEND_EMAIL` binding for Cloudflare.
   */
  mailProvider: MailProvider | null;
}

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

/** A whole number of 0 or more, or the default. */
function cap(value: string | undefined, fallback: number): number {
  const n = Number((value ?? "").trim());
  return (value ?? "").trim() !== "" && Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** A plain address without a `+` part: the CRM adds `+<token>` to it for replies. */
const INBOX_ADDRESS = /^[a-z0-9._%-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

function inboxAddress(value: string | undefined): string | null {
  const address = (value ?? "").trim().toLowerCase();
  return INBOX_ADDRESS.test(address) ? address : null;
}

function mailProvider(env: Partial<AppEnv>, inbox: string | null): MailProvider | null {
  const name = (env.MAIL_PROVIDER ?? "").trim().toLowerCase();
  const provider = MAIL_PROVIDERS.find((p) => p === name);
  if (!provider || !inbox) return null;
  if (provider === "cloudflare") return env.SEND_EMAIL ? provider : null;
  return (env.MAIL_API_KEY ?? "").trim() !== "" ? provider : null;
}

/**
 * A team domain of Cloudflare Access. Any other value counts as "not configured", so a placeholder
 * that someone typed into the deploy form gives the setup page, and no other host can be the issuer.
 */
const TEAM_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/;

export function loadConfig(env: Partial<AppEnv>): AppConfig {
  const environment = env.ENVIRONMENT === "development" ? "development" : "production";

  let access: AccessConfig | null = null;
  const domain = (env.ACCESS_TEAM_DOMAIN ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  const aud = (env.ACCESS_AUD ?? "").trim();
  if (TEAM_DOMAIN.test(domain) && aud) {
    const issuer = `https://${domain}`;
    access = { issuer, aud, certsUrl: `${issuer}/cdn-cgi/access/certs` };
  }

  const dev = environment === "development";
  const inbox = inboxAddress(env.INBOX_ADDRESS);
  return {
    environment,
    access,
    devBypass:
      dev && env.DEV_AUTH_BYPASS === "true"
        ? { email: (env.DEV_USER_EMAIL ?? "dev@localhost").trim().toLowerCase() }
        : null,
    adminEmails: list(env.ADMIN_EMAILS),
    devAllowedOrigins: dev ? list(env.DEV_ALLOWED_ORIGINS) : [],
    importDailyWriteCap: cap(env.IMPORT_DAILY_WRITE_CAP, IMPORT_DAILY_WRITE_CAP),
    inboxAddress: inbox,
    inboxDailyCap: cap(env.INBOX_DAILY_CAP, INBOX_DAILY_CAP),
    mailProvider: mailProvider(env, inbox),
  };
}
