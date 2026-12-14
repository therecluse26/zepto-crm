import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { systemPrincipal, type Principal } from "../src/worker/auth/principal";
import { loadConfig } from "../src/worker/env";
import { MailSendError, type MailSender, type OutboundMail } from "../src/worker/platform/ports";
import { bootstrap } from "../src/worker/services/bootstrap";
import { createCompany } from "../src/worker/services/companies";
import {
  getConversation,
  listConversations,
  replyToConversation,
  updateConversation,
} from "../src/worker/services/conversations";
import { receiveInboxEmail } from "../src/worker/services/inbox";
import { createPerson } from "../src/worker/services/people";
import { uuidv7 } from "../src/shared/id";
import { asUser, fakeClock, inboundMessage, makeUser, testCtx, testEnv, type TestCtx } from "./helpers";

const INBOX = "inbox@acme.example";

function fakeMail(failure?: MailSendError): MailSender & { sent: OutboundMail[] } {
  const sent: OutboundMail[] = [];
  return {
    provider: "resend",
    enabled: true,
    threading: true,
    sent,
    send(mail) {
      sent.push(mail);
      return failure
        ? Promise.reject(failure)
        : Promise.resolve({ providerId: `<out-${sent.length}@resend.example>` });
    },
  };
}

const customer = (id: string, opts: { subject?: string; from?: string; extra?: string } = {}) => `
From: ${opts.from ?? "Grace Hopper <grace@navy.example>"}
To: ${INBOX}
Subject: ${opts.subject ?? "Question about the quote"}
Message-ID: <${id}>
${opts.extra ?? ""}Content-Type: text/plain

Can you send the price
for 20 seats?
`;

async function setup(mail: MailSender = fakeMail()) {
  const clock = fakeClock();
  const config = loadConfig(testEnv({ INBOX_ADDRESS: INBOX, MAIL_PROVIDER: "resend", MAIL_API_KEY: "k" }));
  const admin = await testCtx("admin", { config, clock, mail });
  const system = await testCtx(systemPrincipal("email"), { config, clock, mail });
  const receive = async (raw: string, to = INBOX, token: string | null = null) => {
    const outcome = await receiveInboxEmail(system, inboundMessage(raw, to), token);
    if (outcome.status !== "received") throw new Error(`not received: ${outcome.status}`);
    clock.advance(60_000);
    return outcome.conversationId;
  };
  return { admin, system, clock, receive };
}

const userOf = (ctx: TestCtx) => {
  if (ctx.principal.kind !== "user") throw new Error("no user");
  return ctx.principal.user;
};

describe("conversations: list and read", () => {
  it("lists one status, newest message first, with pages and an assignee filter", async () => {
    const { admin, receive } = await setup();
    const first = await receive(customer("a@x.example", { from: "a@x.example", subject: "First" }));
    const second = await receive(customer("b@x.example", { from: "b@x.example", subject: "Second" }));
    const third = await receive(customer("c@x.example", { from: "c@x.example", subject: "Third" }));
    await updateConversation(admin, { id: second, status: "closed" });
    await updateConversation(admin, { id: first, assigneeId: userOf(admin).id });

    const open = await listConversations(admin, { limit: 1 });
    expect(open.items.map((c) => c.id)).toEqual([third]);
    const next = await listConversations(admin, { limit: 1, cursor: open.nextCursor });
    expect(next.items.map((c) => c.id)).toEqual([first]);
    expect(next.nextCursor).toBeNull();

    expect((await listConversations(admin, { status: "closed" })).items.map((c) => c.id)).toEqual([second]);
    expect((await listConversations(admin, { assigneeId: userOf(admin).id })).items.map((c) => c.id)).toEqual(
      [first],
    );
    expect((await listConversations(admin, { assigneeId: "none" })).items.map((c) => c.id)).toEqual([third]);
    expect(open.items[0]).toMatchObject({ subject: "Third", unread: true, contactEmail: "c@x.example" });
  });

  it("returns the messages oldest first", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("m1@navy.example"));
    await receive(
      customer("m2@navy.example", {
        subject: "Re: Question about the quote",
        extra: "References: <m1@navy.example>\n",
      }),
    );
    const detail = await getConversation(admin, { id });
    expect(detail.messages.map((m) => m.data?.messageId)).toEqual(["m1@navy.example", "m2@navy.example"]);
    expect(detail.messages.every((m) => m.conversationId === id)).toBe(true);
  });
});

describe("conversations: update", () => {
  it("assigns, closes and marks as read", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("u1@navy.example"));
    const member = await makeUser("member");
    const updated = await updateConversation(asUser(admin, member), {
      id,
      assigneeId: member.id,
      status: "closed",
      unread: false,
    });
    expect(updated).toMatchObject({ assigneeId: member.id, status: "closed", unread: false });

    await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(member.id).run();
    await expect(updateConversation(admin, { id, assigneeId: member.id })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("links a person and gives the person the emails of the conversation", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("p1@navy.example"));
    const company = await createCompany(admin, { name: "US Navy" });
    const grace = await createPerson(admin, {
      firstName: "Grace",
      email: "g.hopper@navy.example",
      companyId: company.id,
    });

    const updated = await updateConversation(admin, { id, personId: grace.id });
    expect(updated).toMatchObject({ personId: grace.id, personName: "Grace" });
    const detail = await getConversation(admin, { id });
    expect(detail.messages[0]).toMatchObject({ personId: grace.id, companyId: company.id });
  });

  it("a read-only token cannot change a conversation", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("r1@navy.example"));
    const reader = asUser(admin, userOf(admin), "read");
    await expect(updateConversation(reader, { id, status: "closed" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(getConversation(reader, { id })).resolves.toMatchObject({ id });
  });
});

describe("conversations: reply", () => {
  it("sends the reply with the reply address, the quote and the threading headers", async () => {
    const mail = fakeMail();
    const { admin, receive } = await setup(mail);
    const id = await receive(customer("q1@navy.example"));
    const token = (
      await env.DB.prepare("SELECT replyToken FROM conversations").first<{ replyToken: string }>()
    )?.replyToken;
    const messageId = uuidv7();

    const reply = await replyToConversation(admin, {
      id,
      messageId,
      text: "Hello Grace,\nIt is $400.",
      cc: ["sales@acme.example", "GRACE@navy.example"],
    });

    expect(mail.sent).toHaveLength(1);
    const sent = mail.sent[0];
    expect(sent).toMatchObject({
      from: { name: "Ada Admin (crm)", email: INBOX },
      to: [{ name: "Grace Hopper", email: "grace@navy.example" }],
      // The contact is in To, so the Cc list does not repeat the contact.
      cc: [{ name: "", email: "sales@acme.example" }],
      replyTo: { name: "crm", email: `inbox+${token}@acme.example` },
      subject: "Re: Question about the quote",
      inReplyTo: "<q1@navy.example>",
      references: ["<q1@navy.example>"],
      idempotencyKey: messageId,
    });
    expect(sent?.text).toMatch(
      /^Hello Grace,\nIt is \$400\.\n\nOn .+, Grace Hopper wrote:\n> Can you send the price\n> for 20 seats\?$/,
    );

    expect(reply).toMatchObject({
      id: messageId,
      kind: "email",
      actorId: userOf(admin).id,
      conversationId: id,
      body: "Hello Grace,\nIt is $400.",
      data: { direction: "out", messageId: "out-1@resend.example", provider: "resend" },
    });
    const conversation = await getConversation(admin, { id });
    expect(conversation).toMatchObject({
      lastDirection: "out",
      unread: false,
      assigneeId: userOf(admin).id,
      preview: "Hello Grace, It is $400.",
    });
  });

  it("the answer of the customer to the reply finds the conversation by References alone", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("t1@navy.example"));
    await replyToConversation(admin, { id, text: "Here is the price." });
    const again = await receive(
      customer("t2@navy.example", {
        subject: "Re: Question about the quote",
        extra: "In-Reply-To: <out-1@resend.example>\nReferences: <out-1@resend.example>\n",
      }),
    );
    expect(again).toBe(id);
  });

  it("sends one email for two requests with the same message ID", async () => {
    const mail = fakeMail();
    const { admin, receive } = await setup(mail);
    const id = await receive(customer("d1@navy.example"));
    const messageId = uuidv7();
    await replyToConversation(admin, { id, messageId, text: "Once" });
    const second = await replyToConversation(admin, { id, messageId, text: "Once" });
    expect(second.id).toBe(messageId);
    expect(mail.sent).toHaveLength(1);
  });

  it("keeps nothing when the provider refuses, and gives the kind of the error", async () => {
    const mail = fakeMail(
      new MailSendError("quota", "Resend refused the email (429): daily quota", "daily_quota_exceeded"),
    );
    const { admin, receive } = await setup(mail);
    const id = await receive(customer("f1@navy.example"));
    await expect(replyToConversation(admin, { id, text: "Hello" })).rejects.toMatchObject({
      code: "email_not_sent",
      status: 429,
      details: { kind: "quota" },
    });
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM activity WHERE kind = 'email' AND json_extract(data, '$.direction') = 'out'",
    ).first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("refuses without a provider, and refuses an API token", async () => {
    const { receive } = await setup();
    const id = await receive(customer("n1@navy.example"));
    const config = loadConfig(testEnv({ INBOX_ADDRESS: INBOX }));
    const noProvider = await testCtx("member", { config });
    await expect(replyToConversation(noProvider, { id, text: "Hello" })).rejects.toMatchObject({
      code: "email_not_sent",
      status: 503,
    });

    const user = await makeUser("admin");
    const token: Principal = { kind: "user", user, via: "token", scope: "full" };
    const viaToken = await testCtx(token, { config, mail: fakeMail() });
    await expect(replyToConversation(viaToken, { id, text: "Hello" })).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("the start data tells the web app about the inbox", async () => {
    const { admin } = await setup();
    expect((await bootstrap(admin, {})).inbox).toEqual({ address: INBOX, sending: true });
    const plain = await testCtx("member");
    expect((await bootstrap(plain, {})).inbox).toEqual({ address: null, sending: false });
  });
});

describe("conversations: a reply from a mail program", () => {
  const memberMail = (from: string, bcc: string, id: string) => `
From: Ada Admin <${from}>
To: Grace Hopper <grace@navy.example>
Bcc: ${bcc}
Subject: Re: Question about the quote
Message-ID: <${id}>
Content-Type: text/plain

It is $400.

> Can you send the price
`;

  it("goes into the conversation when the Bcc address has the token", async () => {
    const { admin, system, receive } = await setup();
    const id = await receive(customer("mp1@navy.example"));
    const detail = await getConversation(admin, { id });
    const bcc = detail.replyAddress ?? "";
    expect(bcc).toMatch(/^inbox\+[a-z2-7]{20}@acme\.example$/);

    const user = userOf(admin);
    const token = bcc.slice("inbox+".length, bcc.indexOf("@"));
    const outcome = await receiveInboxEmail(
      system,
      inboundMessage(memberMail(user.email, bcc, "mp2@acme.example"), bcc),
      token,
    );
    expect(outcome).toMatchObject({ status: "received", conversationId: id, created: false });

    const after = await getConversation(admin, { id });
    expect(after).toMatchObject({
      lastDirection: "out",
      unread: false,
      assigneeId: user.id,
      preview: "It is $400. > Can you send the price",
    });
    expect(after.messages.at(-1)).toMatchObject({
      actorId: user.id,
      data: { direction: "out", source: "mail_program", messageId: "mp2@acme.example" },
    });
  });

  it("goes to email logging without a token", async () => {
    const { admin, system, receive } = await setup();
    await receive(customer("mp3@navy.example"));
    const outcome = await receiveInboxEmail(
      system,
      inboundMessage(memberMail(userOf(admin).email, INBOX, "mp4@acme.example"), INBOX),
      null,
    );
    expect(outcome).toMatchObject({ status: "member" });
  });
});
