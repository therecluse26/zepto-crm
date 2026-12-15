import { addressParser } from "postal-mime";
import { EMAIL_TEXT_MAX, INBOX_PREVIEW_MAX } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { sha256Hex } from "../auth/crypto";
import { utcDay, type Ctx } from "../context";
import type { InboundMail } from "../platform/ports";
import { sql } from "../platform/sql";
import { activityInsert } from "./activity-log";
import { emailTime, flatten, logInboundEmail, peopleQuery, readMessage, type EmailOutcome } from "./email";
import { emit } from "./events";
import { authoredQuery, timelineFromRow } from "./timeline";
import type { InboxSettings } from "../../shared/types";
import { loadInbox } from "./inbox-addresses";

/**
 * The shared inbox: email that customers send to the inbox address. See docs/plans/email-inbox.md.
 *
 * - Mail from any sender is accepted, up to a daily cap.
 * - Mail from a member with a reply token is a reply in that conversation. Other mail from a member goes
 *   to email logging.
 * - Automatic mail (out-of-office replies, delivery reports) is dropped without a bounce.
 * - A message finds its conversation by the `+token` of the recipient address, then by `References`.
 *   Otherwise it starts a new conversation.
 */

export type InboxOutcome =
  | { status: "rejected"; reason: string }
  | { status: "ignored"; reason: string }
  | { status: "duplicate" }
  | { status: "received"; conversationId: string; activityId: string; created: boolean }
  | { status: "member"; outcome: EmailOutcome };

/** The alphabet of a reply token: lowercase only, because some mail servers change the case of an address. */
const TOKEN_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const TOKEN_LENGTH = 20;
const TOKEN = new RegExp(`^[${TOKEN_ALPHABET}]{${TOKEN_LENGTH}}$`);

/** 20 characters of 5 random bits each: 100 bits. */
export function newReplyToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_LENGTH));
  return Array.from(bytes, (b) => TOKEN_ALPHABET[b & 31]).join("");
}

/** `inbox+<token>@domain` for the address `inbox@domain`. */
export function replyAddress(inbox: string, token: string): string {
  const at = inbox.lastIndexOf("@");
  return `${inbox.slice(0, at)}+${token}${inbox.slice(at)}`;
}

/**
 * Null when the envelope recipient is not the inbox address. Otherwise the reply token of its `+` part,
 * or null when the part is missing or is not a token.
 */
export function inboxRecipient(inbox: readonly string[], to: string): { token: string | null } | null {
  const address = to.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at < 1) return null;
  const local = address.slice(0, at);
  const plus = local.indexOf("+");
  const base = plus === -1 ? local : local.slice(0, plus);
  // A reply token works at each inbox address, so a change of the reply-from address breaks no thread.
  if (!inbox.includes(`${base}${address.slice(at)}`)) return null;
  const detail = plus === -1 ? "" : local.slice(plus + 1);
  return { token: TOKEN.test(detail) ? detail : null };
}

/** True for an out-of-office reply, a delivery report and other mail that no person wrote. RFC 3834. */
export function isAutomatic(headers: Headers): boolean {
  const submitted = (headers.get("auto-submitted") ?? "").trim().toLowerCase();
  if (submitted !== "" && submitted !== "no") return true;
  // `bulk` and `list` (and `List-Id`) stay: a customer can write from a group address or a helpdesk tool.
  if (/^(junk|auto_reply)$/i.test((headers.get("precedence") ?? "").trim())) return true;
  if (headers.has("x-autoreply") || headers.has("x-autorespond")) return true;
  const type = headers.get("content-type") ?? "";
  return /multipart\/report/i.test(type) && /report-type\s*=\s*"?delivery-status/i.test(type);
}

/**
 * True when Email Routing proved that the `From` domain sent the message: DMARC passed, or a DKIM signature
 * of that domain passed. Email Routing puts its own `Authentication-Results` header first (RFC 8601). A
 * sender can add more of these headers, so only the first one counts, and only from `mx.cloudflare.net`.
 * SPF alone does not count: it proves the envelope domain, not the `From` domain.
 */
export function senderVerified(headers: Headers, domain: string): boolean {
  // `Headers` joins repeated headers with ", ". Quoted strings and comments can hold commas and
  // semicolons, so they go first. Then the first comma ends the header of Cloudflare.
  let value = (headers.get("authentication-results") ?? "").replace(/"(?:[^"\\]|\\.)*"/g, '""');
  for (let before = ""; before !== value;) {
    before = value;
    value = value.replace(/\([^()]*\)/g, " ");
  }
  const parts = (value.split(",")[0] ?? "").split(";").map((part) => part.trim().toLowerCase());
  if (parts[0]?.split(/\s+/)[0] !== "mx.cloudflare.net") return false;
  const own = domain.toLowerCase();
  const property = (part: string, name: string) =>
    new RegExp(`(?:^|\\s)${name.replace(".", "\\.")}\\s*=\\s*([^\\s;]+)`).exec(part)?.[1];

  const dmarc = parts.find((part) => /^dmarc\s*=/.test(part));
  const result = dmarc ? /^dmarc\s*=\s*([a-z]+)/.exec(dmarc)?.[1] : "none";
  if (result === "pass") {
    const from = dmarc ? property(dmarc, "header.from") : undefined;
    return from === undefined || from === own;
  }
  // `fail`, `temperror` and the other results refuse. Only a domain without a DMARC record (`none`) can
  // prove itself with a DKIM signature of the same domain.
  if (result !== "none") return false;
  return parts.some((part) => /^dkim\s*=\s*pass\b/.test(part) && property(part, "header.d") === own);
}

/** The subject without `Re:`, `Fwd:` and the same prefixes of other languages. */
export function baseSubject(subject: string): string {
  return subject.replace(/^(?:\s*(?:re|fwd?|aw|wg|tr|sv|vs)\s*(?:\[\d+\])?\s*:\s*)+/i, "").trim();
}

/** The `Message-ID` values of `In-Reply-To` and `References`, without angle brackets. The last 20. */
function referencedIds(inReplyTo: string | undefined, references: string | undefined): string[] {
  const ids = [...`${references ?? ""} ${inReplyTo ?? ""}`.matchAll(/<([^<>\s]{1,300})>/g)].map(
    (m) => m[1] ?? "",
  );
  return [...new Set(ids.filter(Boolean))].slice(-20);
}

/**
 * Counts one email against the daily cap, in one statement. False when the cap for today is reached.
 * The counter is the settings row `inboxDay`: `{ "day": "YYYY-MM-DD", "count": n }`.
 */
async function claimToday(ctx: Ctx): Promise<boolean> {
  const cap = ctx.config.inboxDailyCap;
  if (cap === 0) return true;
  const day = utcDay(ctx.clock.now());
  const row = await ctx.db.first(
    sql`INSERT INTO settings (key, value) VALUES ('inboxDay', json_object('day', ${day}, 'count', 1))
        ON CONFLICT (key) DO UPDATE SET value = CASE WHEN json_extract(settings.value, '$.day') = ${day}
            THEN json_set(settings.value, '$.count', json_extract(settings.value, '$.count') + 1)
            ELSE excluded.value END
          WHERE json_extract(settings.value, '$.day') IS NOT ${day}
            OR json_extract(settings.value, '$.count') < ${cap}
        RETURNING value`,
  );
  return row !== null;
}

interface Thread {
  id: string;
  personId: string | null;
  companyId: string | null;
}

/** The email of a member, sent from a mail program with the reply address in Cc. */
async function memberReply(
  ctx: Ctx,
  mail: InboundMail,
  thread: Thread,
  member: { id: string; name: string; email: string },
): Promise<InboxOutcome> {
  const message = await readMessage(mail);
  const { parsed, text } = message;
  const now = ctx.clock.now();
  const externalId = `inbox:${
    message.messageId || (await sha256Hex(`${member.email}|${parsed.date ?? ""}|${message.subject}`))
  }`;
  if (await ctx.db.first(sql`SELECT 1 AS found FROM activity WHERE externalId = ${externalId}`)) {
    return { status: "duplicate" };
  }
  const activityId = uuidv7(now);
  // The member's mail program quotes the earlier messages. The preview shows the start of the new text.
  const preview = text.replace(/\s+/g, " ").slice(0, INBOX_PREVIEW_MAX);
  try {
    const results = await ctx.db.batch([
      activityInsert(ctx, {
        id: activityId,
        kind: "email",
        occurredAt: emailTime(message.sentAt, now),
        title: message.subject === "" ? "(no subject)" : message.subject,
        body: text.slice(0, EMAIL_TEXT_MAX) || null,
        data: {
          direction: "out",
          source: "mail_program",
          from: { name: member.name, email: member.email },
          to: flatten(parsed.to),
          cc: flatten(parsed.cc),
          messageId: message.messageId || null,
          ...message.bodyData,
        },
        actorId: member.id,
        personId: thread.personId,
        companyId: thread.companyId,
        externalId,
        conversationId: thread.id,
      }),
      sql`UPDATE conversations SET lastMessageAt = ${now}, lastDirection = 'out', unread = 0, preview = ${preview},
            assigneeId = COALESCE(assigneeId, ${member.id}), updatedAt = ${now}
          WHERE id = ${thread.id}`,
      authoredQuery(activityId),
    ]);
    const row = results[2]?.rows[0];
    if (row && thread.personId) {
      const item = timelineFromRow(row);
      emit(ctx, "activity.created", { activity: { ...item, data: { ...item.data, html: undefined } } });
    }
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed: activity/i.test(err.message)) {
      return { status: "duplicate" };
    }
    throw err;
  }
  return { status: "received", conversationId: thread.id, activityId, created: false };
}

export async function receiveInboxEmail(
  ctx: Ctx,
  mail: InboundMail,
  token: string | null,
  /** The addresses in effect. The email handler has them already; without them, this reads them. */
  settings?: InboxSettings,
): Promise<InboxOutcome> {
  const reject = (reason: string): InboxOutcome => {
    mail.reject(reason);
    return { status: "rejected", reason };
  };
  const inbox = (settings ?? (await loadInbox(ctx))).addresses;
  if (inbox.length === 0) return reject("This address does not accept email");

  // These checks use only the headers. The message is not read yet.
  const senders = flatten(addressParser(mail.headers.get("from") ?? ""));
  const sender = senders[0];
  if (!sender) return reject("The message has no sender");
  if (inbox.includes(sender.email)) {
    return { status: "ignored", reason: "The message comes from the inbox itself" };
  }
  if (isAutomatic(mail.headers)) return { status: "ignored", reason: "The message is automatic" };

  // The `From` header can be forged. Mail counts as the mail of a member only when Email Routing proved
  // the domain (D-147). Other mail with the address of a member is a customer message.
  const domain = sender.email.slice(sender.email.lastIndexOf("@") + 1);
  const member =
    senders.length === 1 && senderVerified(mail.headers, domain)
      ? await ctx.db.first<{ id: string; name: string }>(
          sql`SELECT id, name FROM users WHERE email = ${sender.email} AND status = 'active'`,
        )
      : null;
  if (member) {
    // A member who answers from a mail program puts `inbox+<token>@…` in Cc. The email is then a
    // reply in that conversation. Without a token, the email goes to email logging.
    const thread = token
      ? await ctx.db.first<Thread>(
          sql`SELECT id, personId, (SELECT companyId FROM people WHERE id = c.personId) AS companyId
              FROM conversations c WHERE replyToken = ${token}`,
        )
      : null;
    if (!thread) return { status: "member", outcome: await logInboundEmail(ctx, mail) };
    return memberReply(ctx, mail, thread, { id: member.id, name: member.name, email: sender.email });
  }
  // A copy of a message that is here already does not use a place below the daily cap. The check after
  // the cap stays, for two copies at the same moment and for a message without a `Message-ID`.
  const headerId = (mail.headers.get("message-id") ?? "").replace(/[<>\s]/g, "").slice(0, 300);
  if (headerId !== "") {
    const known = await ctx.db.first(
      sql`SELECT 1 AS found FROM activity WHERE externalId = ${`inbox:${headerId}`}`,
    );
    if (known) return { status: "duplicate" };
  }
  if (!(await claimToday(ctx))) return reject("This inbox accepts no more email today. Try again tomorrow.");

  const message = await readMessage(mail);
  const { parsed, text } = message;
  const now = ctx.clock.now();
  const externalId = `inbox:${
    message.messageId || (await sha256Hex(`${sender.email}|${parsed.date ?? ""}|${message.subject}`))
  }`;
  const refs = JSON.stringify(referencedIds(parsed.inReplyTo, parsed.references));

  const [byToken, byRef, seen, people] = await ctx.db.batch([
    sql`SELECT id, personId, (SELECT companyId FROM people WHERE id = c.personId) AS companyId
        FROM conversations c WHERE replyToken = ${token ?? ""}`,
    sql`SELECT c.id, c.personId, (SELECT companyId FROM people WHERE id = c.personId) AS companyId
        FROM activity a JOIN conversations c ON c.id = a.conversationId
        WHERE a.externalId IN (SELECT 'inbox:' || value FROM json_each(${refs})) AND a.conversationId IS NOT NULL
        ORDER BY a.occurredAt DESC LIMIT 1`,
    sql`SELECT 1 AS found FROM activity WHERE externalId = ${externalId}`,
    peopleQuery([sender.email]),
  ]);
  if (seen?.rows[0]) return { status: "duplicate" };

  const thread = (byToken?.rows[0] ?? byRef?.rows[0] ?? null) as Thread | null;
  const person = (people?.rows[0] ?? null) as { id: string; companyId: string | null } | null;
  // The sender's own person first. A colleague of the customer without a person writes into the
  // conversation of the customer, so the message goes on that timeline.
  const personId = person?.id ?? thread?.personId ?? null;
  const companyId = person ? person.companyId : (thread?.companyId ?? null);

  const conversationId = thread?.id ?? uuidv7(now);
  const activityId = uuidv7(now);
  const subject = message.subject === "" ? "(no subject)" : message.subject;
  const preview = text.replace(/\s+/g, " ").slice(0, INBOX_PREVIEW_MAX);

  const conversationWrite = thread
    ? sql`UPDATE conversations SET status = 'open', unread = 1, lastMessageAt = ${now}, lastDirection = 'in',
            preview = ${preview}, updatedAt = ${now},
            -- Only the contact fills an empty person link. A colleague in Cc is not the customer.
            personId = CASE WHEN contactEmail = ${sender.email} THEN COALESCE(personId, ${person?.id ?? null})
              ELSE personId END
          WHERE id = ${thread.id}`
    : sql`INSERT INTO conversations (id, subject, status, personId, contactEmail, contactName, replyToken, unread,
            lastMessageAt, lastDirection, preview, createdAt, updatedAt)
          VALUES (${conversationId}, ${baseSubject(subject) || subject}, 'open', ${personId}, ${sender.email},
            ${sender.name}, ${newReplyToken()}, 1, ${now}, 'in', ${preview}, ${now}, ${now})`;

  try {
    const results = await ctx.db.batch([
      conversationWrite,
      activityInsert(ctx, {
        id: activityId,
        kind: "email",
        occurredAt: emailTime(message.sentAt, now),
        title: subject,
        body: text.slice(0, EMAIL_TEXT_MAX) || null,
        data: {
          direction: "in",
          source: "inbox",
          from: sender,
          to: flatten(parsed.to),
          cc: flatten(parsed.cc),
          messageId: message.messageId || null,
          ...message.bodyData,
        },
        actorId: null,
        personId,
        companyId,
        externalId,
        conversationId,
      }),
      authoredQuery(activityId),
    ]);
    const row = results[2]?.rows[0];
    if (row && personId) {
      const item = timelineFromRow(row);
      emit(ctx, "activity.created", { activity: { ...item, data: { ...item.data, html: undefined } } });
    }
  } catch (err) {
    // The same message came two times at the same moment.
    if (err instanceof Error && /UNIQUE constraint failed: activity/i.test(err.message)) {
      return { status: "duplicate" };
    }
    throw err;
  }
  return { status: "received", conversationId, activityId, created: !thread };
}
