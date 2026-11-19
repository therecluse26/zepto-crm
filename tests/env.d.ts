declare namespace Cloudflare {
  interface Env {
    // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- an ambient file has no imports
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
