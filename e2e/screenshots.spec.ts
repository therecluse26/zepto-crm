import { test } from "@playwright/test";
import { CLOSED_URL } from "../playwright.config";
import { appReady, shot, THEMES, useTheme } from "./support";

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
      await shot(page, info.project.name, "home", theme);
    });
  });
}
