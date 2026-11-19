// Writes .dev.vars for local development. It never changes an existing file.
// The dev bypass works only on a loopback host with ENVIRONMENT=development (docs/decisions.md D-13).
import { existsSync, writeFileSync } from "node:fs";

const path = new URL("../.dev.vars", import.meta.url);
if (existsSync(path)) {
  console.log(".dev.vars exists. No change.");
} else {
  writeFileSync(
    path,
    [
      "# Local development only. Do not copy these values to a deployed Worker.",
      "ENVIRONMENT=development",
      "DEV_AUTH_BYPASS=true",
      "DEV_USER_EMAIL=ada@example.com",
      "DEV_ALLOWED_ORIGINS=http://localhost:5173",
      "",
    ].join("\n"),
  );
  console.log("Wrote .dev.vars with the local sign-in bypass.");
}
