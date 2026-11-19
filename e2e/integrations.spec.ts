import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { APP_URL } from "../playwright.config";
import { appReady, rawEmail, sendEmail, THEMES, useTheme } from "./support";

// The main flows of milestone 5. The tests run in order against one seeded database.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const origin = { Origin: APP_URL };

async function createPerson(request: APIRequestContext, firstName: string, email: string): Promise<string> {
  const response = await request.post("/api/people", {
    data: { firstName, lastName: `Mail${stamp}`, email },
    headers: origin,
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function findPerson(request: APIRequestContext, q: string): Promise<string> {
  let id = "";
  await expect(async () => {
    const response = await request.get(`/api/search?types=person&q=${encodeURIComponent(q)}`);
    const body = (await response.json()) as { hits: { id: string }[] };
    id = body.hits[0]?.id ?? "";
    expect(id).not.toBe("");
  }).toPass({ timeout: 5_000 });
  return id;
}

const timeline = (page: Page) => page.getByRole("region", { name: "Timeline" });
const copyValue = (scope: ReturnType<Page["getByRole"]>, label: string) =>
  scope.getByRole("region", { name: label }).innerText();

test("log an email through the local Email Worker handler", async ({ page, request }) => {
  const email = `erin.${stamp}@customer.example`;
  const id = await createPerson(request, "Erin", email);
  const subject = `Offer ${stamp}`;
  await sendEmail(
    request,
    APP_URL,
    rawEmail({
      to: `Erin Mail${stamp} <${email}>`,
      subject,
      messageId: `offer-${stamp}@mail.example`,
      text: "Hi Erin,\n\nHere is the offer.",
      html:
        '<p onclick="window.hacked = 1">Hi <b>Erin</b>,</p><p>Here is the <a href="https://example.com/offer">offer</a>.</p>' +
        '<script>window.hacked = 2</script><img src="https://tracker.example/pixel.gif" onerror="window.hacked = 3">' +
        '<a href="javascript:window.hacked = 4">bad link</a><style>body { display: none }</style>',
    }),
  );

  await page.goto(`/people/${id}`);
  await appReady(page);
  const entry = timeline(page).getByRole("listitem").filter({ hasText: subject });
  await expect(entry).toContainText("sent an email");
  await expect(entry).toContainText(`To Erin Mail${stamp}`);
  await expect(entry).toContainText("Here is the offer.");

  // The formatted version comes on request. Only the safe tags stay.
  await entry.getByRole("button", { name: "Show the formatting" }).click();
  const html = entry.locator(".email-html");
  await expect(html.locator("b")).toHaveText("Erin");
  const link = html.getByRole("link", { name: "offer" });
  await expect(link).toHaveAttribute("href", "https://example.com/offer");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(html.locator("script, img, style, [onclick], [onerror]")).toHaveCount(0);
  await expect(html.getByText("bad link")).not.toHaveAttribute("href");
  await html.locator("p").first().click();
  expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
  await expect(page.getByRole("heading", { name: `Erin Mail${stamp}` })).toBeVisible();

  // The mail server sends the same message again. The timeline keeps one entry.
  await sendEmail(
    request,
    APP_URL,
    rawEmail({ to: email, subject, messageId: `offer-${stamp}@mail.example`, text: "again" }),
  );
  await page.reload();
  await expect(timeline(page).getByRole("listitem").filter({ hasText: subject })).toHaveCount(1);
});

test("link an unmatched email to a new person", async ({ page, request }) => {
  const subject = `Intro ${stamp}`;
  const name = `Nora New${stamp}`;
  await sendEmail(
    request,
    APP_URL,
    rawEmail({
      to: `${name} <nora.${stamp}@prospect.example>`,
      subject,
      messageId: `intro-${stamp}@mail.example`,
      text: "Nice to meet you.",
    }),
  );
  await page.goto("/emails/unmatched");
  await appReady(page);
  const entry = page.getByRole("list", { name: "Unmatched email" }).getByRole("listitem").filter({
    hasText: subject,
  });
  await expect(entry).toContainText("Nice to meet you.");
  await entry.getByRole("button", { name: `Create ${name}` }).click();
  await expect(page.getByRole("status").filter({ hasText: `on the timeline of ${name}` })).toBeVisible();
  await expect(entry).toHaveCount(0);

  const id = await findPerson(request, `nora.${stamp}@prospect.example`);
  await page.goto(`/people/${id}`);
  await expect(timeline(page).getByRole("listitem").filter({ hasText: subject })).toBeVisible();
});

test("create a lead form and capture a lead", async ({ page, request }) => {
  const formName = `Contact ${stamp}`;
  await page.goto("/settings/lead-forms");
  await appReady(page);
  await page.getByRole("button", { name: "New lead form" }).click();
  const dialog = page.getByRole("dialog", { name: "New lead form" });
  await dialog.getByLabel("Name").fill(formName);
  await dialog.getByLabel("Owner of new people").selectOption({ label: "Ben Lindqvist" });
  await dialog.getByRole("button", { name: "Create form" }).click();

  const ready = page.getByRole("dialog", { name: "The lead form is ready" });
  const key = await copyValue(ready, "Form key");
  const html = await copyValue(ready, "HTML for your website");
  expect(key).toMatch(/^lf_/);
  const action = /action="([^"]+)"/.exec(html)?.[1] ?? "";
  expect(action).toContain("/ext/lead/");
  expect(html).toContain(`value="${key}"`);
  await ready.getByRole("button", { name: "Done" }).click();

  // The website posts the form. No sign-in and no Origin header.
  const lead = { name: `Lena Lead${stamp}`, email: `lena.${stamp}@lead.example`, message: "Please call me." };
  const ok = await request.post(action, { form: { key, ...lead } });
  expect(ok.status(), await ok.text()).toBe(200);
  const wrong = await request.post(action, { form: { key: "lf_wrong", ...lead } });
  expect(wrong.status()).toBe(404);

  await page.reload();
  const row = page
    .getByRole("list", { name: "Lead forms" })
    .getByRole("listitem")
    .filter({ hasText: formName });
  await expect(row).toContainText("1 of 200 today");
  await expect(row).toContainText("Owner: Ben Lindqvist");

  const id = await findPerson(request, lead.email);
  await page.goto(`/people/${id}`);
  const note = timeline(page)
    .getByRole("listitem")
    .filter({ hasText: `Lead form: ${formName}` });
  await expect(note).toContainText("A lead form added a note");
  await expect(note).toContainText("Please call me.");
});

test("a signed Cal.com booking becomes a meeting", async ({ page, request }) => {
  await page.goto("/settings/webhooks");
  await appReady(page);
  await page.getByRole("button", { name: "New inbound webhook" }).click();
  const dialog = page.getByRole("dialog", { name: "New inbound webhook" });
  await dialog.getByLabel("Name").fill(`Bookings ${stamp}`);
  await dialog.getByRole("button", { name: "Create address" }).click();
  const ready = page.getByRole("dialog", { name: "The address is ready" });
  const address = await copyValue(ready, "Address");
  const secret = await copyValue(ready, "Secret");
  expect(address).toContain("/ext/hooks/calcom/");
  await ready.getByRole("button", { name: "Done" }).click();

  const guest = `gus.${stamp}@guest.example`;
  const body = JSON.stringify({
    triggerEvent: "BOOKING_CREATED",
    createdAt: new Date().toISOString(),
    payload: {
      uid: `booking-${stamp}`,
      title: `Demo call ${stamp}`,
      startTime: "2026-12-01T15:00:00Z",
      endTime: "2026-12-01T15:30:00Z",
      organizer: { name: "Ada Okafor", email: "ada@example.com" },
      attendees: [{ name: `Gus Guest${stamp}`, email: guest }],
    },
  });
  const send = (signature: string) =>
    request.post(address, {
      data: Buffer.from(body),
      headers: { "Content-Type": "application/json", "X-Cal-Signature-256": signature },
    });
  expect((await send("0".repeat(64))).status()).toBe(401);
  const accepted = await send(createHmac("sha256", secret).update(body).digest("hex"));
  expect(await accepted.json()).toEqual({ ok: true, result: "meeting_created" });

  const id = await findPerson(request, guest);
  await page.goto(`/people/${id}`);
  const meeting = timeline(page)
    .getByRole("listitem")
    .filter({ hasText: `Demo call ${stamp}` });
  await expect(meeting).toContainText("Cal.com booked a meeting");
});

test("an outbound webhook gets a signed delivery", async ({ page, request }) => {
  const received: { event: string; signature: string; body: string }[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      received.push({
        event: String(req.headers["x-crm-event"]),
        signature: String(req.headers["x-crm-signature"]),
        body,
      });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await page.goto("/settings/webhooks");
    await appReady(page);
    await page.getByRole("button", { name: "New outbound webhook" }).click();
    const dialog = page.getByRole("dialog", { name: "New outbound webhook" });
    await dialog.getByLabel("Address").fill(`http://127.0.0.1:${port}/hook`);
    await dialog.getByLabel("Only these events").check();
    await dialog.getByLabel("person.created").check();
    await dialog.getByRole("button", { name: "Create webhook" }).click();
    const ready = page.getByRole("dialog", { name: "The webhook is ready" });
    const secret = await copyValue(ready, "Signing secret");
    expect(secret).toMatch(/^whsec_/);
    await ready.getByRole("button", { name: "Done" }).click();

    const row = page
      .getByRole("list", { name: "Outbound webhooks" })
      .getByRole("listitem")
      .filter({
        hasText: `:${port}/hook`,
      });
    await row.getByRole("button", { name: "Send test" }).click();
    await expect(page.getByRole("status").filter({ hasText: "The test delivery arrived" })).toBeVisible();

    const valid = (delivery: { signature: string; body: string }) => {
      const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(delivery.signature);
      if (!match) return false;
      return createHmac("sha256", secret).update(`${match[1]}.${delivery.body}`).digest("hex") === match[2];
    };
    expect(received.map((d) => d.event)).toEqual(["ping"]);
    expect(valid(received[0] ?? { signature: "", body: "" })).toBe(true);

    // A change in the CRM sends the event after the response. An event that the webhook does not want is not sent.
    const id = await createPerson(request, "Wes", `wes.${stamp}@hook.example`);
    await request.patch(`/api/people/${id}`, { data: { title: "Buyer" }, headers: origin });
    await expect.poll(() => received.length, { timeout: 10_000 }).toBe(2);
    const delivery = received[1] ?? { event: "", signature: "", body: "{}" };
    expect(delivery.event).toBe("person.created");
    expect(valid(delivery)).toBe(true);
    expect((JSON.parse(delivery.body) as { data: { person: { id: string } } }).data.person.id).toBe(id);
    await page.waitForTimeout(500);
    expect(received).toHaveLength(2);

    await row.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(row).toHaveCount(0);
  } finally {
    server.close();
  }
});

for (const theme of THEMES) {
  test(`the screens of milestone 5 have no WCAG AA defect that axe can find, ${theme}`, async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    await useTheme(page, theme);
    const all: string[] = [];
    const check = async (label: string) => {
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(300);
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
    await sendEmail(
      request,
      APP_URL,
      rawEmail({
        to: `Axel Unknown <axel.${stamp}@nobody.example>`,
        subject: `Unmatched ${stamp}`,
        messageId: `axe-${stamp}@mail.example`,
        text: "This email matches no person.",
        html: "<p>This email matches <i>no</i> person. <a href='https://example.com'>A link</a></p><ul><li>One</li></ul>",
      }),
    );
    await page.goto("/emails/unmatched");
    await appReady(page);
    const entry = page.getByRole("listitem").filter({ hasText: `Unmatched ${stamp}` });
    await entry.getByRole("button", { name: "Show the formatting" }).click();
    await entry.locator(".email-html").waitFor();
    await check("unmatched email");
    await entry.getByRole("button", { name: "Link to a person" }).click();
    await page.getByRole("option").first().waitFor();
    await check("link picker");
    await page.keyboard.press("Escape");

    await page.goto("/settings/email");
    await page.getByRole("heading", { name: "Email", exact: true }).waitFor();
    await check("email settings");

    await page.goto("/settings/lead-forms");
    await page.getByRole("list", { name: "Lead forms" }).waitFor();
    await check("lead forms");
    await page
      .getByRole("button", { name: /^Show the HTML of/ })
      .first()
      .click();
    await page.getByRole("dialog").waitFor();
    await check("lead form HTML");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "New lead form" }).click();
    await page.getByRole("dialog", { name: "New lead form" }).waitFor();
    await check("lead form dialog");
    await page.keyboard.press("Escape");

    await page.goto("/settings/webhooks");
    await page.getByRole("list", { name: "Inbound webhooks" }).waitFor();
    await check("webhooks");
    await page.getByRole("button", { name: "New outbound webhook" }).click();
    await page.getByRole("dialog").getByLabel("Only these events").check();
    await check("webhook dialog");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "New inbound webhook" }).click();
    await page.getByRole("dialog", { name: "New inbound webhook" }).waitFor();
    await check("inbound dialog");
    expect(all).toEqual([]);
  });
}
