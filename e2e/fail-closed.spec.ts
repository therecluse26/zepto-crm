import { expect, test } from "@playwright/test";
import { CLOSED_URL } from "../playwright.config";

// A deployment without Cloudflare Access settings serves the setup page and no data.
test.describe("fail closed", () => {
  test("the app shows the setup screen", async ({ page }) => {
    await page.goto(CLOSED_URL);
    await expect(page.getByRole("heading", { name: /Sign-in is not set up/ })).toBeVisible();
    await expect(page.getByText("ACCESS_TEAM_DOMAIN")).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
  });

  test("every data route answers 503", async ({ request }) => {
    for (const path of [
      "/api/me",
      "/api/users",
      "/api/people",
      "/ext/api/v1/people",
      "/ext/mcp",
      "/ext/lead/x",
    ]) {
      const get = await request.get(CLOSED_URL + path);
      expect(get.status(), path).toBe(503);
      const post = await request.post(CLOSED_URL + path, { data: {}, headers: { Origin: CLOSED_URL } });
      expect(post.status(), path).toBe(503);
    }
  });

  test("the dev header gives no access", async ({ request }) => {
    const response = await request.get(`${CLOSED_URL}/api/me`, {
      headers: { "X-Dev-User": "ada@example.com" },
    });
    expect(response.status()).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("access_not_configured");
  });
});
