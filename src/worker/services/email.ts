import PostalMime, { addressParser, type Address, type Email } from "postal-mime";
import { EMAIL_HTML_MAX, EMAIL_MAX_BYTES, EMAIL_MAX_PEOPLE, EMAIL_TEXT_MAX } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { EmailAddress } from "../../shared/types";
import { sha256Hex } from "../auth/crypto";
import type { Ctx } from "../context";
import type { InboundMail } from "../platform/ports";
import { sql, type Sql } from "../platform/sql";
import { activityInsert } from "./activity-log";
import { emit } from "./events";
import { authoredQuery, timelineFromRow } from "./timeline";

/**
 * Email logging. See docs/decisions.md D-43, D-44 and D-108 to D-112.
 *
 * A user sends a copy of an email to the address of the CRM:
 * - as BCC (or To, or Cc) of an email to a customer: the email goes on the timeline of each recipient
 *   who is a person in the CRM;
 * - as a forward of an email from a customer: the email goes on the timeline of the first sender.
 * An email that matches no person goes to the list of unmatched email. A user links it by hand.
 */

export type EmailOutcome =
  | { status: "rejected"; reason: string }
  | { status: "duplicate" }
  | { status: "logged"; activityIds: string[] }
  | { status: "unmatched"; activityId: string };

const ADDRESS = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const FORWARD_MARK =
  /^[>\s]*(?:-{2,}\s*(?:Forwarded message|Original Message)\s*-{2,}|Begin forwarded message:|_{10,})\s*$/im;

function mailbox(value: string): EmailAddress | null {
  const cleaned = value.replace(/\[mailto:([^\]]+)\]/i, "<$1>");
  const found = ADDRESS.exec(cleaned);
  if (!found) return null;
  const name = cleaned
    .slice(0, found.index)
    .replace(/["'<>*]/g, "")
    .trim();
  return { name: name.slice(0, 200), email: found[0].toLowerCase() };
}

/**
 * Reads the sender and the recipients of the first email from the text of a forward. Mail programs
 * write a small header block there, for example after `---------- Forwarded message ---------`.
 * Returns null if the text has no such block with an address in the `From:` line.
 */
export function forwardedHeader(text: string): { from: EmailAddress; to: EmailAddress[] } | null {
  const mark = FORWARD_MARK.exec(text);
  const block = (mark ? text.slice(mark.index) : text).slice(0, 4000);
  const line = (name: string) =>
    new RegExp(`^[>\\s]*\\*?${name}:\\*?[ \\t]*(.+)$`, "im").exec(block)?.[1] ?? "";
  const from = mailbox(line("From"));
  if (!from) return null;
  const to = line("To")
    .split(/[,;]/)
    .flatMap((part) => mailbox(part) ?? [])
    .slice(0, 20);
  return { from, to };
}

export function flatten(list: Address[] | undefined): EmailAddress[] {
  const out: EmailAddress[] = [];
  for (const entry of list ?? []) {
    for (const box of entry.group ?? [entry]) {
      if (box.address) out.push({ name: box.name.slice(0, 200), email: box.address.trim().toLowerCase() });
    }
  }
  return out.slice(0, 20);
}

/** Reads the start of the message. The rest of a large message is not read. */
async function readCapped(stream: ReadableStream<Uint8Array>, cap: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const out = new Uint8Array(cap);
  let size = 0;
  while (size < cap) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, cap - size);
    out.set(part, size);
    size += part.length;
  }
  await reader.cancel().catch(() => undefined);
  return out.subarray(0, size);
}

/** A message that was read to `EMAIL_MAX_BYTES` and parsed. */
export interface ReadMessage {
  parsed: Email;
  text: string;
  subject: string;
  /** Without angle brackets. Empty when the message has none. */
  messageId: string;
  /** Not a number when the `Date` header is missing or not valid. */
  sentAt: number;
  /** What `activity.data` keeps of the body: a flag for a cut message, the HTML, the attachment names. */
  bodyData: { truncated?: true; html?: string; attachments?: { name: string; type: string }[] };
}

export async function readMessage(mail: InboundMail): Promise<ReadMessage> {
  const bytes = await readCapped(mail.raw, EMAIL_MAX_BYTES);
  const truncated = mail.rawSize > bytes.length;
  const parsed = await PostalMime.parse(bytes, { maxNestingDepth: 10, maxPartCount: 100 });
  // postal-mime makes HTML from plain text when the message has no HTML part. That copy is not stored.
  const hasHtmlPart = /content-type:\s*text\/html/i.test(new TextDecoder("latin1").decode(bytes));
  const html = hasHtmlPart ? (parsed.html ?? "") : "";
  return {
    parsed,
    text: (parsed.text ?? "").trim(),
    subject: (parsed.subject ?? "").trim().slice(0, 300),
    messageId: (parsed.messageId ?? "").replace(/[<>\s]/g, "").slice(0, 300),
    sentAt: Date.parse(parsed.date ?? ""),
    bodyData: {
      ...(truncated ? { truncated: true } : {}),
      ...(html !== "" && html.length <= EMAIL_HTML_MAX ? { html } : {}),
      ...(parsed.attachments.length > 0
        ? {
            attachments: parsed.attachments
              .slice(0, 20)
              .map((a) => ({ name: (a.filename ?? "file").slice(0, 200), type: a.mimeType })),
          }
        : {}),
    },
  };
}

/** The time of an email: its `Date` header, unless that is missing or more than one hour in the future. */
export function emailTime(sentAt: number, now: number): number {
  return Number.isNaN(sentAt) || sentAt > now + 3_600_000 ? now : sentAt;
}

export const peopleQuery = (addresses: string[]): Sql => {
  const list = JSON.stringify(addresses);
  return sql`SELECT id, companyId FROM people WHERE email IN (SELECT value FROM json_each(${list}))
    UNION SELECT p.id, p.companyId FROM person_emails pe JOIN people p ON p.id = pe.personId
      WHERE pe.email IN (SELECT value FROM json_each(${list}))
    LIMIT ${EMAIL_MAX_PEOPLE}`;
};

export async function logInboundEmail(ctx: Ctx, mail: InboundMail): Promise<EmailOutcome> {
  const reject = (reason: string): EmailOutcome => {
    mail.reject(reason);
    return { status: "rejected", reason };
  };

  // The sender check uses only the header. The message is not read for a stranger.
  const sender = flatten(addressParser(mail.headers.get("from") ?? ""))[0];
  if (!sender) return reject("The message has no sender");
  const user = await ctx.db.first<{ id: string; name: string; email: string }>(
    sql`SELECT id, name, email FROM users WHERE email = ${sender.email} AND status = 'active'`,
  );
  if (!user) return reject("This address accepts email only from users of the CRM");

  const message = await readMessage(mail);
  const { parsed, text } = message;
  const now = ctx.clock.now();

  const own = new Set([user.email, mail.to.trim().toLowerCase()]);
  const to = flatten(parsed.to);
  const cc = flatten(parsed.cc);
  const others = [...to, ...cc].filter((a) => !own.has(a.email));
  let subject = message.subject;
  const me: EmailAddress = { name: user.name, email: user.email };

  let direction: "in" | "out" = "out";
  let from = me;
  let recipients = { to: to.filter((a) => a.email !== mail.to.trim().toLowerCase()), cc };
  let candidates = others.map((a) => a.email);
  let forwarded = false;
  if (others.length === 0) {
    // The user sent the message only to the CRM: a forward.
    const header = forwardedHeader(text);
    forwarded = header !== null;
    subject = subject.replace(/^(?:fwd?|wg|tr):\s*/i, "");
    if (header && header.from.email !== user.email) {
      direction = "in";
      from = header.from;
      recipients = { to: [me], cc: [] };
      candidates = [header.from.email];
    } else if (header) {
      // The user forwarded an email that the user wrote.
      recipients = { to: header.to, cc: [] };
      candidates = header.to.map((a) => a.email).filter((address) => !own.has(address));
    }
  }
  candidates = [...new Set(candidates)].slice(0, 20);

  const messageId = message.messageId;
  const externalId = `mail:${messageId || (await sha256Hex(`${sender.email}|${parsed.date ?? ""}|${subject}`))}`;
  const [seen, people] = await ctx.db.batch([
    sql`SELECT 1 AS found FROM activity WHERE externalId = ${externalId}`,
    peopleQuery(candidates),
  ]);
  if (seen?.rows[0]) return { status: "duplicate" };

  const data = {
    direction,
    from,
    to: recipients.to,
    cc: recipients.cc,
    messageId: messageId || null,
    ...(forwarded ? { forwarded: true } : {}),
    ...message.bodyData,
  };
  const entry = {
    kind: "email",
    occurredAt: emailTime(message.sentAt, now),
    title: subject === "" ? "(no subject)" : subject,
    body: text.slice(0, EMAIL_TEXT_MAX) || null,
    data,
    actorId: user.id,
  };

  const matches = (people?.rows ?? []) as { id: string; companyId: string | null }[];
  const targets: { id: string; companyId: string | null }[] | [null] = matches.length > 0 ? matches : [null];
  const ids = targets.map(() => uuidv7(now));
  try {
    const results = await ctx.db.batch([
      ...targets.map((person, i) =>
        activityInsert(ctx, {
          ...entry,
          id: ids[i],
          personId: person?.id ?? null,
          companyId: person?.companyId ?? null,
          // One email can be on the timeline of many people. Only the first row has the plain ID.
          externalId: i === 0 ? externalId : `${externalId}#${i}`,
        }),
      ),
      ...ids.map((id) => authoredQuery(id)),
    ]);
    if (matches.length > 0) {
      for (const result of results.slice(targets.length)) {
        const row = result.rows[0];
        if (!row) continue;
        const item = timelineFromRow(row);
        emit(ctx, "activity.created", { activity: { ...item, data: { ...item.data, html: undefined } } });
      }
    }
  } catch (err) {
    // The same message came two times at the same moment.
    if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) return { status: "duplicate" };
    throw err;
  }
  const first = ids[0] ?? "";
  return matches.length > 0
    ? { status: "logged", activityIds: ids }
    : { status: "unmatched", activityId: first };
}
