import { env } from "cloudflare:workers";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { accessVerifier } from "../src/worker/auth/access";
import { devBypassAllowed } from "../src/worker/auth/dev-bypass";
import { loadConfig } from "../src/worker/env";
import { createApp } from "../src/worker/http/app";
import { AUD, fakeExecution, TEAM, testDeps, testEnv } from "./helpers";

type Key = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let privateKey: Key;
let otherKey: Key;
let keys: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256", { extractable: true })).privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] });
});

function token(
  claims: Record<string, unknown> = {},
  opts: { key?: Key; issuer?: string; aud?: string; exp?: string } = {},
) {
  return new SignJWT({ email: "ada@example.com", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.issuer ?? TEAM)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "5m")
    .sign(opts.key ?? privateKey);
}

function accessApp(envOverrides = {}) {
  const config = loadConfig(testEnv(envOverrides));
  if (!config.access) throw new Error("Access must be configured in this test");
  return createApp(
    testDeps({ config, verifyAccess: accessVerifier(config.access, keys), clock: { now: () => Date.now() } }),
  );
}

async function get(app: ReturnType<typeof createApp>, jwt?: string) {
  const headers: Record<string, string> = {};
  if (jwt) headers["Cf-Access-Jwt-Assertion"] = jwt;
  const res = await app.fetch(
    new Request("https://crm.example.com/api/me", { headers }),
    env,
    fakeExecution(),
  );
  return {
    status: res.status,
    body: await res.json<{ user?: { email: string; role: string }; error?: { code: string } }>(),
  };
}

describe("Cloudflare Access sign-in", () => {
  it("accepts a valid token and makes the first user an admin", async () => {
    const app = accessApp();
    const first = await get(app, await token());
    expect(first.status).toBe(200);
    expect(first.body.user).toMatchObject({ email: "ada@example.com", role: "admin" });

    const second = await get(app, await token({ email: "Bob@Example.com" }));
    expect(second.body.user).toMatchObject({ email: "bob@example.com", role: "member" });
  });

  it("uses ADMIN_EMAILS in place of the first-user rule", async () => {
    const app = accessApp({ ADMIN_EMAILS: "boss@example.com" });
    expect((await get(app, await token())).body.user?.role).toBe("member");
    expect((await get(app, await token({ email: "boss@example.com" }))).body.user?.role).toBe("admin");
  });

  it("rejects a request without a token", async () => {
    const res = await get(accessApp());
    expect(res.status).toBe(401);
    expect(res.body.error?.code).toBe("unauthenticated");
  });

  it.each([
    ["a wrong audience", () => token({}, { aud: "other-app" })],
    ["a wrong issuer", () => token({}, { issuer: "https://evil.cloudflareaccess.com" })],
    ["an expired token", () => token({}, { exp: "-10m" })],
    ["a token signed with another key", () => token({}, { key: otherKey })],
    ["a token without an email", () => token({ email: undefined, common_name: "service-token" })],
    ["a token that is not a JWT", () => Promise.resolve("not-a-jwt")],
  ])("rejects %s", async (_name, make) => {
    const res = await get(accessApp(), await make());
    expect(res.status).toBe(401);
  });

  it("rejects an unsigned token", async () => {
    const header = btoa(JSON.stringify({ alg: "none" })).replace(/=/g, "");
    const payload = btoa(
      JSON.stringify({ email: "ada@example.com", iss: TEAM, aud: AUD, exp: 9999999999 }),
    ).replace(/=/g, "");
    expect((await get(accessApp(), `${header}.${payload}.`)).status).toBe(401);
  });

  it("refuses a disabled user", async () => {
    const app = accessApp();
    await get(app, await token());
    await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE email = 'ada@example.com'").run();
    // A new app has an empty user cache.
    const res = await get(accessApp(), await token());
    expect(res.status).toBe(403);
  });
});

describe("dev bypass", () => {
  const dev = {
    ENVIRONMENT: "development",
    DEV_AUTH_BYPASS: "true",
    ACCESS_TEAM_DOMAIN: undefined,
    ACCESS_AUD: undefined,
  };

  it("needs development, the flag and a loopback host together", () => {
    const on = loadConfig(testEnv(dev));
    expect(devBypassAllowed(on, "http://localhost:8787/api/me")).toBe(true);
    expect(devBypassAllowed(on, "http://127.0.0.1:8787/api/me")).toBe(true);
    expect(devBypassAllowed(on, "https://crm.example.com/api/me")).toBe(false);
    expect(devBypassAllowed(on, "https://localhost.evil.com/api/me")).toBe(false);

    expect(
      devBypassAllowed(loadConfig(testEnv({ ...dev, ENVIRONMENT: "production" })), "http://localhost:8787/"),
    ).toBe(false);
    expect(
      devBypassAllowed(loadConfig(testEnv({ ...dev, DEV_AUTH_BYPASS: "1" })), "http://localhost:8787/"),
    ).toBe(false);
    expect(
      devBypassAllowed(loadConfig(testEnv({ ...dev, DEV_AUTH_BYPASS: undefined })), "http://localhost:8787/"),
    ).toBe(false);
  });

  it("signs in the dev user on localhost", async () => {
    const app = createApp(testDeps({ env: { ...dev, DEV_USER_EMAIL: "dev@localhost" } }));
    const res = await app.fetch(new Request("http://localhost:8787/api/me"), env, fakeExecution());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user: { email: "dev@localhost", role: "admin" }, via: "dev" });
  });

  it("ignores the X-Dev-User header when Access is in use", async () => {
    const app = accessApp();
    const res = await app.fetch(
      new Request("https://crm.example.com/api/me", { headers: { "X-Dev-User": "admin@example.com" } }),
      env,
      fakeExecution(),
    );
    expect(res.status).toBe(401);
  });
});

describe("Origin check", () => {
  const dev = { ENVIRONMENT: "development", DEV_AUTH_BYPASS: "true" };
  const patch = (origin: string | null, base = "http://localhost:8787") => {
    const app = createApp(testDeps({ env: { ...dev, DEV_ALLOWED_ORIGINS: "http://localhost:5173" } }));
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (origin) headers.Origin = origin;
    return app.fetch(
      new Request(`${base}/api/users/0193a5e2-0000-7000-8000-000000000000`, {
        method: "PATCH",
        headers,
        body: "{}",
      }),
      env,
      fakeExecution(),
    );
  };

  it("accepts a state-changing request from the same origin", async () => {
    expect((await patch("http://localhost:8787")).status).toBe(404); // passed the check; the user does not exist
  });
  it("accepts a listed dev origin", async () => {
    expect((await patch("http://localhost:5173")).status).toBe(404);
  });
  it("rejects another origin", async () => {
    const res = await patch("https://evil.example.com");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "bad_origin" } });
  });
  it("rejects a request without an Origin header", async () => {
    expect((await patch(null)).status).toBe(403);
  });
});
