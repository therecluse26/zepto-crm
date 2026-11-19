import { IMPORT_DAILY_WRITE_CAP } from "../shared/config";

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
}

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

function writeCap(value: string | undefined): number {
  const n = Number((value ?? "").trim());
  return (value ?? "").trim() !== "" && Number.isInteger(n) && n >= 0 ? n : IMPORT_DAILY_WRITE_CAP;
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
  return {
    environment,
    access,
    devBypass:
      dev && env.DEV_AUTH_BYPASS === "true"
        ? { email: (env.DEV_USER_EMAIL ?? "dev@localhost").trim().toLowerCase() }
        : null,
    adminEmails: list(env.ADMIN_EMAILS),
    devAllowedOrigins: dev ? list(env.DEV_ALLOWED_ORIGINS) : [],
    importDailyWriteCap: writeCap(env.IMPORT_DAILY_WRITE_CAP),
  };
}
