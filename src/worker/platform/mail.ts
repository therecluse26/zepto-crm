import { MAIL_SEND_TIMEOUT_MS } from "../../shared/config";
import type { EmailAddress } from "../../shared/types";
import {
  MailSendError,
  type HttpClient,
  type MailErrorKind,
  type MailSender,
  type OutboundMail,
} from "./ports";

/**
 * Adapters of the `MailSender` port for providers that have an HTTP API. They use the `HttpClient` port,
 * so a test records each call. The Cloudflare adapter is in `cloudflare.ts`, because it uses a binding.
 * See docs/plans/email-inbox.md.
 */

/** The default sender: no provider is configured. The web app then offers a `mailto:` link. */
export const disabledMailSender: MailSender = {
  provider: null,
  enabled: false,
  threading: false,
  send() {
    return Promise.reject(new MailSendError("config", "No email provider is configured"));
  },
};

/** `"Name" <address>`, as RFC 5322 writes a mailbox. A name without characters becomes the address alone. */
export function formatMailbox(box: EmailAddress): string {
  const name = box.name.replace(/[\r\n]+/g, " ").trim();
  if (name === "") return box.email;
  return `"${name.replace(/["\\]/g, "\\$&")}" <${box.email}>`;
}

/** HTML that shows the plain text as it is: special characters escaped, one `<br>` for each line break. */
export function htmlFromText(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  return `<div>${escaped.replace(/\r?\n/g, "<br>")}</div>`;
}

/** The `In-Reply-To` and `References` headers of a message, for an adapter with `threading`. */
export function threadingHeaders(mail: OutboundMail): Record<string, string> {
  const headers: Record<string, string> = {};
  if (mail.inReplyTo) headers["In-Reply-To"] = mail.inReplyTo;
  if (mail.references && mail.references.length > 0) headers.References = mail.references.join(" ");
  return headers;
}

/** The text of a provider error, short and on one line. */
function detail(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").slice(0, 300) : "";
}

/**
 * Sends the request, and waits `MAIL_SEND_TIMEOUT_MS` at most. After a network failure or a timeout, the
 * provider possibly has the message: the kind is `unknown`.
 */
async function post(http: HttpClient, provider: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await http.fetch(url, {
      method: "POST",
      ...init,
      signal: AbortSignal.timeout(MAIL_SEND_TIMEOUT_MS),
    });
  } catch {
    throw new MailSendError("unknown", `The connection to ${provider} failed. The email was possibly sent.`);
  }
}

async function errorBody(res: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await res.json();
    return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// Resend: https://resend.com/docs/api-reference/emails/send-email and /errors

const RESEND_URL = "https://api.resend.com/emails";

/** Resend error names that do not follow from the status code alone. */
const RESEND_KINDS: Record<string, MailErrorKind> = {
  daily_quota_exceeded: "quota",
  monthly_quota_exceeded: "quota",
  email_above_quota: "quota",
  rate_limit_exceeded: "temporary",
  concurrent_idempotent_requests: "temporary",
  resource_locked: "temporary",
  application_error: "temporary",
  service_unavailable: "temporary",
  dns_lookup_failed: "temporary",
  missing_api_key: "config",
  restricted_api_key: "config",
  suspended_api_key: "config",
  invalid_permission: "config",
};

function resendKind(status: number, name: string): MailErrorKind {
  const known = RESEND_KINDS[name];
  if (known) return known;
  if (status === 401 || status === 403) return "config";
  if (status === 429 || status >= 500) return "temporary";
  return "rejected";
}

export function resendSender(http: HttpClient, apiKey: string): MailSender {
  return {
    provider: "resend",
    enabled: true,
    // Resend sends custom headers. Its documentation does not name the threading headers.
    threading: true,
    async send(mail) {
      const headers = threadingHeaders(mail);
      const res = await post(http, "Resend", RESEND_URL, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": mail.idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({
          from: formatMailbox(mail.from),
          to: mail.to.map(formatMailbox),
          ...(mail.cc.length > 0 ? { cc: mail.cc.map(formatMailbox) } : {}),
          ...(mail.replyTo ? { reply_to: formatMailbox(mail.replyTo) } : {}),
          subject: mail.subject,
          text: mail.text,
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        }),
      });
      const body = await errorBody(res);
      if (res.ok && typeof body.id === "string") return { providerId: body.id };
      if (res.ok) throw new MailSendError("unknown", "Resend accepted the email but gave no message ID");
      const name = detail(body.name);
      throw new MailSendError(
        resendKind(res.status, name),
        `Resend refused the email (${res.status}): ${detail(body.message) || name || "no reason"}`,
        name || String(res.status),
      );
    },
  };
}

// Brevo: https://developers.brevo.com/reference/sendtransacemail

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

function brevoKind(status: number): MailErrorKind {
  if (status === 401 || status === 403) return "config";
  // Brevo answers 402 when the account has no email credits left.
  if (status === 402) return "quota";
  if (status === 429 || status >= 500) return "temporary";
  return "rejected";
}

const brevoBox = (box: EmailAddress) => (box.name.trim() === "" ? { email: box.email } : box);

export function brevoSender(http: HttpClient, apiKey: string): MailSender {
  return {
    provider: "brevo",
    enabled: true,
    // Brevo does not accept standard headers, so it cannot send `In-Reply-To` or `References`.
    threading: false,
    async send(mail) {
      const res = await post(http, "Brevo", BREVO_URL, {
        headers: { "api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          sender: brevoBox(mail.from),
          to: mail.to.map(brevoBox),
          ...(mail.cc.length > 0 ? { cc: mail.cc.map(brevoBox) } : {}),
          ...(mail.replyTo ? { replyTo: brevoBox(mail.replyTo) } : {}),
          subject: mail.subject,
          textContent: mail.text,
          // Brevo needs HTML when the email has no template.
          htmlContent: htmlFromText(mail.text),
        }),
      });
      const body = await errorBody(res);
      if (res.ok && typeof body.messageId === "string") return { providerId: body.messageId };
      if (res.ok) throw new MailSendError("unknown", "Brevo accepted the email but gave no message ID");
      const code = detail(body.code);
      throw new MailSendError(
        brevoKind(res.status),
        `Brevo refused the email (${res.status}): ${detail(body.message) || code || "no reason"}`,
        code || String(res.status),
      );
    },
  };
}
