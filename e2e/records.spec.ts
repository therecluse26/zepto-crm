import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { appReady, THEMES, useTheme } from "./support";

// The main flows of milestone 2. The tests run in order against one seeded database.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const person = { first: "Quinn", last: `Flow${stamp}`, email: `quinn.${stamp}@flow.example` };
const personName = `${person.first} ${person.last}`;
const dealName = `Flow deal ${stamp}`;

async function openDeal(page: Page): Promise<void> {
  await page.goto("/deals?view=table&sort=createdAt&dir=desc");
  await appReady(page);
  await page.getByRole("link", { name: dealName }).click();
  await expect(page.getByRole("heading", { name: dealName })).toBeVisible();
}

test("create a person and a deal", async ({ page }) => {
  await page.goto("/people");
  await appReady(page);
  await page.locator("main a[href^='/people/']").first().waitFor();

  // `c` opens the create dialog of the open section.
  await page.keyboard.press("c");
  const dialog = page.getByRole("dialog", { name: "New person" });
  await dialog.getByLabel("First name").fill(person.first);
  await dialog.getByLabel("Last name").fill(person.last);
  await dialog.getByLabel("Email").fill(person.email);
  await dialog.getByLabel("Job title").fill("Buyer");
  await dialog.getByRole("button", { name: "Create person" }).click();
  await expect(dialog).toBeHidden();

  const toast = page.getByRole("status").filter({ hasText: `Created ${personName}` });
  await toast.getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("heading", { name: personName })).toBeVisible();
  await expect(page.getByText("created this person")).toBeVisible();

  // A second person with the same email is refused, with a link to the first person.
  await page.keyboard.press("c");
  await dialog.getByLabel("First name").fill("Copy");
  await dialog.getByLabel("Email").fill(person.email);
  await dialog.getByRole("button", { name: "Create person" }).click();
  await expect(dialog.getByText("A person with this email exists already.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // A deal that starts from the person links to the person.
  await page.getByRole("button", { name: "New deal" }).click();
  const dealDialog = page.getByRole("dialog", { name: "New deal" });
  await dealDialog.getByLabel("Name").fill(dealName);
  await dealDialog.getByLabel(/^Value/).fill("12,500");
  await dealDialog.getByRole("button", { name: "Create deal" }).click();
  await expect(dealDialog).toBeHidden();

  const details = page.getByRole("complementary", { name: "Details" });
  await details.getByRole("link", { name: dealName }).click();
  await expect(page.getByRole("heading", { name: dealName })).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Details" }).getByRole("link", { name: personName }),
  ).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Details" }).getByText("$12,500")).toBeVisible();
});

test("move the deal across stages", async ({ page }) => {
  await openDeal(page);
  const stages = page.getByRole("list", { name: "Stage" });
  await expect(stages.getByRole("button", { name: "Lead" })).toHaveAttribute("aria-current", "step");

  // 1. From the deal page.
  await stages.getByRole("button", { name: "Qualified" }).click();
  await expect(stages.getByRole("button", { name: "Qualified" })).toHaveAttribute("aria-current", "step");
  await expect(page.getByText(/moved the deal from Lead to Qualified/)).toBeVisible();

  // 2. On the board, with the keyboard.
  await page.goto("/deals");
  await appReady(page);
  const card = page.getByRole("button", { name: dealName });
  await expect(
    page.getByRole("region", { name: /^Qualified,/ }).getByRole("button", { name: dealName }),
  ).toBeVisible();
  // The drag library reads the keys after its own timer. A person is slower than this test.
  await card.focus();
  await page.keyboard.press("Space");
  await expect(page.getByText(/ is over Qualified\.$/)).toBeAttached();
  await page.waitForTimeout(150);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText(/ is over Proposal\.$/)).toBeAttached();
  await page.waitForTimeout(150);
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("region", { name: /^Proposal,/ }).getByRole("button", { name: dealName }),
  ).toBeVisible();

  // 3. On the board, with the mouse.
  const from = await card.boundingBox();
  const target = await page.getByRole("region", { name: /^Negotiation,/ }).boundingBox();
  if (!from || !target) throw new Error("The board did not render");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2 + 5, { steps: 4 });
  await page.mouse.move(target.x + target.width / 2, target.y + 120, { steps: 12 });
  await page.mouse.move(target.x + target.width / 2, target.y + 124, { steps: 2 });
  await page.mouse.up();
  await expect(
    page.getByRole("region", { name: /^Negotiation,/ }).getByRole("button", { name: dealName }),
  ).toBeVisible();

  // The server has the result of the two moves.
  await page.reload();
  await appReady(page);
  await expect(
    page.getByRole("region", { name: /^Negotiation,/ }).getByRole("button", { name: dealName }),
  ).toBeVisible();

  // 4. The outcome.
  await openDeal(page);
  await expect(page.getByText(/moved the deal from Proposal to Negotiation/)).toBeVisible();
  await page.getByRole("button", { name: "Won", exact: true }).click();
  await expect(page.getByText(/won the deal/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Open again" })).toBeVisible();
});

test("edit a field, add a note and complete a task", async ({ page }) => {
  await page.goto("/people?sort=createdAt&dir=desc");
  await appReady(page);
  await page.getByRole("link", { name: personName }).click();
  await expect(page.getByRole("heading", { name: personName })).toBeVisible();

  // Inline edit: the value changes at once and is there after a reload.
  await page.getByRole("button", { name: /^Job title:/ }).click();
  await page.getByRole("textbox", { name: "Job title" }).fill("Head of Buying");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Job title:/ })).toContainText("Head of Buying");
  await expect(page.getByText(/changed Job title/i)).toBeVisible();

  const timeline = page.getByRole("region", { name: "Timeline" });
  await timeline.getByRole("textbox", { name: "Note" }).fill("Met at the trade fair.");
  await page.keyboard.press("Control+Enter");
  await expect(timeline.getByText("Met at the trade fair.")).toBeVisible();

  await page.getByRole("textbox", { name: "New task", exact: true }).fill("Send the price list");
  await page.keyboard.press("Enter");
  const done = page.getByRole("checkbox", { name: /Send the price list/ });
  await expect(done).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: /^Job title:/ })).toContainText("Head of Buying");
  await expect(timeline.getByText("Met at the trade fair.")).toBeVisible();
  await done.click();
  await expect(done).toBeChecked();

  // The task shows in the list of finished tasks.
  await page.goto("/tasks?status=done");
  await expect(page.getByText("Send the price list")).toBeVisible();
});

test("a deleted task can be undone, and is deleted when the message goes away", async ({ page }) => {
  const title = `Undo check ${stamp}`;
  await page.goto("/tasks");
  await appReady(page);
  await page.getByRole("textbox", { name: "New task", exact: true }).fill(title);
  await page.keyboard.press("Enter");
  const task = page.getByRole("checkbox", { name: `Done: ${title}` });
  await expect(task).toBeVisible();

  const remove = async () => {
    await page.getByRole("button", { name: `Actions for the task ${title}` }).click();
    await page.getByRole("menuitem", { name: "Delete task" }).click();
    await expect(task).toBeHidden();
    return page.getByRole("status").filter({ hasText: `Deleted the task “${title}”` });
  };

  // Undo: the task comes back and is still there after a reload.
  await (await remove()).getByRole("button", { name: "Undo" }).click();
  await expect(task).toBeVisible();
  await page.reload();
  await expect(task).toBeVisible();

  // Closing the message deletes the task on the server.
  const deleted = page.waitForResponse(
    (r) => r.request().method() === "DELETE" && r.url().includes("/api/tasks/"),
  );
  await (await remove()).getByRole("button", { name: "Dismiss" }).click();
  expect((await deleted).ok()).toBe(true);
  await page.reload();
  await appReady(page);
  await expect(page.getByRole("textbox", { name: "New task", exact: true })).toBeVisible();
  await expect(task).toBeHidden();
});

test("a group of tasks can be closed, and stays closed after a reload", async ({ page }) => {
  const title = `Group check ${stamp}`;
  await page.goto("/tasks");
  await appReady(page);
  await page.getByRole("textbox", { name: "New task", exact: true }).fill(title);
  await page.keyboard.press("Enter");
  const task = page.getByRole("checkbox", { name: `Done: ${title}` });
  await expect(task).toBeVisible();

  const group = page.getByRole("button", { name: /^No due date/ });
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(task).toBeHidden();

  await page.reload();
  await appReady(page);
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(task).toBeHidden();

  await group.click();
  await expect(task).toBeVisible();
});

test("the keyboard moves through a table and the command palette", async ({ page }) => {
  await page.goto("/companies");
  await appReady(page);
  const first = page.locator("main a[href^='/companies/']").first();
  await first.waitFor();
  const name = (await first.textContent()) ?? "";
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();

  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect(page).toHaveURL(/\/tasks$/);

  // "g m" opens the inbox. The record page uses "e" alone, so the inbox has another key.
  await page.keyboard.press("g");
  await page.keyboard.press("m");
  await expect(page).toHaveURL(/\/inbox$/);

  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("go to deals");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/deals$/);

  // The palette finds the person from the first test.
  await page.keyboard.press("/");
  await page.getByRole("combobox").fill(person.last);
  await page.getByRole("option", { name: new RegExp(personName) }).click();
  await expect(page.getByRole("heading", { name: personName })).toBeVisible();
});

const SCREENS: [string, string][] = [
  ["home", "/"],
  ["people", "/people"],
  ["companies", "/companies"],
  ["deals board", "/deals"],
  ["deals table", "/deals?view=table"],
  ["tasks", "/tasks?who=all"],
  ["pipelines", "/settings/pipelines"],
  ["custom fields", "/settings/fields"],
  ["tags", "/settings/tags"],
  ["members", "/settings/members"],
];

for (const theme of THEMES) {
  test(`the main screens have no WCAG AA defect that axe can find, ${theme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await useTheme(page, theme);
    const all: string[] = [];
    const check = async (label: string) => {
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      const found = result.violations.map(
        (v) =>
          `${label}: ${v.id} — ${v.nodes[0]?.target.join(" ") ?? ""} — ${v.nodes[0]?.failureSummary ?? ""}`,
      );
      all.push(...found);
    };
    for (const [label, path] of SCREENS) {
      await page.goto(path);
      await appReady(page);
      await page.waitForLoadState("networkidle");
      await check(label);
    }
    // A record page, the create dialog and the palette.
    await page.goto("/deals?view=table");
    await page.locator("main a[href^='/deals/']").first().click();
    await page.getByRole("region", { name: "Timeline" }).getByRole("list").waitFor();
    await check("deal");
    await page.goto("/people");
    await page.locator("main a[href^='/people/']").first().click();
    await page.getByRole("region", { name: "Timeline" }).getByRole("list").waitFor();
    await check("person");
    await page.keyboard.press("c");
    await page.getByRole("dialog", { name: "New person" }).waitFor();
    // The dialog fades in. A check during the fade reads colours that are not final.
    await page.waitForTimeout(300);
    await check("create dialog");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("new");
    await page.waitForTimeout(300);
    await check("palette");
    await page.keyboard.press("Escape");
    // A saved view with the filter panel, then the column list.
    await page.goto("/people");
    await page
      .getByRole("group", { name: "Views" })
      .getByRole("button", { name: /^Referrals/ })
      .click();
    await page.getByRole("button", { name: /^Filter/ }).click();
    await page.getByRole("button", { name: "Add a condition" }).click();
    await page.waitForTimeout(300);
    await check("filter panel");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Columns" }).click();
    await page.waitForTimeout(300);
    await check("columns");
    await page.keyboard.press("Escape");
    await page.goto("/settings/tags");
    await page.getByRole("button", { name: "New tag" }).click();
    await page.waitForTimeout(300);
    await check("tag dialog");
    expect(all).toEqual([]);
  });
}
