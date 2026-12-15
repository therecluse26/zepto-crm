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
import { deleteActivity } from "../src/worker/services/timeline";
import { replyAddress } from "../src/worker/services/inbox";
import { createPerson } from "../src/worker/services/people";
import { uuidv7 } from "../src/shared/id";
import {
  asUser,
  DMARC_PASS,
  fakeClock,
  inboundMessage,
  makeUser,
  testCtx,
  testEnv,
  type TestCtx,
} from "./helpers";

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

  it("a second request during the send gets a conflict and sends nothing", async () => {
    let release = () => {};
    const sent: OutboundMail[] = [];
    const slow: MailSender = {
      provider: "brevo",
      enabled: true,
      threading: false,
      send: (mail) => {
        sent.push(mail);
        return new Promise((resolve) => {
          release = () => resolve({ providerId: "<slow-1@brevo.example>" });
        });
      },
    };
    const { admin, receive } = await setup(slow);
    const id = await receive(customer("s1@navy.example"));
    const messageId = uuidv7();
    const first = replyToConversation(admin, { id, messageId, text: "Once" });
    await expect.poll(() => sent.length).toBe(1);

    await expect(replyToConversation(admin, { id, messageId, text: "Once" })).rejects.toMatchObject({
      code: "conflict",
      status: 409,
    });
    release();
    expect((await first).data).not.toHaveProperty("sending");
    expect(await replyToConversation(admin, { id, messageId, text: "Once" })).toMatchObject({
      id: messageId,
    });
    expect(sent).toHaveLength(1);
  });

  it("keeps an unconfirmed reply after an unknown error, so no retry sends it again", async () => {
    const broken: MailSender = {
      provider: "brevo",
      enabled: true,
      threading: false,
      send: () => Promise.reject(new TypeError("socket closed")),
    };
    const { admin, receive } = await setup(broken);
    const id = await receive(customer("u1@navy.example"));
    const messageId = uuidv7();
    await expect(replyToConversation(admin, { id, messageId, text: "Hello" })).rejects.toThrow(
      "socket closed",
    );
    await expect(replyToConversation(admin, { id, messageId, text: "Hello" })).rejects.toMatchObject({
      code: "conflict",
    });
    const kept = (await getConversation(admin, { id })).messages.find((m) => m.id === messageId);
    expect(kept?.data).toMatchObject({ direction: "out", sending: true });
  });

  it("keeps the claim after an unknown result, and a new message ID sends again", async () => {
    let calls = 0;
    const flaky: MailSender = {
      provider: "brevo",
      enabled: true,
      threading: false,
      send: () =>
        ++calls === 1
          ? Promise.reject(new MailSendError("unknown", "The connection to Brevo failed"))
          : Promise.resolve({ providerId: "<ok-2@brevo.example>" }),
    };
    const { admin, clock, receive } = await setup(flaky);
    const id = await receive(customer("k1@navy.example"));
    const messageId = uuidv7();
    await expect(replyToConversation(admin, { id, messageId, text: "Hello" })).rejects.toMatchObject({
      code: "email_not_sent",
      status: 502,
      details: { kind: "unknown" },
    });
    const kept = (await getConversation(admin, { id })).messages.find((m) => m.id === messageId);
    expect(kept?.data).toMatchObject({ sending: true });

    // During the first minute the send can still run. After it, the answer says what happened.
    await expect(replyToConversation(admin, { id, messageId, text: "Hello" })).rejects.toMatchObject({
      code: "conflict",
    });
    clock.advance(61_000);
    await expect(replyToConversation(admin, { id, messageId, text: "Hello" })).rejects.toMatchObject({
      code: "email_not_sent",
      details: { kind: "unknown" },
    });
    expect(calls).toBe(1);

    const again = await replyToConversation(admin, { id, messageId: uuidv7(), text: "Hello" });
    expect(again.data).toMatchObject({ direction: "out", providerId: "<ok-2@brevo.example>" });
    expect(calls).toBe(2);
  });

  it("orders the messages by arrival, so a wrong Date header does not change the quote", async () => {
    const mail = fakeMail();
    const { admin, receive } = await setup(mail);
    const id = await receive(customer("o1@navy.example"));
    // The clock of the customer is two years behind.
    await receive(
      customer("o2@navy.example", {
        extra: "Date: Mon, 01 Jan 2024 09:00:00 +0000\nIn-Reply-To: <o1@navy.example>\n",
      }).replace("Can you send the price\nfor 20 seats?", "And the price for 30 seats?"),
    );
    const detail = await getConversation(admin, { id });
    expect(detail.messages.map((m) => m.body)).toEqual([
      "Can you send the price\nfor 20 seats?",
      "And the price for 30 seats?",
    ]);
    expect(detail.preview).toBe("And the price for 30 seats?");

    await replyToConversation(admin, { id, text: "It is $500." });
    expect(mail.sent[0]).toMatchObject({ inReplyTo: "<o2@navy.example>" });
    expect(mail.sent[0]?.text).toContain("> And the price for 30 seats?");
  });

  it("quotes the full text of a long customer message", async () => {
    const mail = fakeMail();
    const { admin, receive } = await setup(mail);
    const long = Array.from({ length: 600 }, (_, n) => `line ${n} of the question`).join("\n");
    const id = await receive(
      customer("l1@navy.example").replace("Can you send the price\nfor 20 seats?", long),
    );
    await replyToConversation(admin, { id, text: "Answer" });
    expect(mail.sent[0]?.text).toContain("> line 599 of the question");
  });

  it("sends each Cc address one time, and not the addresses that the email has already", async () => {
    const mail = fakeMail();
    const { admin, receive } = await setup(mail);
    const id = await receive(customer("cc1@navy.example"));
    const token =
      (await env.DB.prepare("SELECT replyToken FROM conversations").first<{ replyToken: string }>())
        ?.replyToken ?? "";
    await replyToConversation(admin, {
      id,
      text: "Hello",
      cc: ["bob@acme.example", "BOB@acme.example", replyAddress(INBOX, token), INBOX],
    });
    expect(mail.sent[0]?.cc).toEqual([{ name: "", email: "bob@acme.example" }]);
  });

  it("a claim cannot be deleted during the send, and a deleted claim is written again after it", async () => {
    let release = () => {};
    const slow: MailSender = {
      provider: "brevo",
      enabled: true,
      threading: false,
      send: () =>
        new Promise((resolve) => {
          release = () => resolve({ providerId: "<late-1@brevo.example>" });
        }),
    };
    const { admin, clock, receive } = await setup(slow);
    const id = await receive(customer("dd1@navy.example"));
    const messageId = uuidv7();
    const pending = replyToConversation(admin, { id, messageId, text: "Late" });
    await expect.poll(async () => (await getConversation(admin, { id })).messages.length).toBe(2);

    await expect(deleteActivity(admin, { id: messageId })).rejects.toMatchObject({ code: "conflict" });
    clock.advance(61_000);
    await deleteActivity(admin, { id: messageId });
    release();

    expect(await pending).toMatchObject({ id: messageId, data: { providerId: "<late-1@brevo.example>" } });
    const kept = (await getConversation(admin, { id })).messages.find((m) => m.id === messageId);
    expect(kept?.data).not.toHaveProperty("sending");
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
    expect((await bootstrap(admin, {})).inbox).toEqual({
      address: INBOX,
      addresses: [INBOX],
      replyFrom: INBOX,
      source: "secret",
      sending: true,
    });
    const plain = await testCtx("member");
    expect((await bootstrap(plain, {})).inbox).toEqual({
      address: null,
      addresses: [],
      replyFrom: null,
      source: null,
      sending: false,
    });
  });
});

describe("conversations: a reply from a mail program", () => {
  const memberMail = (from: string, cc: string, id: string, auth = DMARC_PASS) => `
${auth}From: Ada Admin <${from}>
To: Grace Hopper <grace@navy.example>
Cc: ${cc}
Subject: Re: Question about the quote
Message-ID: <${id}>
Content-Type: text/plain

It is $400.

> Can you send the price
`;

  it("goes into the conversation when the Cc address has the token", async () => {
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

  it("is a customer message when the sender's domain did not pass DMARC", async () => {
    const { admin, system, receive } = await setup();
    const id = await receive(customer("mp5@navy.example"));
    const address = (await getConversation(admin, { id })).replyAddress ?? "";
    const token = address.slice("inbox+".length, address.indexOf("@"));
    const user = userOf(admin);
    for (const [n, auth] of [
      [6, ""],
      [7, "Authentication-Results: mx.cloudflare.net; spf=pass; dkim=none; dmarc=none\n"],
      [8, "Authentication-Results: evil.example; dmarc=pass\n"],
    ] as const) {
      const forged = memberMail(user.email, address, `mp${n}@acme.example`, auth);
      expect(await receiveInboxEmail(system, inboundMessage(forged, address), token)).toMatchObject({
        status: "received",
        conversationId: id,
      });
    }
    const after = await getConversation(admin, { id });
    expect(after).toMatchObject({ lastDirection: "in", unread: true, assigneeId: null });
    expect(after.messages.filter((m) => m.data?.direction === "out")).toHaveLength(0);
    expect(after.messages.every((m) => m.actorId === null)).toBe(true);
  });
});

describe("conversations: deletes and errors", () => {
  it("a deleted message leaves the inbox list with the message before it", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("x1@navy.example", { extra: "" }));
    await receive(
      customer("x2@navy.example", { extra: "In-Reply-To: <x1@navy.example>\n" }).replace(
        "Can you send the price\nfor 20 seats?",
        "Buy cheap watches",
      ),
    );
    const before = await getConversation(admin, { id });
    expect(before.preview).toBe("Buy cheap watches");
    const newest = before.messages.at(-1);
    const oldest = before.messages[0];
    if (!newest || !oldest) throw new Error("no messages");

    await deleteActivity(admin, { id: newest.id });
    const after = await getConversation(admin, { id });
    expect(after.preview).toBe("Can you send the price for 20 seats?");
    expect(after.lastMessageAt).toBe(oldest.createdAt);

    await deleteActivity(admin, { id: oldest.id });
    expect((await getConversation(admin, { id })).preview).toBe("");
  });

  it("a deleted customer message after a reply leaves the conversation read", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("r1@navy.example"));
    await replyToConversation(admin, { id, text: "Here is the price." });
    await receive(customer("r2@navy.example", { extra: "In-Reply-To: <r1@navy.example>\n" }));
    const before = await getConversation(admin, { id });
    expect(before).toMatchObject({ unread: true, lastDirection: "in" });

    const spam = before.messages.at(-1);
    if (!spam) throw new Error("no message");
    await deleteActivity(admin, { id: spam.id });
    expect(await getConversation(admin, { id })).toMatchObject({
      unread: false,
      lastDirection: "out",
      preview: "Here is the price.",
    });
  });

  it("a person without a name shows with the email address", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("nn1@navy.example", { from: "bob@acme.example" }));
    const bob = await createPerson(admin, { email: "bob@acme.example" });
    await updateConversation(admin, { id, personId: bob.id });
    expect((await getConversation(admin, { id })).personName).toBe("bob@acme.example");
  });

  it("names the field personId when the person does not exist", async () => {
    const { admin, receive } = await setup();
    const id = await receive(customer("p1@navy.example"));
    await expect(updateConversation(admin, { id, personId: uuidv7() })).rejects.toMatchObject({
      code: "validation_failed",
      details: [{ path: "personId" }],
    });
  });
});
