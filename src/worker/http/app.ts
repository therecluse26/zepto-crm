import { Hono, type Context, type MiddlewareHandler } from "hono";
import { devBypassAllowed } from "../auth/dev-bypass";
import type { Principal, User } from "../auth/principal";
import type { Ctx } from "../context";
import { makeCtx, type Deps } from "../deps";
import type { AppEnv } from "../env";
import { AppError, badRequest, forbidden, unauthenticated } from "../errors";
import { handleMcp } from "../mcp/server";
import { authenticateToken } from "../services/tokens";
import { resolveUser, touchLastSeen } from "../services/users";
import { mountExt } from "./ext";
import { apiRoutes, type RouteDef } from "./routes";
import { setupPage } from "./setup-page";

export interface HonoEnv {
  Bindings: AppEnv;
  Variables: { ctx: Ctx };
}

const MAX_BODY_BYTES = 1024 * 1024;
const USER_CACHE_MS = 30_000;
const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function createApp(deps: Deps): Hono<HonoEnv> {
  const app = new Hono<HonoEnv>();
  const { config } = deps;

  // A short cache of user rows per isolate. A role or status change applies after 30 seconds at most.
  const userCache = new Map<string, { user: User; at: number }>();

  app.onError((err, c) => errorResponse(c, err));
  app.notFound((c) => c.json({ error: { code: "not_found", message: "No such endpoint" } }, 404));

  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
  });

  /**
   * Fail closed. Without Cloudflare Access the Worker serves the setup page and nothing else.
   * This middleware runs first on every Worker route, before the database is opened.
   */
  const failClosed: MiddlewareHandler<HonoEnv> = async (c, next) => {
    if (config.access || devBypassAllowed(config, c.req.url)) return next();
    if ((c.req.header("Accept") ?? "").includes("text/html")) return c.html(setupPage(), 503);
    return c.json(
      {
        error: {
          code: "access_not_configured",
          message: "Cloudflare Access is not configured. The app serves no data. See the README.",
        },
      },
      503,
    );
  };

  /** A state-changing request from a browser must come from the app's own origin. */
  const originCheck: MiddlewareHandler<HonoEnv> = async (c, next) => {
    if (!STATE_CHANGING.has(c.req.method)) return next();
    const origin = c.req.header("Origin");
    const own = new URL(c.req.url).origin;
    if (origin && (origin === own || config.devAllowedOrigins.includes(origin))) return next();
    throw new AppError("bad_origin", 403, "The request does not come from this app");
  };

  /** Sign-in of the browser UI: the Cloudflare Access JWT, or the dev bypass on a loopback host. */
  const browserAuth: MiddlewareHandler<HonoEnv> = async (c, next) => {
    let email: string;
    let name: string | null = null;
    let via: "access" | "dev";

    if (devBypassAllowed(config, c.req.url) && config.devBypass) {
      email = (c.req.header("X-Dev-User") ?? config.devBypass.email).trim().toLowerCase();
      via = "dev";
    } else {
      if (!deps.verifyAccess) throw unauthenticated();
      const jwt = c.req.header("Cf-Access-Jwt-Assertion");
      if (!jwt) throw unauthenticated("This address is not behind Cloudflare Access");
      ({ email, name } = await deps.verifyAccess(jwt));
      via = "access";
    }

    const db = deps.openDb();
    const now = deps.clock.now();
    const cached = userCache.get(email);
    let user: User;
    if (cached && now - cached.at < USER_CACHE_MS) {
      user = cached.user;
    } else {
      user = await resolveUser(db, deps.clock, config, email, name);
      userCache.set(email, { user, at: now });
    }
    if (user.status !== "active") throw forbidden("Your account is disabled");
    c.executionCtx.waitUntil(touchLastSeen(db, deps.clock, user).catch(() => undefined));

    const principal: Principal = { kind: "user", user, via, scope: "full" };
    c.set("ctx", makeCtx(deps, principal, c.executionCtx, db));
    return next();
  };

  /**
   * Sign-in of the REST API and the MCP server: an API token in the Authorization header.
   * A browser does not send this header by itself, so these routes need no Origin check.
   */
  const tokenAuth: MiddlewareHandler<HonoEnv> = async (c, next) => {
    const db = deps.openDb();
    c.header("WWW-Authenticate", "Bearer");
    const { principal, touch } = await authenticateToken(db, deps.clock, c.req.header("Authorization") ?? "");
    c.header("WWW-Authenticate", undefined);
    c.executionCtx.waitUntil(touch().catch(() => undefined));
    c.set("ctx", makeCtx(deps, principal, c.executionCtx, db));
    return next();
  };

  app.use("/api/*", failClosed, originCheck, browserAuth);
  app.use("/ext/*", failClosed);
  app.use("/ext/api/*", tokenAuth);
  app.use("/ext/mcp", tokenAuth);

  mount(app, "/api", apiRoutes);
  mount(app, "/ext/api/v1", apiRoutes);
  // The MCP server is stateless: a client sends each message as one POST request.
  app.post("/ext/mcp", (c) => handleMcp(c.get("ctx"), c.req.raw));
  app.all("/ext/mcp", (c) => {
    c.header("Allow", "POST");
    return c.json({ error: { code: "method_not_allowed", message: "Use POST" } }, 405);
  });
  mountExt(app, deps);

  return app;
}

/** Connects each route of the table to its service. The input is the path, the query and the JSON body. */
export function mount(app: Hono<HonoEnv>, prefix: string, routes: readonly RouteDef[]): void {
  for (const route of routes) {
    app.on(route.method, prefix + route.path, async (c) => {
      const input: Record<string, unknown> = {};
      if (route.method === "GET" || route.method === "DELETE") {
        Object.assign(input, c.req.query());
      } else {
        Object.assign(input, await readJsonBody(c));
      }
      Object.assign(input, c.req.param());
      const output: unknown = await route.service(c.get("ctx"), input);
      return c.json(output ?? { ok: true }, route.method === "POST" && route.created ? 201 : 200);
    });
  }
}

async function readJsonBody(c: Context<HonoEnv>): Promise<Record<string, unknown>> {
  const type = c.req.header("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw badRequest("The Content-Type must be application/json");
  }
  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) throw new AppError("bad_request", 413, "The request body is too large");
  if (text === "") return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw badRequest("The request body is not valid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("The request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

export function errorResponse(c: Context, err: unknown): Response {
  if (err instanceof AppError) {
    return c.json(
      { error: { code: err.code, message: err.message, details: err.details } },
      err.status as 400,
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  // Two requests wrote the same unique value at the same time. The second one gets this answer.
  if (/UNIQUE constraint failed/i.test(message)) {
    return c.json({ error: { code: "conflict", message: "A record with this value exists already" } }, 409);
  }
  // D1 returns this kind of error when a daily limit of the free plan is reached.
  if (/daily|quota|limit exceeded|exceeded.*limit/i.test(message) && /D1/i.test(message)) {
    return c.json(
      {
        error: {
          code: "write_budget_reached",
          message: "The database reached a daily limit of the Cloudflare free plan. It resets at 00:00 UTC.",
        },
      },
      429,
    );
  }
  console.error("unhandled error", err);
  return c.json({ error: { code: "internal", message: "Internal error" } }, 500);
}
