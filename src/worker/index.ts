import type { Hono } from "hono";
import { depsFromEnv, type Deps } from "./deps";
import type { AppEnv } from "./env";
import { createApp, type HonoEnv } from "./http/app";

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
} satisfies ExportedHandler<AppEnv>;
