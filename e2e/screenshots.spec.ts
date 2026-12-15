import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { APP_URL, CLOSED_URL } from "../playwright.config";
import { appReady, INBOX_ADDRESS, rawEmail, sendEmail, shot, THEMES, useTheme } from "./support";

/**
 * Makes the data that the integration screens show. Each step does nothing when the data is there,
 * so each theme and each project can call it.
 */
async function integrationData(request: APIRequestContext): Promise<string> {
  const headers = { Origin: APP_URL };
  const people = (await (await request.get("/api/people?limit=1")).json()) as {
    items: { id: string; name: string; email: string }[];
  };
  const person = people.items[0];
  if (!person) throw new Error("The seed has no people");
  await sendEmail(
    request,
    APP_URL,
    rawEmail({
      to: `${person.name} <${person.email}>`,
      subject: "Renewal offer for next year",
      messageId: "shot-html@mail.example",
      text: "Hello,\n\nHere is the renewal offer.",
      html:
        "<p>Hello,</p><p>Here is the <b>renewal offer</b> for next year:</p>" +
        "<ul><li>Team plan, 25 seats</li><li>Price as in <a href='https://example.com/offer'>the offer</a></li></ul>" +
        "<blockquote>Can you send it before Friday?</blockquote><p>Best regards,<br>Ada</p>",
    }),
  );
  await sendEmail(
    request,
    APP_URL,
    rawEmail({
      to: "Priya Raman <priya.raman@newprospect.example>, Tom Becker <tom@newprospect.example>",
      subject: "Thank you for the call today",
      messageId: "shot-unmatched@mail.example",
      text: "Hi Priya, hi Tom,\n\nThank you for your time today. I send the proposal on Monday.\n\nAda",
    }),
  );
  const list = async (path: string) =>
    ((await (await request.get(`/api/${path}`)).json()) as { items: { name?: string; url?: string }[] })
      .items;
  if (!(await list("lead-forms")).some((form) => form.name === "Contact page")) {
    await request.post("/api/lead-forms", { data: { name: "Contact page" }, headers });
  }
  if (!(await list("inbound-hooks")).some((hook) => hook.name === "Cal.com bookings")) {
    await request.post("/api/inbound-hooks", {
      data: { name: "Cal.com bookings", adapter: "calcom" },
      headers,
    });
  }
  if (!(await list("webhooks")).some((hook) => hook.url === "http://localhost:9/hooks/crm")) {
    await request.post("/api/webhooks", {
      data: { url: "http://localhost:9/hooks/crm", events: ["deal.won", "deal.lost"] },
      headers,
    });
  }
  return person.id;
}

/** Two customer conversations for the inbox screens. A repeated message is a duplicate and changes nothing. */
async function inboxData(request: APIRequestContext): Promise<void> {
  const mails = [
    ["Lena Park <lena@harbor.example>", "Question about the team plan", "shot-inbox-1@harbor.example",
      "Hello,\n\nWe are a team of 25. Is there a discount for a yearly plan?\n\nThanks,\nLena"],
    ["Omar Haddad <omar@quarry.example>", "Invoice for November", "shot-inbox-2@quarry.example",
      "Hi,\n\nCan you send the invoice for November again? I cannot find it.\n\nOmar"],
  ] as const; // prettier-ignore
  for (const [from, subject, id, text] of mails) {
    const raw = [`From: ${from}`, `To: ${INBOX_ADDRESS}`, `Subject: ${subject}`, `Message-ID: <${id}>`,
      "Content-Type: text/plain; charset=utf-8", "", text, ""].join("\r\n"); // prettier-ignore
    const address = /<(.+)>/.exec(from)?.[1] ?? "";
    await sendEmail(request, APP_URL, raw, { from: address, to: INBOX_ADDRESS });
  }
}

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

    test("inbox", async ({ page, request }, info) => {
      await inboxData(request);
      await page.goto("/inbox");
      await appReady(page);
      await page.getByRole("list", { name: "Conversations" }).getByRole("link").first().waitFor();
      await shot(page, info.project.name, "inbox", theme);
      await page
        .getByRole("list", { name: "Conversations" })
        .getByRole("link", { name: /Lena Park/ })
        .click();
      await page.getByRole("list", { name: "Messages" }).getByRole("listitem").first().waitFor();
      await shot(page, info.project.name, "inbox-conversation", theme);
    });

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

    test("dashboard", async ({ page }, info) => {
      await page.goto("/dashboard");
      await appReady(page);
      await page.getByRole("heading", { name: "Activity by member" }).waitFor();
      await page.waitForLoadState("networkidle");
      await shot(page, info.project.name, "dashboard", theme);
      await page.locator('button[tabindex="0"][aria-label*=" won, "]').nth(2).focus();
      await page.getByRole("status").filter({ hasText: /Won ·/ }).waitFor();
      await shot(page, info.project.name, "dashboard-tooltip", theme);
      await page.getByRole("heading", { name: "Activity by member" }).scrollIntoViewIfNeeded();
      await page.getByRole("table", { name: /for each member/ }).scrollIntoViewIfNeeded();
      await shot(page, info.project.name, "dashboard-activity", theme);
    });

    test("import and merge", async ({ page }, info) => {
      await page.goto("/import?entity=person");
      await appReady(page);
      await page.waitForLoadState("networkidle");
      await shot(page, info.project.name, "import-file", theme);
      const csv = [
        "Full name,Email address,Organisation,Role,Mobile,Labels,Notes",
        "Ada Shot,ada.shot@shots.example,Shots Ltd,Founder,+1 555 0100,customer,Met in Lisbon",
        "Ben Shot,ben.shot@shots.example,Shots Ltd,Engineer,+1 555 0101,customer,",
        "Cy Shot,not-an-email,Shots Ltd,Designer,,,",
        'Di Shot,di.shot@shots.example,Other Co,Buyer,+1 555 0103,"lead, referral",',
      ].join("\n");
      await page
        .locator("input[type=file]")
        .setInputFiles({ name: "contacts.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
      await page.getByRole("table", { name: /first rows of the file/ }).waitFor();
      await shot(page, info.project.name, "import-columns", theme);
      await page.getByRole("table", { name: /first rows of the file/ }).scrollIntoViewIfNeeded();
      await page.getByRole("button", { name: /^Import 4 rows/ }).scrollIntoViewIfNeeded();
      await shot(page, info.project.name, "import-preview", theme);
      await page.getByRole("button", { name: /^Import 4 rows/ }).click();
      await page.getByRole("heading", { name: "The import is complete" }).waitFor();
      await shot(page, info.project.name, "import-done", theme);

      await openFirst(page, "/people");
      await page.getByRole("button", { name: "Actions for this person" }).click();
      await page.getByRole("menuitem", { name: "Merge with a duplicate" }).click();
      const dialog = page.getByRole("dialog");
      // The search box starts with the name of the open person. Without text, the list shows the first people.
      await dialog.getByPlaceholder("Find a person…").fill("");
      await dialog.getByRole("option").first().waitFor();
      await page.waitForTimeout(300);
      await shot(page, info.project.name, "merge-picker", theme);
      await dialog.getByRole("option").first().click();
      await dialog.getByRole("button", { name: "Merge the two people" }).waitFor();
      await page.waitForTimeout(300);
      await shot(page, info.project.name, "merge-form", theme);
    });

    test("integrations", async ({ page, request }, info) => {
      const personId = await integrationData(request);
      await page.goto("/emails/unmatched");
      await appReady(page);
      await page.getByRole("list", { name: "Unmatched email" }).getByRole("listitem").first().waitFor();
      await shot(page, info.project.name, "unmatched-email", theme);

      await page.goto(`/people/${personId}`);
      const entry = page
        .getByRole("region", { name: "Timeline" })
        .getByRole("listitem")
        .filter({ hasText: "Renewal offer for next year" });
      await entry.getByRole("button", { name: "Show the formatting" }).click();
      await entry.locator(".email-html").waitFor();
      await entry.scrollIntoViewIfNeeded();
      await shot(page, info.project.name, "person-email", theme);

      await page.goto("/settings/email");
      await page.getByRole("heading", { name: "Setup" }).waitFor();
      await shot(page, info.project.name, "settings-email", theme);
      await page
        .getByRole("heading", { name: "Inbox" })
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
      await shot(page, info.project.name, "settings-email-inbox", theme);

      await page.goto("/settings/lead-forms");
      await page.getByRole("list", { name: "Lead forms" }).waitFor();
      await shot(page, info.project.name, "settings-lead-forms", theme);
      await page.getByRole("button", { name: "Show the HTML of Contact page" }).click();
      await page.getByRole("dialog").waitFor();
      await shot(page, info.project.name, "settings-lead-form-html", theme);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "New lead form" }).click();
      await page.getByRole("dialog", { name: "New lead form" }).waitFor();
      await shot(page, info.project.name, "settings-lead-form-dialog", theme);

      await page.goto("/settings/webhooks");
      await page.getByRole("list", { name: "Inbound webhooks" }).waitFor();
      await page.getByRole("list", { name: "Outbound webhooks" }).waitFor();
      await shot(page, info.project.name, "settings-webhooks", theme);
      await page.getByRole("button", { name: "New outbound webhook" }).click();
      await page.getByRole("dialog").getByLabel("Only these events").check();
      await shot(page, info.project.name, "settings-webhook-dialog", theme);
    });

    test("api tokens", async ({ page, request }, info) => {
      // Two tokens for the list. A second run finds them and makes no more.
      const listed = (await (await request.get("/api/tokens")).json()) as { items: { name: string }[] };
      for (const [name, scope] of [
        ["Claude on my laptop", "full"],
        ["Weekly report script", "read"],
      ] as const) {
        if (listed.items.some((item) => item.name === name)) continue;
        const made = await request.post("/api/tokens", {
          data: { name, scope },
          headers: { Origin: APP_URL },
        });
        expect(made.status(), await made.text()).toBe(201);
      }
      await page.goto("/settings/tokens");
      await appReady(page);
      await page.getByRole("list", { name: "API tokens" }).waitFor();
      await shot(page, info.project.name, "settings-tokens", theme);

      await page.getByRole("button", { name: "New API token" }).click();
      const dialog = page.getByRole("dialog", { name: "New API token" });
      await dialog.getByLabel("Name").fill("Screenshot token");
      await shot(page, info.project.name, "settings-token-dialog", theme);
      await dialog.getByRole("button", { name: "Create token" }).click();
      const ready = page.getByRole("dialog", { name: "The API token is ready" });
      await ready.waitFor();
      await shot(page, info.project.name, "settings-token-secret", theme);
      await ready.getByRole("button", { name: "Done" }).click();
      await page.getByRole("button", { name: "Revoke: Screenshot token" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
      await expect(page.getByRole("button", { name: "Revoke: Screenshot token" })).toHaveCount(0);

      await page.goto("/settings/audit");
      await page.getByRole("list", { name: "Audit log" }).getByRole("listitem").first().waitFor();
      await shot(page, info.project.name, "settings-audit", theme);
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
