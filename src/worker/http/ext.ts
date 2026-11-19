import type { Context, Hono } from "hono";
import { PRODUCT_NAME } from "../../shared/config";
import { systemPrincipal } from "../auth/principal";
import { makeCtx, type Deps } from "../deps";
import { AppError, badRequest } from "../errors";
import { receiveHook } from "../services/hooks";
import { captureLead } from "../services/leads";
import type { HonoEnv } from "./app";

/**
 * The public routes below `/ext`. They are outside Cloudflare Access, so each one has its own check:
 * a lead form has a form key and limits, an inbound webhook has a signature. The fail-closed
 * middleware of the app runs before every one of them.
 */

const LEAD_MAX_BYTES = 16 * 1024;
const HOOK_MAX_BYTES = 256 * 1024;

async function readText(c: Context<HonoEnv>, max: number): Promise<string> {
  const tooLarge = new AppError("bad_request", 413, "The request body is too large");
  if (Number(c.req.header("Content-Length") ?? 0) > max) throw tooLarge;
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > max) throw tooLarge;
  return new TextDecoder().decode(bytes);
}

/** The fields of a lead: a JSON object, or the fields of an HTML form. */
async function readFields(c: Context<HonoEnv>): Promise<Record<string, unknown>> {
  const type = (c.req.header("Content-Type") ?? "").toLowerCase();
  const text = await readText(c, LEAD_MAX_BYTES);
  if (type.startsWith("application/json")) {
    let body: unknown;
    try {
      body = JSON.parse(text === "" ? "{}" : text);
    } catch {
      throw badRequest("The request body is not valid JSON");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw badRequest("The request body must be a JSON object");
    }
    return body as Record<string, unknown>;
  }
  if (type.startsWith("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  throw badRequest("The Content-Type must be application/json or application/x-www-form-urlencoded");
}

function thanksPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Thank you</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.6 system-ui, sans-serif; max-width: 32rem; margin: 20vh auto 0; padding: 0 1.25rem; text-align: center; }
  h1 { font-size: 1.5rem; }
</style>
</head>
<body>
<h1>Thank you.</h1>
<p>We received your message.</p>
<!-- ${PRODUCT_NAME} -->
</body>
</html>`;
}

export function mountExt(app: Hono<HonoEnv>, deps: Deps): void {
  // A website on another origin can send a lead with `fetch`. The route uses no cookie and no sign-in.
  app.use("/ext/lead/*", async (c, next) => {
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      });
    }
    await next();
    c.header("Access-Control-Allow-Origin", "*");
  });

  app.post("/ext/lead/:formId", async (c) => {
    const fields = await readFields(c);
    const key = c.req.query("key");
    if (fields.key === undefined && key !== undefined) fields.key = key;
    const ctx = makeCtx(deps, systemPrincipal("lead-form"), c.executionCtx);
    const result = await captureLead(ctx, {
      formId: c.req.param("formId"),
      sender: c.req.header("CF-Connecting-IP") ?? "unknown",
      fields,
    });
    // A plain HTML form shows the answer as a page.
    const wantsPage = (c.req.header("Accept") ?? "").includes("text/html");
    return wantsPage ? c.html(thanksPage()) : c.json(result);
  });

  app.post("/ext/hooks/:adapter/:hookId", async (c) => {
    const rawBody = await readText(c, HOOK_MAX_BYTES);
    const adapter = c.req.param("adapter");
    const ctx = makeCtx(deps, systemPrincipal(`hook:${adapter}`), c.executionCtx);
    const result = await receiveHook(ctx, {
      adapter,
      hookId: c.req.param("hookId"),
      rawBody,
      header: (name) => c.req.header(name),
    });
    return c.json(result);
  });
}
