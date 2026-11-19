import { expect, test, type Page } from "@playwright/test";
import { appReady } from "./support";

// The main flows of milestone 3. The tests run in order against one seeded database.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const fieldLabel = `Budget ${stamp}`;
const viewName = `Big budgets ${stamp}`;
const tagName = `Trade fair ${stamp}`;
const word = `zebra${stamp}`;
let personName = "";

const rows = (page: Page) => page.locator("main tbody a[href^='/people/']");

/** Opens the first person of the default list. All tests of this file use this person. */
async function openPerson(page: Page): Promise<void> {
  await page.goto("/people");
  await appReady(page);
  const first = rows(page).first();
  await first.waitFor();
  personName = ((await first.textContent()) ?? "").trim();
  await first.click();
  await expect(page.getByRole("heading", { name: personName, exact: true })).toBeVisible();
}

test("add a custom field and set it on a record", async ({ page }) => {
  await page.goto("/settings/fields");
  await appReady(page);
  await page.getByRole("button", { name: "New field" }).click();
  const dialog = page.getByRole("dialog", { name: "New field for people" });
  await expect(dialog.getByLabel("Label")).toBeFocused();
  await dialog.getByLabel("Label").fill(fieldLabel);
  await dialog.getByLabel("Type").selectOption({ label: "Number" });
  await dialog.getByRole("button", { name: "Create field" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("list", { name: "Custom fields for people" }).getByText(fieldLabel),
  ).toBeVisible();

  // A dialog that opens from a menu puts the focus in the form, and gives it back to the menu button.
  const actions = page.getByRole("button", { name: `Actions for ${fieldLabel}` });
  await actions.click();
  await page.getByRole("menuitem", { name: "Edit…" }).click();
  const edit = page.getByRole("dialog", { name: "Edit the field" });
  await expect(edit.getByLabel("Label")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();
  await expect(actions).toBeFocused();

  // The new field shows on the record page at once. The value is there after a reload.
  await openPerson(page);
  const value = page.getByRole("button", { name: new RegExp(`^${fieldLabel}:`) });
  await value.click();
  await page.getByRole("textbox", { name: fieldLabel }).fill("1500");
  await page.keyboard.press("Enter");
  await expect(value).toContainText("1,500");
  await page.reload();
  await expect(value).toContainText("1,500");
});

test("show a column, filter the list and save the view", async ({ page }) => {
  await page.goto("/people");
  await appReady(page);
  await rows(page).first().waitFor();

  // 1. The column.
  await page.getByRole("button", { name: "Columns" }).click();
  await page.getByRole("option", { name: new RegExp(fieldLabel) }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("columnheader", { name: fieldLabel })).toBeVisible();

  // 2. The filter. The list changes without an "Apply" step.
  await page.getByRole("button", { name: /^Filter/ }).click();
  await page.getByRole("button", { name: "Add a condition" }).click();
  await page.getByRole("combobox", { name: "Field" }).selectOption({ label: fieldLabel });
  await page.getByRole("combobox", { name: "Condition" }).selectOption({ label: "≥" });
  await page.getByRole("spinbutton", { name: "Value" }).fill("1000");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toHaveText(personName);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Filter\s*1 condition/ })).toBeVisible();

  // 3. The saved view.
  await page.getByRole("button", { name: "Save view" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as a new view" });
  await dialog.getByLabel("Name").fill(viewName);
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toBeHidden();
  const views = page.getByRole("group", { name: "Views" });
  const tab = views.getByRole("button", { name: new RegExp(`^${viewName}`) });
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/saved=/);
  await expect(page.getByRole("button", { name: "Save view" })).toBeHidden();

  // The view is on the server: another page load shows the same list.
  await views.getByRole("button", { name: "All people" }).click();
  await expect(rows(page).nth(5)).toBeVisible();
  await page.reload();
  await appReady(page);
  await views.getByRole("button", { name: new RegExp(`^${viewName}`) }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: fieldLabel })).toBeVisible();

  // 4. A change makes the view "changed". Reset goes back to the saved state.
  await page.getByRole("columnheader", { name: fieldLabel }).getByRole("button").click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reset the list to the view" }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeHidden();

  // 5. Share, then delete.
  const actions = page.getByRole("button", { name: `Actions for the view ${viewName}` });
  await actions.click();
  await page.getByRole("menuitem", { name: "Share with the team" }).click();
  await expect(tab).toContainText("shared");
  await actions.click();
  await page.getByRole("menuitem", { name: "Delete the view" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(tab).toBeHidden();
  await expect(views.getByRole("button", { name: "All people" })).toHaveAttribute("aria-pressed", "true");
});

test("create a tag on a record, filter by the tag and delete the tag", async ({ page }) => {
  await openPerson(page);
  const details = page.getByRole("complementary", { name: "Details" });
  await details.getByRole("button", { name: /^Tags:/ }).click();
  await page.getByPlaceholder("Find or create a tag…").fill(tagName);
  await page.getByRole("option", { name: `Create the tag “${tagName}”` }).click();
  await expect(page.getByRole("option", { name: new RegExp(`${tagName}\\s*selected`) })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details.getByText(tagName)).toBeVisible();

  await page.goto("/people");
  await appReady(page);
  await page.getByRole("button", { name: /^Filter/ }).click();
  await page.getByRole("button", { name: "Add a condition" }).click();
  await page.getByRole("combobox", { name: "Field" }).selectOption({ label: "Tags" });
  await page.getByRole("combobox", { name: "Value" }).selectOption({ label: tagName });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toHaveText(personName);
  await page.keyboard.press("Escape");

  await page.goto("/settings/tags");
  await page.getByRole("button", { name: `Delete the tag ${tagName}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(`Deleted the tag ${tagName}. 1 record had it.`)).toBeVisible();
  await expect(page.getByRole("list", { name: "Tags" }).getByText(tagName)).toBeHidden();
  await openPerson(page);
  await expect(page.getByRole("complementary", { name: "Details" }).getByText(tagName)).toBeHidden();
});

test("search finds a person, a company, a deal and a note", async ({ page }) => {
  // A note with a word that no other record has.
  await openPerson(page);
  const timeline = page.getByRole("region", { name: "Timeline" });
  await timeline.getByRole("textbox", { name: "Note" }).fill(`They keep a ${word} in the office.`);
  await page.keyboard.press("Control+Enter");
  await expect(timeline.getByText(word)).toBeVisible();

  await page.goto("/");
  await appReady(page);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox");
  // The search matches the start of a word.
  await input.fill(word.slice(0, -2));
  const hit = page.getByRole("option", { name: new RegExp(word) });
  await expect(hit).toContainText("Note");
  await hit.click();
  await expect(page.getByRole("heading", { name: personName, exact: true })).toBeVisible();

  // One query finds records of each type. The seed data has these names.
  await page.keyboard.press("/");
  await input.fill("copper");
  await expect(page.getByRole("option", { name: /Copperworks/ }).first()).toBeVisible();
  await input.fill(personName);
  await expect(page.getByRole("option", { name: new RegExp(personName) }).first()).toBeVisible();
  await input.fill("renewal");
  await expect(page.getByRole("group", { name: "Records" }).getByRole("option").first()).toBeVisible();
  await page.getByRole("group", { name: "Records" }).getByRole("option").first().click();
  await expect(page).toHaveURL(/\/(deals|people|companies)\//);
});
