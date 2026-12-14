// Starts the app for the end-to-end tests: a fresh local D1 with seed data, then `wrangler dev`.
//
//   node scripts/e2e-server.mjs app      port 8799, dev sign-in bypass on, seeded data
//   node scripts/e2e-server.mjs closed   port 8798, production settings without Access (fail closed)
//
// Nothing here talks to a Cloudflare account.
import { execFileSync, spawn } from "node:child_process";
import { rmSync } from "node:fs";

const mode = process.argv[2] ?? "app";
const state = `.e2e-state/${mode}`;
const port = mode === "closed" ? "8798" : "8799";
const inspector = mode === "closed" ? "9238" : "9239";

rmSync(state, { recursive: true, force: true });

const vars =
  mode === "closed"
    ? ["ENVIRONMENT:production", "DEV_AUTH_BYPASS:false", "ACCESS_TEAM_DOMAIN:", "ACCESS_AUD:"]
    : [
        "ENVIRONMENT:development",
        "DEV_AUTH_BYPASS:true",
        "DEV_USER_EMAIL:ada@example.com",
        // The inbox works without an email provider: a reply then uses a mailto: link.
        "INBOX_ADDRESS:inbox@example.com",
      ];

if (mode === "app") {
  execFileSync("npx", ["tsx", "scripts/seed.ts", "--persist-to", state], { stdio: "inherit" });
}

const child = spawn(
  "npx",
  [
    "wrangler", "dev",
    "--port", port,
    "--inspector-port", inspector,
    "--persist-to", state,
    "--show-interactive-dev-session=false",
    ...vars.flatMap((v) => ["--var", v]),
  ], // prettier-ignore
  { stdio: "inherit" },
);
const stop = () => child.kill("SIGTERM");
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.on("exit", (code) => process.exit(code ?? 0));
