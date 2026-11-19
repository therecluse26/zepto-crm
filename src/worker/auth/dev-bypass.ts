import type { AppConfig } from "../env";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True only if all three conditions hold (docs/decisions.md D-13):
 * 1. `ENVIRONMENT` is `development` (wrangler.jsonc sets `production`),
 * 2. `DEV_AUTH_BYPASS` is `true`,
 * 3. the request is for a loopback host. Cloudflare never routes such a request to a deployed Worker.
 *
 * `loadConfig` checks conditions 1 and 2. This function checks condition 3 for each request.
 */
export function devBypassAllowed(config: AppConfig, requestUrl: string): boolean {
  if (config.environment !== "development" || !config.devBypass) return false;
  return LOOPBACK.has(new URL(requestUrl).hostname);
}
