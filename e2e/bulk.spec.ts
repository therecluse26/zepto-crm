import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { appReady, THEMES, useTheme } from "./support";

// The main flows of milestone 4. The tests run in order against one seeded database.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const ROWS = 450;
const twin = `Dana Twin${stamp}`;

/** 450 rows: three batches. Line 4 has an email that is not valid. Lines 2 and 3 are one person twice. */
function peopleCsv(): string {
  const lines = ["First Name,Last Name,Email,Company,Job Title,Tags"];
  lines.push(`Dana,Twin${stamp},dana.one.${stamp}@import.example,"Twin & Sons, Inc.",Buyer,imported`);
  lines.push(
    `Dana,Twin${stamp},dana.two.${stamp}@import.example,"Twin & Sons, Inc.",Head of Buying,imported`,
  );
  lines.push(`Bad,Email${stamp},not-an-email,,,`);
  for (let i = 3; i < ROWS; i++) {
    lines.push(
      `Imp${i},Row${stamp},imp${i}.${stamp}@import.example,Import Co ${i % 7},Engineer,"imported, batch ${stamp}"`,
    );
  }
  return lines.join("\r\n");
}

async function chooseFile(page: Page, name: string, text: string): Promise<void> {
  await page
    .locator("input[type=file]")
    .setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
}

test("import a CSV", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/people");
  await appReady(page);
  await page.getByRole("button", { name: "Import and export" }).click();
  await page.getByRole("menuitem", { name: "Import people from a CSV file" }).click();
  await expect(page).toHaveURL(/\/import\?entity=person/);

  await chooseFile(page, `people-${stamp}.csv`, peopleCsv());
  await expect(page.getByRole("heading", { name: "Match the columns to fields" })).toBeVisible();
  // The app matches the columns by their titles.
  await expect(page.getByLabel("Field for the column First Name")).toHaveValue("firstName");
  await expect(page.getByLabel("Field for the column Email")).toHaveValue("email");
  await expect(page.getByLabel("Field for the column Company")).toHaveValue("company");
  await expect(page.getByLabel("Field for the column Job Title")).toHaveValue("title");
  await expect(page.getByLabel("Field for the column Tags")).toHaveValue("tags");

  // The preview shows what the import does, and writes nothing.
  const preview = page.getByRole("table", { name: /first rows of the file/ });
  await expect(preview.getByRole("row").filter({ hasText: twin }).first()).toContainText("Create");
  await expect(preview.getByRole("row").filter({ hasText: `Bad Email${stamp}` })).toContainText("Error");

  await page.getByRole("button", { name: `Import ${ROWS} rows` }).click();
  await expect(page.getByRole("heading", { name: "The import is complete" })).toBeVisible({
    timeout: 60_000,
  });
  const count = (label: string) => page.locator("dl > div").filter({ hasText: label }).locator("dd");
  await expect(count("Created")).toHaveText(String(ROWS - 1));
  await expect(count("Errors")).toHaveText("1");
  await expect(page.getByText("Line 4", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Show the people" }).click();
  await expect(page.getByRole("link", { name: `Imp${ROWS - 1} Row${stamp}` })).toBeVisible();

  // The same file again: every person exists already.
  await page.goto("/import?entity=person");
  await appReady(page);
  await expect(page.getByText(`people-${stamp}.csv`)).toBeVisible();
  await chooseFile(page, `people-${stamp}.csv`, peopleCsv());
  await expect(preview.getByRole("row").filter({ hasText: twin }).first()).toContainText("Skip");
});

test("export a view to a CSV file", async ({ page }) => {
  await page.goto(
    `/people?filter=${encodeURIComponent(JSON.stringify({ and: [{ field: "email", op: "contains", value: `${stamp}@import.example` }] }))}`,
  );
  await appReady(page);
  await page.locator("main a[href^='/people/']").first().waitFor();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Import and export" }).click();
  await page.getByRole("menuitem", { name: "Export this view to a CSV file" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^people-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = await readFile(await file.path(), "utf8");
  // The file starts with a byte order mark, so that Excel reads it as UTF-8.
  expect(text.charCodeAt(0)).toBe(0xfeff);
  const lines = text.slice(1).trim().split("\r\n");
  expect(lines[0]).toBe("Name,Email,Company,Job title,Phone,Owner,Tags,Created");
  expect(lines).toHaveLength(ROWS);
  // Names in place of IDs, and quotes around a value with a comma.
  expect(text).toContain(`${twin},dana.one.${stamp}@import.example,"Twin & Sons, Inc.",Buyer,`);
  await expect(page.getByRole("status").filter({ hasText: `Exported ${ROWS - 1} people` })).toBeVisible();
});

test("merge two duplicates", async ({ page }) => {
  await page.goto("/people?sort=createdAt&dir=asc");
  await appReady(page);
  await page.keyboard.press("/");
  await page.getByRole("combobox").fill(twin);
  await page
    .getByRole("option", { name: new RegExp(twin) })
    .first()
    .click();
  await expect(page.getByRole("heading", { name: twin })).toBeVisible();
  const details = page.getByRole("complementary", { name: "Details" });
  const kept = (await details.getByRole("button", { name: /^Email:/ }).textContent()) ?? "";
  const other = kept.includes("dana.one") ? "dana.two" : "dana.one";
  await page
    .getByRole("region", { name: "Timeline" })
    .getByRole("textbox", { name: "Note" })
    .fill("Note on the kept record.");
  await page.keyboard.press("Control+Enter");

  await page.getByRole("button", { name: "Actions for this person" }).click();
  await page.getByRole("menuitem", { name: "Merge with a duplicate" }).click();
  const dialog = page.getByRole("dialog", { name: `Merge ${twin} with a duplicate` });
  await dialog.getByPlaceholder("Find a person…").fill(twin);
  await dialog.getByRole("option", { name: new RegExp(twin) }).click();
  // The two records have different emails and job titles. The user takes the other email.
  await dialog
    .getByRole("group", { name: "Email" })
    .getByRole("radio", { name: new RegExp(other) })
    .check();
  await expect(dialog.getByRole("group", { name: "Job title" })).toBeVisible();
  await dialog.getByRole("button", { name: "Merge the two people" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: `Merged ${twin} into ${twin}` })).toBeVisible();

  await expect(details.getByRole("button", { name: /^Email:/ })).toContainText(other);
  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline.getByText(`Merged with ${twin}`)).toBeVisible();
  await expect(timeline.getByText("Note on the kept record.")).toBeVisible();

  // One person with this name is left.
  await page.keyboard.press("/");
  await page.getByRole("combobox").fill(twin);
  await expect(page.getByRole("option", { name: new RegExp(twin) })).toHaveCount(1);
});

test("the dashboard shows the pipeline, the closed deals and the activity", async ({ page }) => {
  await page.goto("/dashboard");
  await appReady(page);
  await expect(page.getByRole("heading", { name: "Open pipeline by stage" })).toBeVisible();
  await expect(page.getByText("Win rate")).toBeVisible();
  const columns = page.getByRole("button", { name: /won, .* lost,/ });
  await columns.first().waitFor();
  await page.locator("button[tabindex='0'][aria-label*=' won, ']").first().focus();
  await expect(page.getByRole("status").filter({ hasText: /Won ·/ })).toBeVisible();

  await page.getByRole("group", { name: "Show as" }).getByRole("button", { name: "Table" }).click();
  await expect(page.getByRole("table", { name: "Deals won and lost in the period" })).toBeVisible();
  await page.getByRole("group", { name: "Period" }).getByRole("button", { name: "12 months" }).click();
  await expect(page.getByRole("columnheader", { name: "Month" })).toBeVisible();
  await expect(page.getByRole("table", { name: /for each member/ }).getByRole("row")).not.toHaveCount(1);
});

for (const theme of THEMES) {
  test(`the screens of milestone 4 have no WCAG AA defect that axe can find, ${theme}`, async ({ page }) => {
    test.setTimeout(60_000);
    await useTheme(page, theme);
    const all: string[] = [];
    const check = async (label: string) => {
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      all.push(
        ...result.violations.map(
          (v) =>
            `${label}: ${v.id} — ${v.nodes[0]?.target.join(" ") ?? ""} — ${v.nodes[0]?.failureSummary ?? ""}`,
        ),
      );
    };
    await page.goto("/dashboard");
    await appReady(page);
    await page.getByRole("heading", { name: "Activity by member" }).waitFor();
    await page.waitForLoadState("networkidle");
    await check("dashboard");
    await page.getByRole("group", { name: "Show as" }).getByRole("button", { name: "Table" }).click();
    await check("dashboard table");

    await page.goto("/import?entity=person");
    await appReady(page);
    await page.waitForLoadState("networkidle");
    await check("import file");
    await chooseFile(page, `people-${stamp}.csv`, peopleCsv());
    await page.getByRole("table", { name: /first rows of the file/ }).waitFor();
    await check("import columns");

    await page.goto("/people");
    await page.locator("main a[href^='/people/']").first().click();
    await page.getByRole("region", { name: "Timeline" }).getByRole("list").waitFor();
    await page.getByRole("button", { name: "Actions for this person" }).click();
    await page.getByRole("menuitem", { name: "Merge with a duplicate" }).click();
    const dialog = page.getByRole("dialog");
    // The search box starts with the name of the open person. Without text, the list shows the first people.
    await dialog.getByPlaceholder("Find a person…").fill("");
    await dialog.getByRole("option").first().waitFor();
    await page.waitForTimeout(300);
    await check("merge picker");
    await dialog.getByRole("option").first().click();
    await dialog.getByRole("button", { name: "Merge the two people" }).waitFor();
    await page.waitForTimeout(300);
    await check("merge form");
    expect(all).toEqual([]);
  });
}
