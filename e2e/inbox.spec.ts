import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { APP_URL } from "../playwright.config";
import { appReady, INBOX_ADDRESS, sendEmail } from "./support";

// The shared inbox without an email provider: mail from a customer, the conversation page, the mailto:
// reply and the copy of that reply that comes back through the Cc address.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const customer = { name: `Nora Inbox${stamp}`, email: `nora.${stamp}@customer.example` };
const subject = `Price for 20 seats ${stamp}`;

function customerEmail(id: string, text: string, extra: string[] = []): string {
  return [
    `From: ${customer.name} <${customer.email}>`,
    `To: Acme <${INBOX_ADDRESS}>`,
    `Subject: ${subject}`,
    `Message-ID: <${id}>`,
    ...extra,
    "Content-Type: text/plain; charset=utf-8",
    "",
    text,
    "",
  ].join("\r\n");
}

async function noAxeViolations(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
}

const row = (page: Page) =>
  page.getByRole("list", { name: "Conversations" }).getByRole("listitem").filter({ hasText: subject });

test("a customer email starts an unread conversation in the inbox", async ({ page, request }) => {
  await sendEmail(
    request,
    APP_URL,
    customerEmail(`q-${stamp}@customer.example`, "Hello,\nWhat is the price?"),
    {
      from: customer.email,
      to: INBOX_ADDRESS,
    },
  );

  await page.goto("/inbox");
  await appReady(page);
  await expect(page.getByText(`Customers write to ${INBOX_ADDRESS}.`)).toBeVisible();
  await expect(row(page)).toContainText(customer.name);
  await expect(row(page)).toContainText("(unread)");
  await expect(row(page)).toContainText("Hello, What is the price?");
  await noAxeViolations(page);
});

test("the conversation page shows the email, makes a person and offers a mailto: reply", async ({ page }) => {
  await page.goto("/inbox");
  await row(page).getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(subject);

  const messages = page.getByRole("list", { name: "Messages" });
  await expect(messages).toContainText(`received an email from ${customer.name}`);
  await expect(messages).toContainText("What is the price?");
  await expect(messages.getByRole("link", { name: "Open the conversation" })).toHaveCount(0);

  const mailto = page.getByRole("link", { name: "Reply in your mail program" });
  const href = (await mailto.getAttribute("href")) ?? "";
  expect(href).toContain(`mailto:${encodeURIComponent(customer.email)}?`);
  expect(href).toContain(`subject=${encodeURIComponent(`Re: ${subject}`)}`);
  expect(decodeURIComponent(href)).toMatch(/cc=inbox\+[a-z2-7]{20}@example\.com$/);

  await page.getByRole("button", { name: "Create person" }).click();
  await expect(page.getByRole("link", { name: customer.name })).toBeVisible();
  await noAxeViolations(page);

  // Opening the page marked the conversation as read.
  await page.getByRole("link", { name: "Back to the inbox" }).click();
  await expect(row(page)).toBeVisible();
  await expect(row(page)).not.toContainText("(unread)");
});

test("a reply from the mail program comes back into the conversation", async ({ page, request }) => {
  await page.goto("/inbox");
  await row(page).getByRole("link").click();
  const href =
    (await page.getByRole("link", { name: "Reply in your mail program" }).getAttribute("href")) ?? "";
  const cc = decodeURIComponent(/cc=([^&]+)/.exec(href)?.[1] ?? "");

  // Email Routing puts this header first. Local `wrangler dev` does not, so the test writes it.
  const reply = [
    "Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass header.from=example.com",
    "From: Ada Okafor <ada@example.com>",
    `To: ${customer.name} <${customer.email}>`,
    `Cc: ${cc}`,
    `Subject: Re: ${subject}`,
    `Message-ID: <r-${stamp}@example.com>`,
    `In-Reply-To: <q-${stamp}@customer.example>`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "It is $400 for 20 seats.",
    "",
  ].join("\r\n");
  await sendEmail(request, APP_URL, reply, { from: "ada@example.com", to: cc });

  await page.reload();
  const messages = page.getByRole("list", { name: "Messages" });
  await expect(messages).toContainText("replied by email");
  await expect(messages).toContainText("It is $400 for 20 seats.");
  await expect(page.getByRole("combobox", { name: "Assigned member" })).toHaveValue(/.+/);
});

test("a closed conversation moves to Closed and an answer opens it again", async ({ page, request }) => {
  await page.goto("/inbox");
  await row(page).getByRole("link").click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Open again" })).toBeVisible();

  await page.goto("/inbox?status=closed");
  await expect(row(page)).toBeVisible();

  await sendEmail(
    request,
    APP_URL,
    customerEmail(`q2-${stamp}@customer.example`, "Thanks, we take it.", [
      `References: <q-${stamp}@customer.example> <r-${stamp}@example.com>`,
    ]),
    { from: customer.email, to: INBOX_ADDRESS },
  );
  await page.goto("/inbox");
  await expect(row(page)).toContainText("Thanks, we take it.");
  await expect(row(page)).toContainText("(unread)");
});

test("the person timeline links the email to its conversation", async ({ page }) => {
  await page.goto("/inbox");
  await row(page).getByRole("link").click();
  await page.getByRole("link", { name: customer.name }).click();
  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline).toContainText("Thanks, we take it.");
  await timeline.getByRole("link", { name: "Open the conversation" }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(subject);
});

test("Create person links a person who was added after the conversation started", async ({
  page,
  request,
}) => {
  const late = { name: `Lars Late${stamp}`, email: `lars.${stamp}@customer.example` };
  const lateSubject = `Late person ${stamp}`;
  const raw = [
    `From: ${late.name} <${late.email}>`,
    `To: ${INBOX_ADDRESS}`,
    `Subject: ${lateSubject}`,
    `Message-ID: <late-${stamp}@customer.example>`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hello from Lars.",
    "",
  ].join("\r\n");
  await sendEmail(request, APP_URL, raw, { from: late.email, to: INBOX_ADDRESS });
  const created = await request.post("/api/people", {
    data: { firstName: "Lars", lastName: `Late${stamp}`, email: late.email },
    headers: { Origin: APP_URL },
  });
  expect(created.status(), await created.text()).toBe(201);

  await page.goto("/inbox");
  await page
    .getByRole("list", { name: "Conversations" })
    .getByRole("listitem")
    .filter({ hasText: lateSubject })
    .getByRole("link")
    .click();
  await page.getByRole("button", { name: "Create person" }).click();
  await expect(page.getByText("A person with this email exists.")).toBeVisible();
  await expect(page.getByRole("link", { name: late.name })).toBeVisible();
});

test("a deleted message leaves the conversation page at once", async ({ page, request }) => {
  const spamSubject = `Spam ${stamp}`;
  const raw = (id: string, text: string) =>
    [
      `From: Sam Spam <sam.${stamp}@customer.example>`,
      `To: ${INBOX_ADDRESS}`,
      `Subject: ${spamSubject}`,
      `Message-ID: <${id}>`,
      `In-Reply-To: <spam-1-${stamp}@customer.example>`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      text,
      "",
    ].join("\r\n");
  const envelope = { from: `sam.${stamp}@customer.example`, to: INBOX_ADDRESS };
  await sendEmail(request, APP_URL, raw(`spam-1-${stamp}@customer.example`, "A real question."), envelope);
  await sendEmail(request, APP_URL, raw(`spam-2-${stamp}@customer.example`, "Buy cheap watches."), envelope);

  await page.goto("/inbox");
  const spamRow = page.getByRole("list", { name: "Conversations" }).getByRole("listitem").filter({
    hasText: spamSubject,
  });
  await expect(spamRow).toContainText("Buy cheap watches.");
  await spamRow.getByRole("link").click();
  const messages = page.getByRole("list", { name: "Messages" });
  const spam = messages.getByRole("listitem").filter({ hasText: "Buy cheap watches." });
  await spam.getByRole("button", { name: "Entry actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(messages).not.toContainText("Buy cheap watches.");
  await expect(messages).toContainText("A real question.");

  await page.getByRole("link", { name: "Back to the inbox" }).click();
  await expect(spamRow).toContainText("A real question.");
});

test("an admin adds a second inbox address and picks the address that replies come from", async ({
  page,
  request,
}) => {
  const second = "support@example.com";
  const supportSubject = `Support question ${stamp}`;
  await page.goto("/settings/email");
  await appReady(page);
  const form = page.getByRole("form", { name: "Inbox addresses" });
  await expect(form.getByText("This address comes from the secret INBOX_ADDRESS.")).toBeVisible();

  const input = form.getByRole("textbox", { name: "New inbox address" });
  await input.fill("Support+x@example.com");
  await form.getByRole("button", { name: "Add" }).click();
  await expect(form.getByRole("alert")).toContainText("without a + part");
  await input.fill(second);
  await form.getByRole("button", { name: "Add" }).click();
  await form.getByRole("radio", { name: second }).check();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved the inbox addresses")).toBeVisible();
  await expect(form.getByRole("radio", { name: second })).toBeChecked();
  await expect(form.getByText("Replies come from this")).toHaveCount(1);
  await noAxeViolations(page);

  // Mail to the second address goes into the same inbox. The reply address uses the reply-from address.
  await sendEmail(
    request,
    APP_URL,
    [
      `From: ${customer.name} <${customer.email}>`,
      `To: Acme Support <${second}>`,
      `Subject: ${supportSubject}`,
      `Message-ID: <support-${stamp}@customer.example>`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Written to the support address.",
      "",
    ].join("\r\n"),
    { from: customer.email, to: second },
  );
  await page.goto("/inbox");
  await appReady(page);
  await expect(page.getByText(`Customers write to ${INBOX_ADDRESS} or ${second}.`)).toBeVisible();
  const supportRow = page
    .getByRole("list", { name: "Conversations" })
    .getByRole("listitem")
    .filter({ hasText: supportSubject });
  await supportRow.getByRole("link").first().click();
  await expect(page.getByText("Written to the support address.")).toBeVisible();
  const href =
    (await page.getByRole("link", { name: "Reply in your mail program" }).getAttribute("href")) ?? "";
  expect(decodeURIComponent(href)).toMatch(/cc=support\+[a-z2-7]{20}@example\.com/);

  // Back to the secret, so that the other tests find the inbox as before.
  await page.goto("/settings/email");
  await appReady(page);
  await form.getByRole("button", { name: `Remove ${second}` }).click();
  await form.getByRole("button", { name: `Remove ${INBOX_ADDRESS}` }).click();
  await expect(form.getByText("No address. Without an address, the inbox is off.")).toBeVisible();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("This address comes from the secret INBOX_ADDRESS.")).toBeVisible();
});
