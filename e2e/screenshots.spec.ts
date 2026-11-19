import { test, type Page } from "@playwright/test";
import { CLOSED_URL } from "../playwright.config";
import { appReady, shot, THEMES, useTheme } from "./support";

/** Opens the first record of a list page. */
async function openFirst(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await appReady(page);
  await page
    .locator("main a[href^='/people/'], main a[href^='/companies/'], main a[href^='/deals/']")
    .first()
    .click();
  await page.getByRole("region", { name: "Timeline" }).waitFor();
  await page.getByRole("region", { name: "Timeline" }).getByRole("list").waitFor();
}

// Captures every main screen in both themes. The project (desktop or phone) sets the width.
// The images are for a person to look at; the test fails only when a screen does not load.
for (const theme of THEMES) {
  test.describe(`screens, ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await useTheme(page, theme);
    });

    test("setup", async ({ page }, info) => {
      await page.goto(CLOSED_URL);
      await page.getByRole("heading", { name: /Sign-in is not set up/ }).waitFor();
      await shot(page, info.project.name, "setup", theme);
    });

    test("home", async ({ page }, info) => {
      await page.goto("/");
      await appReady(page);
      await page.getByRole("heading", { name: "Recent activity" }).waitFor();
      await page.locator("main li").first().waitFor();
      await shot(page, info.project.name, "home", theme);
    });

    for (const [name, path] of [
      ["people", "/people"],
      ["companies", "/companies"],
      ["deals-table", "/deals?view=table"],
    ] as const) {
      test(name, async ({ page }, info) => {
        await page.goto(path);
        await appReady(page);
        await page
          .locator("main a[href^='/people/'], main a[href^='/companies/'], main a[href^='/deals/']")
          .first()
          .waitFor();
        await shot(page, info.project.name, name, theme);
      });
    }

    test("deals board", async ({ page }, info) => {
      await page.goto("/deals");
      await appReady(page);
      await page.locator("main [aria-roledescription=deal]").first().waitFor();
      await shot(page, info.project.name, "deals-board", theme);
    });

    for (const [name, path] of [
      ["person", "/people"],
      ["company", "/companies"],
      ["deal", "/deals?view=table"],
    ] as const) {
      test(name, async ({ page }, info) => {
        await openFirst(page, path);
        await shot(page, info.project.name, name, theme);
      });
    }

    test("tasks", async ({ page }, info) => {
      await page.goto("/tasks?who=all");
      await appReady(page);
      await page.getByRole("checkbox").first().waitFor();
      await shot(page, info.project.name, "tasks", theme);
    });

    test("settings", async ({ page }, info) => {
      await page.goto("/settings/pipelines");
      await appReady(page);
      await page.getByRole("heading", { name: "Pipelines" }).waitFor();
      await shot(page, info.project.name, "settings-pipelines", theme);
      await page.goto("/settings/members");
      await page.getByRole("heading", { name: "Members" }).waitFor();
      await shot(page, info.project.name, "settings-members", theme);
      await page.goto("/settings/tags");
      await page.getByRole("list", { name: "Tags" }).waitFor();
      await shot(page, info.project.name, "settings-tags", theme);
      await page.goto("/settings/fields");
      await page.getByRole("list", { name: /^Custom fields for/ }).waitFor();
      await shot(page, info.project.name, "settings-fields", theme);
      await page.getByRole("button", { name: "Actions for Lead source" }).click();
      await page.getByRole("menuitem", { name: "Edit…" }).click();
      await page.getByRole("dialog", { name: "Edit the field" }).waitFor();
      await shot(page, info.project.name, "settings-field-dialog", theme);
    });

    test("views and filters", async ({ page }, info) => {
      await page.goto("/people");
      await appReady(page);
      await page
        .getByRole("group", { name: "Views" })
        .getByRole("button", { name: /^Referrals/ })
        .click();
      await page.locator("main a[href^='/people/']").first().waitFor();
      await page.waitForLoadState("networkidle");
      await shot(page, info.project.name, "people-view", theme);
      await page.getByRole("button", { name: /^Filter/ }).click();
      await page.getByRole("button", { name: "Add a condition" }).click();
      await page.getByRole("combobox", { name: "Field" }).last().selectOption({ label: "Tags" });
      await page.waitForTimeout(300);
      await shot(page, info.project.name, "filter-panel", theme);
      await page.keyboard.press("Escape");
      if (info.project.name === "desktop") {
        await page.getByRole("button", { name: "Columns" }).click();
        await page.getByRole("option").first().waitFor();
        await page.waitForTimeout(300);
        await shot(page, info.project.name, "columns", theme);
        await page.keyboard.press("Escape");
      }
      await page.goto("/companies");
      await page
        .getByRole("group", { name: "Views" })
        .getByRole("button", { name: /^Software/ })
        .click();
      await page.locator("main a[href^='/companies/']").first().waitFor();
      await page.waitForLoadState("networkidle");
      await shot(page, info.project.name, "companies-view", theme);
    });

    test("overlays", async ({ page }, info) => {
      await page.goto("/people");
      await appReady(page);
      await page.locator("main a[href^='/people/']").first().waitFor();
      await page.keyboard.press("Control+k");
      await page.getByPlaceholder(/Search people/).fill("no");
      await page.getByRole("option").first().waitFor();
      await page.waitForTimeout(400);
      await shot(page, info.project.name, "palette", theme);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: /New person/ }).click();
      await page.getByRole("dialog", { name: "New person" }).waitFor();
      await shot(page, info.project.name, "create-person", theme);
    });
  });
}
