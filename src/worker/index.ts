import type { Hono } from "hono";
import { systemPrincipal } from "./auth/principal";
import { depsFromEnv, makeCtx, type Deps } from "./deps";
import type { AppEnv } from "./env";
import { createApp, type HonoEnv } from "./http/app";
import { rollupStats } from "./services/stats";

// One app per isolate. The configuration comes from the environment, which does not change in an isolate.
let cached: { env: AppEnv; deps: Deps; app: Hono<HonoEnv> } | undefined;

function instance(env: AppEnv) {
  if (!cached || cached.env !== env) {
    const deps = depsFromEnv(env);
    cached = { env, deps, app: createApp(deps) };
  }
  return cached;
}

export default {
  fetch(request, env, ctx) {
    return instance(env).app.fetch(request, env, ctx);
  },
  /** The cron job. It keeps the dashboard numbers current. It reads two rows when no work waits. */
  async scheduled(_event, env, ctx) {
    const { deps } = instance(env);
    // Fail closed: an app without Access does not open the database.
    if (!deps.config.access && !deps.config.devBypass) return;
    await rollupStats(makeCtx(deps, systemPrincipal("cron"), ctx));
  },
} satisfies ExportedHandler<AppEnv>;
