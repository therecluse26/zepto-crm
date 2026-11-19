import { expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const SHOT_DIR = join(import.meta.dirname, "..", "artifacts", "screenshots");

export type Theme = "light" | "dark";
export const THEMES: Theme[] = ["light", "dark"];

/** Sets the theme before the app loads, in the same way as the theme switch. */
export async function useTheme(page: Page, theme: Theme): Promise<void> {
  await page.addInitScript((value) => {
    try {
      localStorage.setItem("theme", value);
    } catch {
      // Storage is not available on about:blank.
    }
  }, theme);
}

/** Saves a screenshot for the design review: artifacts/screenshots/<project>/<name>-<theme>.png */
export async function shot(page: Page, project: string, name: string, theme: Theme): Promise<void> {
  const dir = join(SHOT_DIR, project);
  mkdirSync(dir, { recursive: true });
  // Wait for the web fonts, so that text has its final width.
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(dir, `${name}-${theme}.png`), animations: "disabled" });
}

export async function appReady(page: Page): Promise<void> {
  await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();
}
