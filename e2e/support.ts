import { expect, type APIRequestContext, type Page } from "@playwright/test";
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

/** The address that `wrangler dev` gives to the `email` handler of the Worker. */
export const LOCAL_EMAIL_PATH = "/cdn-cgi/local/email";
export const CRM_ADDRESS = "crm@example.com";
/** The inbox address of the e2e server. See scripts/e2e-server.mjs. */
export const INBOX_ADDRESS = "inbox@example.com";

/** A raw email (RFC 5322) from the dev user. With `html`, the email has a text part and an HTML part. */
export function rawEmail(mail: {
  to: string;
  subject: string;
  messageId: string;
  text: string;
  html?: string;
  bcc?: boolean;
}): string {
  const head = [
    "From: Ada Okafor <ada@example.com>",
    `To: ${mail.to}`,
    ...(mail.bcc === false ? [] : [`Bcc: ${CRM_ADDRESS}`]),
    `Subject: ${mail.subject}`,
    "Date: Wed, 18 Nov 2026 09:30:00 -0500",
    `Message-ID: <${mail.messageId}>`,
    "MIME-Version: 1.0",
  ];
  if (mail.html === undefined) {
    return [...head, "Content-Type: text/plain; charset=utf-8", "", mail.text, ""].join("\r\n");
  }
  return [
    ...head,
    'Content-Type: multipart/alternative; boundary="part"',
    "",
    "--part",
    "Content-Type: text/plain; charset=utf-8",
    "",
    mail.text,
    "--part",
    "Content-Type: text/html; charset=utf-8",
    "",
    mail.html,
    "--part--",
    "",
  ].join("\r\n");
}

/** Sends a raw email to the local Email Worker handler, in the way that Email Routing does in production. */
/** Gives a raw email to the local `email` handler. `envelope` sets the SMTP sender and recipient. */
export async function sendEmail(
  request: APIRequestContext,
  baseUrl: string,
  raw: string,
  envelope: { from?: string; to?: string } = {},
): Promise<void> {
  const from = envelope.from ?? "ada@example.com";
  const to = envelope.to ?? CRM_ADDRESS;
  const url = `${baseUrl}${LOCAL_EMAIL_PATH}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const response = await request.post(url, {
    data: Buffer.from(raw),
    headers: { "Content-Type": "message/rfc822" },
  });
  expect(response.status(), await response.text()).toBe(200);
}
