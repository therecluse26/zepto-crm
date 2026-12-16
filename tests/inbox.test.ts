import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { systemPrincipal } from "../src/worker/auth/principal";
import { loadConfig } from "../src/worker/env";
import { createCompany } from "../src/worker/services/companies";
import {
  baseSubject,
  senderVerified,
  inboxRecipient,
  isAutomatic,
  newReplyToken,
  receiveInboxEmail,
  replyAddress,
} from "../src/worker/services/inbox";
import { mergeRecords } from "../src/worker/services/merge";
import { createPerson, deletePerson } from "../src/worker/services/people";
import { search } from "../src/worker/services/search";
import { createActivity, listTimeline, listUnmatchedEmails } from "../src/worker/services/timeline";
import { cost, DMARC_PASS, fakeClock, inboundMessage, testCtx, testEnv } from "./helpers";

const INBOX = "inbox@acme.example";

const count = async (table: string, where = "1 = 1") =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())?.n ?? 0;

interface ConversationRow {
  id: string;
  subject: string;
  status: string;
  personId: string | null;
  contactEmail: string;
  contactName: string;
  replyToken: string;
  unread: number;
  lastDirection: string;
  preview: string;
}

const conversations = async () =>
  (await env.DB.prepare("SELECT * FROM conversations ORDER BY createdAt").all<ConversationRow>()).results;

async function setup(vars: Parameters<typeof testEnv>[0] = {}) {
  const admin = await testCtx("admin");
  const clock = fakeClock();
  const config = loadConfig(testEnv({ INBOX_ADDRESS: INBOX, ...vars }));
  const ctx = await testCtx(systemPrincipal("email"), { config, clock });
  return { admin, ctx, clock };
}

const customer = (
  opts: { from?: string; id?: string; subject?: string; extra?: string; body?: string } = {},
) => `
From: ${opts.from ?? "Grace Hopper <Grace@Navy.example>"}
To: Acme <${INBOX}>
Subject: ${opts.subject ?? "Question about the quote"}
Date: Wed, 18 Nov 2026 09:30:00 -0500
Message-ID: <${opts.id ?? "c-1@navy.example"}>
${opts.extra ?? ""}Content-Type: text/plain; charset=utf-8

${opts.body ?? "Hello,\n\nCan you send the price for 20 seats?"}
`;

describe("inbox helpers", () => {
  it("knows the inbox address with and without a reply token", () => {
    const token = newReplyToken();
    expect(token).toMatch(/^[a-z2-7]{20}$/);
    expect(newReplyToken()).not.toBe(token);
    expect(replyAddress(INBOX, token)).toBe(`inbox+${token}@acme.example`);

    expect(inboxRecipient([INBOX], "Inbox@Acme.example")).toEqual({ token: null });
    expect(inboxRecipient([INBOX], `inbox+${token.toUpperCase()}@acme.example`)).toEqual({ token });
    expect(inboxRecipient([INBOX], "inbox+not-a-token@acme.example")).toEqual({ token: null });
    expect(inboxRecipient([INBOX], "crm@acme.example")).toBeNull();
    expect(inboxRecipient([INBOX], "inbox@other.example")).toBeNull();
    expect(inboxRecipient([], INBOX)).toBeNull();
    // A reply token works at each inbox address.
    expect(inboxRecipient([INBOX, "admin@acme.example"], `admin+${token}@acme.example`)).toEqual({ token });
  });

  it("finds automatic mail", () => {
    const h = (entries: Record<string, string>) => new Headers(entries);
    expect(isAutomatic(h({}))).toBe(false);
    expect(isAutomatic(h({ "Auto-Submitted": "no" }))).toBe(false);
    expect(isAutomatic(h({ "Auto-Submitted": "auto-replied" }))).toBe(true);
    expect(isAutomatic(h({ Precedence: "auto_reply" }))).toBe(true);
    expect(isAutomatic(h({ Precedence: "junk" }))).toBe(true);
    // A customer can write from a group address or a helpdesk tool. These headers do not drop the mail.
    expect(isAutomatic(h({ Precedence: "bulk" }))).toBe(false);
    expect(isAutomatic(h({ Precedence: "list" }))).toBe(false);
    expect(isAutomatic(h({ "List-Id": "Customers <customers.lists.example>" }))).toBe(false);
    expect(isAutomatic(h({ "X-Autoreply": "yes" }))).toBe(true);
    expect(isAutomatic(h({ "Content-Type": 'multipart/report; report-type="delivery-status"' }))).toBe(true);
  });

  it("trusts only the first Authentication-Results header, from Email Routing: DMARC, or DKIM without DMARC", () => {
    const h = (...values: string[]) => {
      const headers = new Headers();
      for (const value of values) headers.append("Authentication-Results", value);
      return headers;
    };
    const cf = "mx.cloudflare.net; spf=pass smtp.mailfrom=ada@acme.example; dkim=none";
    expect(senderVerified(h(`${cf}; dmarc=pass header.from=acme.example`), "acme.example")).toBe(true);
    expect(senderVerified(h(`${cf}; dmarc=pass`), "acme.example")).toBe(true);
    expect(senderVerified(h(), "acme.example")).toBe(false);
    expect(senderVerified(h(`${cf}; dmarc=none header.from=acme.example`), "acme.example")).toBe(false);
    expect(senderVerified(h(`${cf}; dmarc=fail header.from=acme.example`), "acme.example")).toBe(false);
    // The result is for another domain.
    expect(senderVerified(h(`${cf}; dmarc=pass header.from=evil.example`), "acme.example")).toBe(false);
    // A header of the sender comes after the header of Email Routing.
    expect(senderVerified(h(`${cf}; dmarc=fail`, "evil.example; dmarc=pass"), "acme.example")).toBe(false);
    expect(senderVerified(h(`${cf}; spf=pass`, "mx.cloudflare.net; dmarc=pass"), "acme.example")).toBe(false);
    // A domain without a DMARC record proves itself with a DKIM signature of the same domain.
    const dkim = (d: string, dmarc = "none") =>
      `mx.cloudflare.net; spf=pass; dkim=pass header.d=${d}; dmarc=${dmarc}`;
    expect(senderVerified(h(dkim("acme.example")), "acme.example")).toBe(true);
    expect(
      senderVerified(h("mx.cloudflare.net; spf=pass; dkim=pass header.d=acme.example"), "acme.example"),
    ).toBe(true);
    expect(senderVerified(h(dkim("evil.example")), "acme.example")).toBe(false);
    expect(senderVerified(h(dkim("acme.example", "fail")), "acme.example")).toBe(false);
    expect(senderVerified(h(dkim("sub.acme.example")), "acme.example")).toBe(false);
    expect(
      senderVerified(
        h("mx.cloudflare.net; spf=pass smtp.mailfrom=x@acme.example; dmarc=none"),
        "acme.example",
      ),
    ).toBe(false);
    // Another server, and text in a quoted string or a comment.
    expect(senderVerified(h("mx.evil.example; dmarc=pass"), "acme.example")).toBe(false);
    expect(
      senderVerified(
        h('mx.cloudflare.net; spf=pass smtp.mailfrom="x; dmarc=pass"@evil.example; dmarc=fail'),
        "acme.example",
      ),
    ).toBe(false);
    expect(
      senderVerified(
        h("mx.cloudflare.net; spf=pass (a, b; dmarc=pass) smtp.mailfrom=x@evil.example"),
        "acme.example",
      ),
    ).toBe(false);
  });

  it("removes reply and forward prefixes from a subject", () => {
    expect(baseSubject("Re: RE: Fwd: Quote")).toBe("Quote");
    expect(baseSubject("AW: Re[2]: Quote")).toBe("Quote");
    expect(baseSubject("Return policy")).toBe("Return policy");
  });
});

describe("inbox: new conversations", () => {
  it("starts a conversation for an unknown sender, outside of Unmatched email", async () => {
    const { ctx, admin } = await setup();
    const message = inboundMessage(customer({ subject: "Re: Question about the quote" }), INBOX);
    const outcome = await receiveInboxEmail(ctx, message, null);

    expect(outcome).toMatchObject({ status: "received", created: true });
    expect(message.rejected).toBeNull();
    const [row, ...others] = await conversations();
    expect(others).toHaveLength(0);
    expect(row).toMatchObject({
      subject: "Question about the quote",
      status: "open",
      personId: null,
      contactEmail: "grace@navy.example",
      contactName: "Grace Hopper",
      unread: 1,
      lastDirection: "in",
      preview: "Hello, Can you send the price for 20 seats?",
    });
    expect(row?.replyToken).toMatch(/^[a-z2-7]{20}$/);

    const email = await env.DB.prepare("SELECT * FROM activity WHERE kind = 'email'").first();
    expect(email).toMatchObject({
      conversationId: row?.id,
      personId: null,
      actorId: null,
      externalId: "inbox:c-1@navy.example",
      title: "Re: Question about the quote",
    });
    expect(JSON.parse(email?.data as string)).toMatchObject({
      direction: "in",
      from: { name: "Grace Hopper", email: "grace@navy.example" },
      messageId: "c-1@navy.example",
    });
    expect((await listUnmatchedEmails(admin, {})).items).toHaveLength(0);
  });

  it("links the conversation and the email to the person of the sender", async () => {
    const { ctx, admin } = await setup();
    const company = await createCompany(admin, { name: "US Navy" });
    const grace = await createPerson(admin, {
      firstName: "Grace",
      lastName: "Hopper",
      email: "grace@navy.example",
      companyId: company.id,
    });
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);

    expect((await conversations())[0]?.personId).toBe(grace.id);
    const timeline = await listTimeline(admin, { entity: "person", id: grace.id });
    const email = timeline.items.find((i) => i.kind === "email");
    expect(email).toMatchObject({ personId: grace.id, companyId: company.id });
    expect(email?.conversationId).toBe((await conversations())[0]?.id);
  });

  it("drops the same message the second time", async () => {
    const { ctx } = await setup();
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);
    expect(await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null)).toEqual({
      status: "duplicate",
    });
    expect(await count("activity", "kind = 'email'")).toBe(1);
  });

  // Measured on 2026-12-14: a new conversation writes 9 rows, a reply writes 8. See docs/free-tier-budget.md.
  it("writes at most 10 rows for a new conversation and for a reply", async () => {
    const { ctx } = await setup();
    const created = await cost(ctx, () => receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null));
    const token = (await conversations())[0]?.replyToken ?? "";
    const reply = inboundMessage(customer({ id: "c-9@navy.example" }), replyAddress(INBOX, token));
    const replied = await cost(ctx, () => receiveInboxEmail(ctx, reply, token));
    expect(created.written).toBeLessThanOrEqual(10);
    expect(replied.written).toBeLessThanOrEqual(10);
    expect(Math.max(created.read, replied.read)).toBeLessThanOrEqual(15);
  });
});

describe("inbox: replies find their conversation", () => {
  it("by the token of the reply address, and a closed conversation opens again", async () => {
    const { ctx } = await setup();
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);
    const first = (await conversations())[0];
    if (!first) throw new Error("no conversation");
    await env.DB.prepare("UPDATE conversations SET status = 'closed', unread = 0 WHERE id = ?")
      .bind(first.id)
      .run();

    // A colleague of the customer answers. The address has the token; the message has no References.
    const reply = inboundMessage(
      customer({
        from: "Ada <ada@navy.example>",
        id: "c-2@navy.example",
        subject: "Re: Question",
        body: "Me too",
      }),
      replyAddress(INBOX, first.replyToken),
    );
    expect(await receiveInboxEmail(ctx, reply, first.replyToken)).toMatchObject({
      status: "received",
      conversationId: first.id,
      created: false,
    });
    const [row, ...others] = await conversations();
    expect(others).toHaveLength(0);
    expect(row).toMatchObject({
      status: "open",
      unread: 1,
      preview: "Me too",
      contactEmail: "grace@navy.example",
    });
    expect(await count("activity", `conversationId = '${first.id}'`)).toBe(2);
  });

  it("by References when the address has no token", async () => {
    const { ctx } = await setup();
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);
    const reply = inboundMessage(
      customer({
        id: "c-3@navy.example",
        subject: "Re: Question about the quote",
        extra:
          "In-Reply-To: <reply-of-acme@resend.example>\nReferences: <c-1@navy.example> <reply-of-acme@resend.example>\n",
      }),
      INBOX,
    );
    expect(await receiveInboxEmail(ctx, reply, null)).toMatchObject({ status: "received", created: false });
    expect(await count("conversations")).toBe(1);
  });

  it("a token of no conversation starts a new conversation", async () => {
    const { ctx } = await setup();
    const token = newReplyToken();
    const message = inboundMessage(customer(), replyAddress(INBOX, token));
    expect(await receiveInboxEmail(ctx, message, token)).toMatchObject({ status: "received", created: true });
  });
});

describe("inbox: mail that is not accepted", () => {
  it("drops automatic mail without a bounce and without reading the message", async () => {
    const { ctx } = await setup();
    const message = inboundMessage(customer({ extra: "Auto-Submitted: auto-replied\n" }), INBOX);
    const used = await cost(ctx, async () => {
      expect(await receiveInboxEmail(ctx, message, null)).toMatchObject({ status: "ignored" });
    });
    expect(used).toEqual({ read: 0, written: 0 });
    expect(message.rejected).toBeNull();
    expect(message.raw.locked).toBe(false);
  });

  it("drops mail that comes from the inbox address itself", async () => {
    const { ctx } = await setup();
    const message = inboundMessage(customer({ from: `Acme <${INBOX}>` }), INBOX);
    expect(await receiveInboxEmail(ctx, message, null)).toMatchObject({ status: "ignored" });
  });

  it("rejects a message without a sender", async () => {
    const { ctx } = await setup();
    const message = inboundMessage("Subject: hello\n\nNo sender", INBOX);
    expect(await receiveInboxEmail(ctx, message, null)).toMatchObject({ status: "rejected" });
    expect(message.rejected).toContain("no sender");
  });

  it("sends mail of a member to email logging, not to the inbox", async () => {
    const { ctx, admin } = await setup();
    const user = admin.principal.kind === "user" ? admin.principal.user : null;
    await createPerson(admin, { firstName: "Grace", lastName: "Hopper", email: "grace@navy.example" });
    const message = inboundMessage(
      `
${DMARC_PASS}From: ${user?.email}
To: grace@navy.example
Cc: ${INBOX}
Subject: Proposal
Message-ID: <m-1@acme.example>
Content-Type: text/plain

Here it is.
`,
      INBOX,
    );
    expect(await receiveInboxEmail(ctx, message, null)).toMatchObject({
      status: "member",
      outcome: { status: "logged" },
    });
    expect(await count("conversations")).toBe(0);
  });

  it("accepts mail from a group address, such as a Google Group", async () => {
    const { ctx } = await setup();
    const extra = "List-Id: <support.customer.example>\nPrecedence: list\n";
    const message = inboundMessage(customer({ extra }), INBOX);
    expect(await receiveInboxEmail(ctx, message, null)).toMatchObject({ status: "received" });
    expect(await count("conversations")).toBe(1);
  });

  it("a copy of a known message uses no place below the daily cap", async () => {
    const { ctx } = await setup({ INBOX_DAILY_CAP: "1" });
    expect(await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null)).toMatchObject({
      status: "received",
    });
    const copy = await cost(ctx, async () => {
      expect(await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null)).toEqual({
        status: "duplicate",
      });
    });
    expect(copy.written).toBe(0);
  });

  it("rejects mail above the daily cap and accepts it again the next UTC day", async () => {
    const { ctx, clock } = await setup({ INBOX_DAILY_CAP: "2" });
    const send = (n: number) =>
      receiveInboxEmail(ctx, inboundMessage(customer({ id: `cap-${n}@x.example` }), INBOX), null);
    expect(await send(1)).toMatchObject({ status: "received" });
    expect(await send(2)).toMatchObject({ status: "received" });
    const third = inboundMessage(customer({ id: "cap-3@x.example" }), INBOX);
    expect(await receiveInboxEmail(ctx, third, null)).toMatchObject({ status: "rejected" });
    expect(third.rejected).toContain("no more email today");
    expect(third.raw.locked).toBe(false);

    clock.advance(24 * 3_600_000);
    expect(await send(4)).toMatchObject({ status: "received" });
  });

  it("has no cap with INBOX_DAILY_CAP=0", async () => {
    const { ctx } = await setup({ INBOX_DAILY_CAP: "0" });
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);
    expect(await count("settings", "key = 'inboxDay'")).toBe(0);
  });

  it("rejects everything when no inbox address is configured", async () => {
    const admin = await testCtx("admin");
    const ctx = await testCtx(systemPrincipal("email"), { config: loadConfig(testEnv()) });
    const message = inboundMessage(customer(), INBOX);
    expect(await receiveInboxEmail(ctx, message, null)).toMatchObject({ status: "rejected" });
    expect(admin).toBeTruthy();
  });
});

describe("inbox: links and search", () => {
  it("a colleague of the customer does not become the person of the conversation", async () => {
    const { ctx, admin } = await setup();
    await createPerson(admin, { firstName: "Bob", lastName: "Colleague", email: "bob@navy.example" });
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);
    const token = (await conversations())[0]?.replyToken ?? "";
    const colleague = customer({ from: "Bob Colleague <bob@navy.example>", id: "c-2@navy.example" });
    expect(
      await receiveInboxEmail(ctx, inboundMessage(colleague, replyAddress(INBOX, token)), token),
    ).toMatchObject({ status: "received", created: false });
    expect((await conversations())[0]).toMatchObject({ personId: null, contactEmail: "grace@navy.example" });
  });

  it("search skips inbox emails without a record, so they use no place of the limit", async () => {
    const { ctx, admin } = await setup();
    const ivy = await createPerson(admin, { firstName: "Ivy", lastName: "Note" });
    await createActivity(admin, {
      kind: "note",
      entity: "person",
      recordId: ivy.id,
      body: "Invoice for March",
    });
    for (const n of [1, 2, 3]) {
      const mail = customer({
        from: `u${n}@unknown.example`,
        id: `s${n}@unknown.example`,
        body: "Invoice please",
      });
      await receiveInboxEmail(ctx, inboundMessage(mail, INBOX), null);
    }
    const { hits } = await search(admin, { q: "invoice", types: "note", limit: 2 });
    expect(hits.map((hit) => hit.id)).toEqual([ivy.id]);
  });
});

describe("inbox: people change", () => {
  it("a deleted person leaves the conversation and its emails in place", async () => {
    const { ctx, admin } = await setup();
    const grace = await createPerson(admin, {
      firstName: "Grace",
      lastName: "Hopper",
      email: "grace@navy.example",
    });
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);
    await deletePerson(admin, { id: grace.id });

    expect((await conversations())[0]?.personId).toBeNull();
    expect(
      await count("activity", "kind = 'email' AND conversationId IS NOT NULL AND personId IS NULL"),
    ).toBe(1);
  });

  it("a merge moves the conversation to the kept person", async () => {
    const { ctx, admin } = await setup();
    const keep = await createPerson(admin, {
      firstName: "Grace",
      lastName: "Hopper",
      email: "grace.h@navy.example",
    });
    const remove = await createPerson(admin, {
      firstName: "Grace",
      lastName: "H",
      email: "grace@navy.example",
    });
    await receiveInboxEmail(ctx, inboundMessage(customer(), INBOX), null);
    await mergeRecords(admin, { entity: "person", keepId: keep.id, removeId: remove.id });

    expect((await conversations())[0]?.personId).toBe(keep.id);
  });
});
