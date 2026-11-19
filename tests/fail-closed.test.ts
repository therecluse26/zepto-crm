import { describe, expect, it } from "vitest";
import type { AppEnv } from "../src/worker/env";
import { apiRoutes } from "../src/worker/http/routes";
import worker from "../src/worker/index";
import { AUD, fakeExecution, TEAM } from "./helpers";

/**
 * The app must fail closed: without Cloudflare Access it serves the setup page and no data.
 * The database in these tests throws on every use, so a test also fails if a route only reads.
 */
const touched: string[] = [];
const throwingDb = new Proxy(
  {},
  {
    get(_target, property) {
      touched.push(String(property));
      throw new Error(`The database was used: ${String(property)}`);
    },
  },
) as unknown as D1Database;

function call(
  path: string,
  env: Partial<AppEnv>,
  init: RequestInit = {},
  origin = "https://crm.example.com",
) {
  touched.length = 0;
  const request = new Request(origin + path, init);
  return worker.fetch(
    request as Parameters<typeof worker.fetch>[0],
    { DB: throwingDb, ...env },
    fakeExecution(),
  );
}

const fill = (path: string) => path.replace(/:[a-zA-Z]+/g, "0193a5e2-0000-7000-8000-000000000000");

const everyRoute = apiRoutes.flatMap((r) => [
  { method: r.method, path: "/api" + fill(r.path) },
  { method: r.method, path: "/ext/api/v1" + fill(r.path) },
]);
const otherPaths = [
  { method: "GET", path: "/api" },
  { method: "GET", path: "/api/unknown" },
  { method: "POST", path: "/ext/mcp" },
  { method: "GET", path: "/ext/mcp" },
  { method: "POST", path: "/ext/lead/abc" },
  { method: "POST", path: "/ext/hooks/calcom/abc" },
  { method: "GET", path: "/ext/anything/else" },
];

const closedEnvs: [string, Partial<AppEnv>][] = [
  ["no Access variables", { ENVIRONMENT: "production" }],
  ["only the team domain", { ENVIRONMENT: "production", ACCESS_TEAM_DOMAIN: TEAM }],
  ["only the audience tag", { ENVIRONMENT: "production", ACCESS_AUD: AUD }],
  ["empty strings", { ENVIRONMENT: "production", ACCESS_TEAM_DOMAIN: " ", ACCESS_AUD: "" }],
  ["placeholder values", { ENVIRONMENT: "production", ACCESS_TEAM_DOMAIN: "none", ACCESS_AUD: "none" }],
  [
    "a team domain on another host",
    {
      ENVIRONMENT: "production",
      ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com.example.org",
      ACCESS_AUD: "aud",
    },
  ],
  ["the dev bypass flag in production", { ENVIRONMENT: "production", DEV_AUTH_BYPASS: "true" }],
  ["the dev bypass flag without an environment", { DEV_AUTH_BYPASS: "true" }],
];

describe("fail closed when Cloudflare Access is not configured", () => {
  for (const [name, env] of closedEnvs) {
    it(`serves no data with ${name}`, async () => {
      for (const { method, path } of [...everyRoute, ...otherPaths]) {
        const body = method === "GET" || method === "DELETE" ? undefined : "{}";
        const res = await call(path, env, {
          method,
          body,
          headers: {
            "Content-Type": "application/json",
            Origin: "https://crm.example.com",
            // A token with a correct format: without the guard, the Worker reads the token row.
            Authorization: `Bearer crm_${"0".repeat(32)}_${"a".repeat(43)}`,
            "Cf-Access-Jwt-Assertion": "a.b.c",
            "X-Dev-User": "admin@example.com",
          },
        });
        expect(res.status, `${method} ${path}`).toBe(503);
        const json = await res.json<{ error: { code: string } }>();
        expect(json.error.code).toBe("access_not_configured");
        expect(touched, `${method} ${path} used the database`).toEqual([]);
      }
    });
  }

  it("serves the setup page to a browser", async () => {
    const res = await call("/api/me", { ENVIRONMENT: "production" }, { headers: { Accept: "text/html" } });
    expect(res.status).toBe(503);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Sign-in is not set up");
    expect(html).toContain("ACCESS_AUD");
    expect(touched).toEqual([]);
  });

  it("stays closed in development when the request is not for a loopback host", async () => {
    const env: Partial<AppEnv> = {
      ENVIRONMENT: "development",
      DEV_AUTH_BYPASS: "true",
      DEV_USER_EMAIL: "dev@localhost",
    };
    for (const origin of [
      "https://crm.example.com",
      "http://192.168.1.10:8787",
      "http://localhost.example.com",
    ]) {
      const res = await call("/api/me", env, {}, origin);
      expect(res.status, origin).toBe(503);
      expect(touched).toEqual([]);
    }
  });

  it("stays closed in development without the bypass flag", async () => {
    const res = await call("/api/me", { ENVIRONMENT: "development" }, {}, "http://localhost:8787");
    expect(res.status).toBe(503);
    expect(touched).toEqual([]);
  });
  it("rejects inbound email and keeps nothing", async () => {
    for (const [name, env] of closedEnvs) {
      touched.length = 0;
      let rejected: string | null = null;
      let read = false;
      const message = {
        from: "ada@example.com",
        to: "crm@example.com",
        headers: new Headers({ from: "ada@example.com" }),
        get raw() {
          read = true;
          return new Blob(["From: ada@example.com\r\n\r\nHello"]).stream();
        },
        rawSize: 30,
        setReject(reason: string) {
          rejected = reason;
        },
      } as unknown as ForwardableEmailMessage;
      await worker.email(message, { DB: throwingDb, ...env }, fakeExecution());
      expect(rejected, name).toContain("does not accept email");
      expect(read, name).toBe(false);
      expect(touched, name).toEqual([]);
    }
  });

  it("does no scheduled work", async () => {
    for (const [name, env] of closedEnvs) {
      touched.length = 0;
      await worker.scheduled({} as ScheduledController, { DB: throwingDb, ...env }, fakeExecution());
      expect(touched, name).toEqual([]);
    }
  });
});
