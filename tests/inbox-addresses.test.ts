import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { systemPrincipal } from "../src/worker/auth/principal";
import { loadConfig } from "../src/worker/env";
import type { MailSender, OutboundMail } from "../src/worker/platform/ports";
import { bootstrap } from "../src/worker/services/bootstrap";
import { replyToConversation } from "../src/worker/services/conversations";
import { inboxRecipient, receiveInboxEmail, replyAddress } from "../src/worker/services/inbox";
import { loadInbox, resolveInbox, updateInboxAddresses } from "../src/worker/services/inbox-addresses";
import { fakeClock, inboundMessage, testCtx, testEnv } from "./helpers";

const SECRET = "inbox@acme.example";
const SUPPORT = "support@acme.example";
const ADMIN = "admin@acme.example";

function fakeMail(): MailSender & { sent: OutboundMail[] } {
  const sent: OutboundMail[] = [];
  return {
    provider: "resend",
    enabled: true,
    threading: true,
    sent,
    send: (mail) => {
      sent.push(mail);
      return Promise.resolve({ providerId: `re-${sent.length}` });
    },
  };
}

async function setup(secret: string | undefined = SECRET) {
  const mail = fakeMail();
  const clock = fakeClock();
  const config = loadConfig(
    testEnv({ ...(secret ? { INBOX_ADDRESS: secret } : {}), MAIL_PROVIDER: "resend", MAIL_API_KEY: "k" }),
  );
  const admin = await testCtx("admin", { config, clock, mail });
  const member = await testCtx("member", { config, clock, mail });
  const system = await testCtx(systemPrincipal("email"), { config, clock, mail });
  return { admin, member, system, mail, clock };
}

const customer = (to: string, id: string, from = "Grace Hopper <grace@navy.example>") => `
From: ${from}
To: ${to}
Subject: Question about the quote
Date: Wed, 18 Nov 2026 09:30:00 -0500
Message-ID: <${id}>
Content-Type: text/plain

Can you send the price?
`;

const token = async () =>
  (await env.DB.prepare("SELECT replyToken FROM conversations").first<{ replyToken: string }>())
    ?.replyToken ?? "";

describe("inbox addresses", () => {
  it("uses the INBOX_ADDRESS secret until addresses are saved", () => {
    expect(resolveInbox({ inboxAddress: SECRET }, undefined)).toEqual({
      addresses: [SECRET],
      replyFrom: SECRET,
      source: "secret",
    });
    expect(resolveInbox({ inboxAddress: null }, undefined)).toEqual({
      addresses: [],
      replyFrom: null,
      source: null,
    });
    const saved = JSON.stringify({ addresses: [SUPPORT, ADMIN], replyFrom: ADMIN });
    expect(resolveInbox({ inboxAddress: SECRET }, saved)).toEqual({
      addresses: [SUPPORT, ADMIN],
      replyFrom: ADMIN,
      source: "settings",
    });
    // A damaged row: bad addresses go, and the first address is the reply-from address.
    const damaged = JSON.stringify({ addresses: ["not an address", SUPPORT], replyFrom: "x@y.example" });
    expect(resolveInbox({ inboxAddress: null }, damaged)).toMatchObject({
      addresses: [SUPPORT],
      replyFrom: SUPPORT,
    });
  });

  it("an admin saves the addresses and the reply-from address; the start data shows them", async () => {
    const { admin } = await setup();
    const saved = await updateInboxAddresses(admin, {
      addresses: [" Support@Acme.example ", ADMIN, SUPPORT],
      replyFrom: SUPPORT,
    });
    expect(saved).toEqual({ addresses: [SUPPORT, ADMIN], replyFrom: SUPPORT, source: "settings" });
    expect((await bootstrap(admin, {})).inbox).toMatchObject({
      address: SUPPORT,
      addresses: [SUPPORT, ADMIN],
      replyFrom: SUPPORT,
      source: "settings",
    });
    const audit = await env.DB.prepare(
      "SELECT title FROM activity WHERE kind = 'audit.inbox_addresses_changed'",
    ).first<{ title: string }>();
    expect(audit?.title).toBe(`Inbox addresses: ${SUPPORT}, ${ADMIN}`);
  });

  it("refuses a member, an address with a + part and a reply-from address outside the list", async () => {
    const { admin, member } = await setup();
    await expect(updateInboxAddresses(member, { addresses: [SUPPORT] })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      updateInboxAddresses(admin, { addresses: ["support+x@acme.example"] }),
    ).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(
      updateInboxAddresses(admin, { addresses: [SUPPORT], replyFrom: ADMIN }),
    ).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("an empty list goes back to the secret", async () => {
    const { admin } = await setup();
    await updateInboxAddresses(admin, { addresses: [SUPPORT] });
    expect(await updateInboxAddresses(admin, { addresses: [] })).toEqual({
      addresses: [SECRET],
      replyFrom: SECRET,
      source: "secret",
    });
    expect(await loadInbox(admin)).toMatchObject({ source: "secret" });
  });

  it("each address receives into the same inbox, and the replies come from the reply-from address", async () => {
    const { admin, system, mail } = await setup(undefined);
    await updateInboxAddresses(admin, { addresses: [SUPPORT, ADMIN], replyFrom: SUPPORT });
    const settings = await loadInbox(system);
    expect(inboxRecipient(settings.addresses, ADMIN)).toEqual({ token: null });
    // The secret is not set, and an address outside the list goes to email logging.
    expect(inboxRecipient(settings.addresses, SECRET)).toBeNull();

    const first = await receiveInboxEmail(
      system,
      inboundMessage(customer(ADMIN, "a1@navy.example"), ADMIN),
      null,
    );
    expect(first).toMatchObject({ status: "received", created: true });
    const reply = await token();
    // A reply token at the other address continues the same conversation.
    const recipient = inboxRecipient(settings.addresses, replyAddress(ADMIN, reply));
    expect(recipient).toEqual({ token: reply });
    const second = await receiveInboxEmail(
      system,
      inboundMessage(customer(replyAddress(ADMIN, reply), "a2@navy.example"), replyAddress(ADMIN, reply)),
      recipient?.token ?? null,
    );
    expect(second).toMatchObject({ status: "received", created: false });
    if (first.status !== "received") throw new Error("not received");

    await replyToConversation(admin, {
      id: first.conversationId,
      text: "It is $500.",
      cc: [ADMIN, replyAddress(ADMIN, reply), "bob@acme.example"],
    });
    expect(mail.sent[0]).toMatchObject({
      from: { email: SUPPORT },
      replyTo: { email: replyAddress(SUPPORT, reply) },
      // Each inbox address and its reply address are the CRM's own, so they never go in Cc.
      cc: [{ name: "", email: "bob@acme.example" }],
    });
  });

  it("drops mail that comes from any inbox address", async () => {
    const { admin, system } = await setup();
    await updateInboxAddresses(admin, { addresses: [SUPPORT, ADMIN] });
    const loop = await receiveInboxEmail(
      system,
      inboundMessage(customer(SUPPORT, "loop@acme.example", `Acme <${ADMIN}>`), SUPPORT),
      null,
    );
    expect(loop).toMatchObject({ status: "ignored" });
  });
});
