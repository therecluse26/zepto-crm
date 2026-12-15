import { afterEach, describe, expect, it, vi } from "vitest";
import { depsFromEnv } from "../src/worker/deps";
import { loadConfig } from "../src/worker/env";
import { cloudflareMailSender } from "../src/worker/platform/cloudflare";
import {
  brevoSender,
  disabledMailSender,
  formatMailbox,
  htmlFromText,
  resendSender,
} from "../src/worker/platform/mail";
import { MailSendError, type MailErrorKind, type OutboundMail } from "../src/worker/platform/ports";
import { fakeHttp, testEnv } from "./helpers";

const KEY = "re_secret_key_123";

const mail: OutboundMail = {
  from: { name: "Mel (Acme)", email: "inbox@acme.example" },
  to: [{ name: "Grace Hopper", email: "grace@navy.example" }],
  cc: [],
  replyTo: { name: "", email: "inbox+tok123@acme.example" },
  subject: "Re: Quote",
  text: "Hello <Grace>\nSee you & thanks",
  inReplyTo: "<a1@navy.example>",
  references: ["<a0@navy.example>", "<a1@navy.example>"],
  idempotencyKey: "0193-reply-1",
};

const json = (status: number, body: unknown) => () => Response.json(body, { status });

async function failure(promise: Promise<unknown>): Promise<MailSendError> {
  const err: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(MailSendError);
  return err as MailSendError;
}

describe("mail configuration", () => {
  const config = (vars: Parameters<typeof testEnv>[0]) => loadConfig(testEnv(vars));
  const binding = { send: () => Promise.resolve({ messageId: "m" }) } as unknown as SendEmail;

  it("has no inbox and no provider by default", () => {
    expect(config({})).toMatchObject({ inboxAddress: null, mailProvider: null });
  });

  it("reads the inbox address in lowercase and refuses an address with a + part", () => {
    expect(config({ INBOX_ADDRESS: " Inbox@Acme.Example " }).inboxAddress).toBe("inbox@acme.example");
    expect(config({ INBOX_ADDRESS: "inbox+x@acme.example" }).inboxAddress).toBeNull();
    expect(config({ INBOX_ADDRESS: "not an address" }).inboxAddress).toBeNull();
  });

  it("selects a provider only when it has what it needs", () => {
    const inbox = { INBOX_ADDRESS: "inbox@acme.example" };
    expect(config({ ...inbox, MAIL_PROVIDER: "resend", MAIL_API_KEY: KEY }).mailProvider).toBe("resend");
    expect(config({ ...inbox, MAIL_PROVIDER: " Brevo ", MAIL_API_KEY: KEY }).mailProvider).toBe("brevo");
    expect(config({ ...inbox, MAIL_PROVIDER: "resend", MAIL_API_KEY: " " }).mailProvider).toBeNull();
    expect(config({ ...inbox, MAIL_PROVIDER: "cloudflare" }).mailProvider).toBeNull();
    expect(config({ ...inbox, MAIL_PROVIDER: "cloudflare", SEND_EMAIL: binding }).mailProvider).toBe(
      "cloudflare",
    );
    expect(config({ ...inbox, MAIL_PROVIDER: "sendgrid", MAIL_API_KEY: KEY }).mailProvider).toBeNull();
    // The inbox addresses can be saved on Settings → Email, so the provider does not need the secret.
    expect(config({ MAIL_PROVIDER: "resend", MAIL_API_KEY: KEY }).mailProvider).toBe("resend");
  });

  it("gives the adapter of the selected provider, or the disabled sender", () => {
    const inbox = { INBOX_ADDRESS: "inbox@acme.example" };
    expect(depsFromEnv(testEnv({ ...inbox, MAIL_PROVIDER: "resend", MAIL_API_KEY: KEY })).mail.provider).toBe(
      "resend",
    );
    expect(depsFromEnv(testEnv({ ...inbox, MAIL_PROVIDER: "brevo", MAIL_API_KEY: KEY })).mail.provider).toBe(
      "brevo",
    );
    expect(
      depsFromEnv(testEnv({ ...inbox, MAIL_PROVIDER: "cloudflare", SEND_EMAIL: binding })).mail.provider,
    ).toBe("cloudflare");
    expect(depsFromEnv(testEnv({})).mail).toBe(disabledMailSender);
  });

  it("the disabled sender refuses with a config error", async () => {
    expect(disabledMailSender.enabled).toBe(false);
    expect((await failure(disabledMailSender.send(mail))).kind).toBe("config");
  });
});

describe("mail helpers", () => {
  it("formats a mailbox and escapes the name", () => {
    expect(formatMailbox({ name: "", email: "a@b.example" })).toBe("a@b.example");
    expect(formatMailbox({ name: "Mel (Acme)", email: "a@b.example" })).toBe('"Mel (Acme)" <a@b.example>');
    expect(formatMailbox({ name: 'Say "hi" \\ there', email: "a@b.example" })).toBe(
      '"Say \\"hi\\" \\\\ there" <a@b.example>',
    );
    // A line break in a name cannot add a header.
    expect(formatMailbox({ name: "Mel\r\nBcc: x@evil.example", email: "a@b.example" })).toBe(
      '"Mel Bcc: x@evil.example" <a@b.example>',
    );
  });

  it("makes HTML from text without markup of its own", () => {
    expect(htmlFromText(`<b>"x" & 'y'</b>\nline 2`)).toBe(
      "<div>&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;<br>line 2</div>",
    );
  });
});

describe("timeouts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // A reply request must end inside REPLY_SEND_WINDOW_MS (D-143), so each provider call has a time limit.
  it("each HTTP request has a time limit", async () => {
    const http = fakeHttp(json(200, { id: "re-msg-1" }));
    await resendSender(http, KEY).send(mail);
    expect(http.calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("a Cloudflare send without an answer ends as an unknown result", async () => {
    vi.useFakeTimers();
    const silent = { send: () => new Promise(() => {}) } as unknown as SendEmail;
    const pending = failure(cloudflareMailSender(silent).send(mail));
    await vi.advanceTimersByTimeAsync(45_001);
    expect((await pending).kind).toBe("unknown");
  });
});

describe("Resend adapter", () => {
  it("sends one request with the fields of the Resend API", async () => {
    const http = fakeHttp(json(200, { id: "re-msg-1" }));
    const sent = await resendSender(http, KEY).send({
      ...mail,
      cc: [{ name: "", email: "cc@navy.example" }],
    });

    expect(sent).toEqual({ providerId: "re-msg-1" });
    expect(http.calls).toHaveLength(1);
    const call = http.calls[0];
    expect(call?.url).toBe("https://api.resend.com/emails");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.headers).toMatchObject({
      Authorization: `Bearer ${KEY}`,
      "Idempotency-Key": "0193-reply-1",
    });
    expect(JSON.parse(call?.init.body as string)).toEqual({
      from: '"Mel (Acme)" <inbox@acme.example>',
      to: ['"Grace Hopper" <grace@navy.example>'],
      cc: ["cc@navy.example"],
      reply_to: "inbox+tok123@acme.example",
      subject: "Re: Quote",
      text: "Hello <Grace>\nSee you & thanks",
      headers: { "In-Reply-To": "<a1@navy.example>", References: "<a0@navy.example> <a1@navy.example>" },
    });
  });

  it("leaves out empty optional fields", async () => {
    const http = fakeHttp(json(200, { id: "re-msg-2" }));
    const { replyTo: _r, inReplyTo: _i, references: _f, ...plain } = mail;
    await resendSender(http, KEY).send(plain);
    expect(Object.keys(JSON.parse(http.calls[0]?.init.body as string) as object).sort()).toEqual([
      "from",
      "subject",
      "text",
      "to",
    ]);
  });

  it.each<[number, string, MailErrorKind]>([
    [429, "daily_quota_exceeded", "quota"],
    [429, "monthly_quota_exceeded", "quota"],
    [403, "email_above_quota", "quota"],
    [429, "rate_limit_exceeded", "temporary"],
    [500, "application_error", "temporary"],
    [503, "service_unavailable", "temporary"],
    [401, "missing_api_key", "config"],
    [403, "validation_error", "config"],
    [422, "invalid_parameter", "rejected"],
    [400, "validation_error", "rejected"],
  ])("status %i %s is a %s error", async (status, name, kind) => {
    const http = fakeHttp(json(status, { statusCode: status, name, message: `about ${name}` }));
    const err = await failure(resendSender(http, KEY).send(mail));
    expect(err).toMatchObject({ kind, code: name });
    expect(err.message).toContain(`about ${name}`);
    expect(err.message).not.toContain(KEY);
  });

  // After these two, the provider possibly sent the email. A retry could send it two times.
  it("a network failure and an answer without an ID are unknown results", async () => {
    const down = { calls: [], fetch: () => Promise.reject(new Error(`socket closed for ${KEY}`)) };
    const err = await failure(resendSender(down, KEY).send(mail));
    expect(err.kind).toBe("unknown");
    expect(err.message).not.toContain(KEY);
    expect((await failure(resendSender(fakeHttp(json(200, {})), KEY).send(mail))).kind).toBe("unknown");
    expect((await failure(brevoSender(fakeHttp(json(201, {})), KEY).send(mail))).kind).toBe("unknown");
    expect((await failure(brevoSender(down, KEY).send(mail))).kind).toBe("unknown");
  });
});

describe("Brevo adapter", () => {
  it("sends one request with the fields of the Brevo API and no threading headers", async () => {
    const http = fakeHttp(json(201, { messageId: "<201798@relay.brevo.example>" }));
    const sender = brevoSender(http, KEY);
    const sent = await sender.send(mail);

    expect(sender.threading).toBe(false);
    expect(sent).toEqual({ providerId: "<201798@relay.brevo.example>" });
    const call = http.calls[0];
    expect(call?.url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(call?.init.headers).toMatchObject({ "api-key": KEY });
    expect(JSON.parse(call?.init.body as string)).toEqual({
      sender: { name: "Mel (Acme)", email: "inbox@acme.example" },
      to: [{ name: "Grace Hopper", email: "grace@navy.example" }],
      replyTo: { email: "inbox+tok123@acme.example" },
      subject: "Re: Quote",
      textContent: "Hello <Grace>\nSee you & thanks",
      htmlContent: "<div>Hello &lt;Grace&gt;<br>See you &amp; thanks</div>",
    });
  });

  it.each<[number, MailErrorKind]>([
    [400, "rejected"],
    [401, "config"],
    [402, "quota"],
    [429, "temporary"],
    [502, "temporary"],
  ])("status %i is a %s error", async (status, kind) => {
    const http = fakeHttp(json(status, { code: "some_code", message: "no" }));
    const err = await failure(brevoSender(http, KEY).send(mail));
    expect(err).toMatchObject({ kind, code: "some_code" });
    expect(err.message).not.toContain(KEY);
  });
});

describe("Cloudflare adapter", () => {
  function binding(result: () => Promise<{ messageId: string }>) {
    const sent: unknown[] = [];
    return {
      sent,
      send(message: unknown) {
        sent.push(message);
        return result();
      },
    };
  }

  it("passes the message to the send_email binding", async () => {
    const fake = binding(() => Promise.resolve({ messageId: "<cf-1@acme.example>" }));
    const sent = await cloudflareMailSender(fake).send(mail);
    expect(sent).toEqual({ providerId: "<cf-1@acme.example>" });
    expect(fake.sent[0]).toEqual({
      from: mail.from,
      to: mail.to,
      replyTo: mail.replyTo,
      subject: "Re: Quote",
      text: mail.text,
      headers: { "In-Reply-To": "<a1@navy.example>", References: "<a0@navy.example> <a1@navy.example>" },
    });
  });

  it.each<[string | undefined, MailErrorKind]>([
    ["E_RECIPIENT_PLAN_RESTRICTED", "config"],
    ["E_SENDER_NOT_VERIFIED", "config"],
    ["E_DAILY_LIMIT_EXCEEDED", "quota"],
    ["E_INTERNAL_SERVER_ERROR", "temporary"],
    ["E_RECIPIENT_SUPPRESSED", "rejected"],
    [undefined, "unknown"],
  ])("code %s is a %s error", async (code, kind) => {
    const fake = binding(() => Promise.reject(Object.assign(new Error("refused"), code ? { code } : {})));
    const err = await failure(cloudflareMailSender(fake).send(mail));
    expect(err.kind).toBe(kind);
  });
});
