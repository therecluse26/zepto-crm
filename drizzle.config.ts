import { defineConfig } from "drizzle-kit";

// drizzle-kit only generates SQL files here. `wrangler d1 migrations apply` applies them.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/worker/db/schema.ts",
  out: "./migrations",
});
