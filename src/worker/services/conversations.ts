import { z } from "zod";
import {
  CONVERSATION_MESSAGES_MAX,
  INBOX_PREVIEW_MAX,
  REPLY_CC_MAX,
  REPLY_SEND_WINDOW_MS,
  REPLY_TEXT_MAX,
} from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { personName } from "../../shared/normalize";
import type { Conversation, ConversationDetail, EmailAddress, Page, TimelineItem } from "../../shared/types";
import type { Ctx } from "../context";
import { decodeCursor, encodeCursor } from "../db/cursor";
import { AppError, forbidden, notFound } from "../errors";
import { MailSendError, type MailErrorKind } from "../platform/ports";
import { join, sql, type Sql } from "../platform/sql";
import { activityInsert, type ActivityEntry } from "./activity-log";
import { loadWorkspace } from "./bootstrap";
import { emit } from "./events";
import { replyAddress } from "./inbox";
import { inboxAddressesQuery, resolveInbox } from "./inbox-addresses";
import { invalidField } from "./records/common";
import { defineService } from "./service";
import { authoredQuery, conversationMessagesQuery, resolveLinks, timelineFromRow } from "./timeline";
import { zCursor, zEmail, zId, zLimit, zText } from "./zod";

/** The shared inbox: list, read, assign, close and answer conversations. See docs/plans/email-inbox.md. */

const SELECT = sql`c.id, c.subject, c.status, c.assigneeId, c.personId, c.contactEmail, c.contactName, c.unread,
  c.lastMessageAt, c.lastDirection, c.preview, c.createdAt, c.updatedAt,
  (SELECT json_object('firstName', p.firstName, 'lastName', p.lastName, 'email', p.email)
    FROM people p WHERE p.id = c.personId) AS person`;

function conversationFromRow(row: Record<string, unknown>): Conversation {
  const person =
    typeof row.person === "string" ? (JSON.parse(row.person) as Parameters<typeof personName>[0]) : null;
  return {
    id: row.id as string,
    subject: row.subject as string,
    status: row.status as Conversation["status"],
    assigneeId: (row.assigneeId as string | null) ?? null,
    personId: (row.personId as string | null) ?? null,
    personName: person ? personName(person) : null,
    contactEmail: row.contactEmail as string,
    contactName: row.contactName as string,
    unread: row.unread === 1,
    lastMessageAt: row.lastMessageAt as number,
    lastDirection: row.lastDirection as Conversation["lastDirection"],
    preview: row.preview as string,
    createdAt: row.createdAt as number,
    updatedAt: row.updatedAt as number,
  };
}

const cursorSchema = z.object({ t: z.number(), id: z.string() });

export const listConversations = defineService({
  name: "conversations.list",
  summary:
    "Lists the conversations of the shared inbox with one status, newest message first. `assigneeId` is a user ID or `none`.",
  permission: "records.read",
  input: z.object({
    status: z.enum(["open", "closed"]).default("open"),
    assigneeId: z.union([zId, z.literal("none")]).optional(),
    cursor: zCursor,
    limit: zLimit,
  }),
  run: async (ctx, input): Promise<Page<Conversation>> => {
    const cursor = decodeCursor(input.cursor, cursorSchema);
    const after = cursor ? sql`AND (c.lastMessageAt, c.id) < (${cursor.t}, ${cursor.id})` : sql``;
    const who =
      input.assigneeId === undefined
        ? sql``
        : input.assigneeId === "none"
          ? sql`AND c.assigneeId IS NULL`
          : sql`AND c.assigneeId = ${input.assigneeId}`;
    const rows = await ctx.db.all(
      sql`SELECT ${SELECT} FROM conversations c WHERE c.status = ${input.status} ${who} ${after}
          ORDER BY c.lastMessageAt DESC, c.id DESC LIMIT ${input.limit + 1}`,
    );
    const page = rows.slice(0, input.limit).map(conversationFromRow);
    const last = page[page.length - 1];
    return {
      items: page,
      nextCursor:
        rows.length > input.limit && last ? encodeCursor({ t: last.lastMessageAt, id: last.id }) : null,
    };
  },
});

async function loadDetail(ctx: Ctx, id: string): Promise<ConversationDetail> {
  const [conversation, messages, saved] = await ctx.db.batch([
    sql`SELECT ${SELECT}, c.replyToken FROM conversations c WHERE c.id = ${id}`,
    conversationMessagesQuery(id, CONVERSATION_MESSAGES_MAX),
    inboxAddressesQuery(),
  ]);
  const row = conversation?.rows[0];
  if (!row) throw notFound("The conversation");
  const inbox = resolveInbox(ctx.config, saved?.rows[0]?.value).replyFrom;
  return {
    ...conversationFromRow(row),
    replyAddress: inbox ? replyAddress(inbox, row.replyToken as string) : null,
    messages: (messages?.rows ?? []).map(timelineFromRow).reverse(),
  };
}

export const getConversation = defineService({
  name: "conversations.get",
  summary:
    "Returns one conversation with its newest 200 messages, oldest first. It does not mark it as read.",
  permission: "records.read",
  input: z.object({ id: zId }),
  run: (ctx, { id }) => loadDetail(ctx, id),
});

export const updateConversation = defineService({
  name: "conversations.update",
  summary:
    "Changes the status, the assigned member, the read flag or the person of a conversation. A new person also gets the emails of the conversation that have no person.",
  permission: "records.write",
  input: z.object({
    id: zId,
    status: z.enum(["open", "closed"]).optional(),
    assigneeId: zId.nullable().optional(),
    unread: z.boolean().optional(),
    personId: zId.optional(),
  }),
  run: async (ctx, input): Promise<Conversation> => {
    const current = await ctx.db.first<{ personId: string | null }>(
      sql`SELECT personId FROM conversations WHERE id = ${input.id}`,
    );
    if (!current) throw notFound("The conversation");
    if (input.assigneeId) {
      const user = await ctx.db.first(
        sql`SELECT 1 AS found FROM users WHERE id = ${input.assigneeId} AND status = 'active'`,
      );
      if (!user) throw invalidField("assigneeId", "This member does not exist or is disabled");
    }
    const links = input.personId ? await resolveLinks(ctx, "person", input.personId, "personId") : null;
    const now = ctx.clock.now();
    const set: Sql[] = [];
    if (input.status !== undefined) set.push(sql`status = ${input.status}`);
    if (input.assigneeId !== undefined) set.push(sql`assigneeId = ${input.assigneeId}`);
    if (input.unread !== undefined) set.push(sql`unread = ${input.unread ? 1 : 0}`);
    if (links) set.push(sql`personId = ${links.personId}`);
    const statements: Sql[] = [];
    if (set.length > 0) {
      const columns = join([...set, sql`updatedAt = ${now}`], sql`, `);
      statements.push(sql`UPDATE conversations SET ${columns} WHERE id = ${input.id}`);
    }
    if (links) {
      // The emails of the old person move too. An email of another person stays with that person.
      statements.push(
        sql`UPDATE activity SET personId = ${links.personId}, companyId = ${links.companyId}
            WHERE conversationId = ${input.id} AND (personId IS NULL OR personId IS ${current.personId})`,
      );
    }
    statements.push(sql`SELECT ${SELECT} FROM conversations c WHERE c.id = ${input.id}`);
    const results = await ctx.db.batch(statements);
    const row = results[results.length - 1]?.rows[0];
    if (!row) throw notFound("The conversation");
    return conversationFromRow(row);
  },
});

const STATUS: Record<MailErrorKind, number> = {
  rejected: 422,
  quota: 429,
  temporary: 502,
  config: 503,
  unknown: 502,
};

const NOT_CONFIRMED =
  "The CRM does not know if this reply was sent. Look in the sent mail of the email provider before you send it again.";

/** The text of the last customer message, as a quote under the reply. */
function quote(message: TimelineItem | undefined): string {
  if (!message?.body) return "";
  const from = (message.data?.from ?? {}) as Partial<EmailAddress>;
  const who = from.name || from.email || "The customer";
  const lines = message.body.split(/\r?\n/).map((line) => `> ${line}`);
  return `\n\nOn ${new Date(message.occurredAt).toUTCString()}, ${who} wrote:\n${lines.join("\n")}`;
}

const bracketed = (id: string) => `<${id}>`;

/** The `Message-ID` that a provider gives a message, without angle brackets, or null. */
function messageIdOf(providerId: string): string | null {
  const id = providerId.replace(/^<|>$/g, "");
  return /^[^\s<>@]+@[^\s<>@]+$/.test(id) ? id : null;
}

/** A reply with an ID that is in use: the same reply again, or a refusal. */
function sameReply(item: TimelineItem, conversationId: string, now: number): TimelineItem {
  if (item.conversationId !== conversationId) throw invalidField("messageId", "This ID is in use");
  if (item.data?.sending === true) {
    if (now - item.createdAt < REPLY_SEND_WINDOW_MS)
      throw new AppError("conflict", 409, "This reply is being sent");
    throw new AppError("email_not_sent", STATUS.unknown, NOT_CONFIRMED, { kind: "unknown" });
  }
  return item;
}

/** Writes the claim of a reply. Returns the reply when a request with the same ID came first. */
async function claimReply(
  ctx: Ctx,
  activityId: string,
  conversationId: string,
  entry: Parameters<typeof activityInsert>[1],
): Promise<TimelineItem | null> {
  try {
    await ctx.db.batch([activityInsert(ctx, entry)]);
    return null;
  } catch (err) {
    if (!(err instanceof Error) || !/UNIQUE constraint failed: activity/i.test(err.message)) throw err;
    const row = await ctx.db.first(authoredQuery(activityId));
    if (!row) throw err;
    return sameReply(timelineFromRow(row), conversationId, ctx.clock.now());
  }
}

export const replyToConversation = defineService({
  name: "conversations.reply",
  summary:
    "Sends a reply to the contact of a conversation through the email provider, and adds it to the conversation. Only a signed-in member can send; an API token cannot. The same `id` a second time sends nothing.",
  permission: "email.send",
  input: z.object({
    id: zId,
    /** The ID of the new message. The browser makes it, so a repeated request sends one email. */
    messageId: zId.optional(),
    text: zText(REPLY_TEXT_MAX),
    cc: z.array(zEmail).max(REPLY_CC_MAX).default([]),
  }),
  run: async (ctx, input): Promise<TimelineItem> => {
    if (ctx.principal.kind !== "user") throw forbidden();
    const user = ctx.principal.user;
    if (!ctx.mail.enabled) {
      throw new AppError("email_not_sent", 503, "No email provider is configured", { kind: "config" });
    }
    const activityId = input.messageId ?? uuidv7(ctx.clock.now());
    const [conversation, sent, messages, saved] = await ctx.db.batch([
      sql`SELECT id, subject, personId, contactEmail, contactName, replyToken,
            (SELECT companyId FROM people WHERE id = c.personId) AS companyId
          FROM conversations c WHERE id = ${input.id}`,
      authoredQuery(activityId),
      conversationMessagesQuery(input.id, 20),
      inboxAddressesQuery(),
    ]);
    const settings = resolveInbox(ctx.config, saved?.rows[0]?.value);
    const inbox = settings.replyFrom;
    if (!inbox) {
      throw new AppError("email_not_sent", 503, "No inbox address is configured", { kind: "config" });
    }
    const row = conversation?.rows[0] as
      | {
          subject: string;
          personId: string | null;
          companyId: string | null;
          contactEmail: string;
          contactName: string;
          replyToken: string;
        }
      | undefined;
    if (!row) throw notFound("The conversation");
    const existing = sent?.rows[0];
    if (existing) return sameReply(timelineFromRow(existing), input.id, ctx.clock.now());

    // Newest first. The threading headers name the messages that have a `Message-ID`.
    const recent = (messages?.rows ?? []).map(timelineFromRow);
    let lastIn = recent.find((m) => m.data?.direction === "in");
    // The list cuts a long text. The quote needs all of it.
    if (lastIn?.bodyTruncated) {
      const full = await ctx.db.first(authoredQuery(lastIn.id));
      if (full) lastIn = timelineFromRow(full);
    }
    const ids = recent
      .map((m) => m.data?.messageId)
      .filter((id): id is string => typeof id === "string" && id !== "")
      .reverse();
    const workspace = await loadWorkspace(ctx.db);
    const from: EmailAddress = { name: `${user.name} (${workspace.name})`, email: inbox };
    const to: EmailAddress[] = [{ name: row.contactName, email: row.contactEmail }];
    // Each address one time, and not an address that the email has already.
    const own = new Set(
      [row.contactEmail, ...settings.addresses.flatMap((a) => [a, replyAddress(a, row.replyToken)])].map(
        (a) => a.toLowerCase(),
      ),
    );
    const cc = [...new Set(input.cc.map((address) => address.toLowerCase()))]
      .filter((address) => !own.has(address))
      .map((email) => ({ name: "", email }));
    const subject = /^re:/i.test(row.subject) ? row.subject : `Re: ${row.subject}`;
    const lastInId = typeof lastIn?.data?.messageId === "string" ? lastIn.data.messageId : "";

    // The row of the reply comes first, as a claim. A second request with the same ID finds it and sends
    // nothing, also when it comes at the same moment and also with a provider that has no idempotency key.
    const data = { direction: "out", from, to, cc, provider: ctx.mail.provider };
    const claim: ActivityEntry = {
      id: activityId,
      kind: "email",
      occurredAt: ctx.clock.now(),
      title: subject,
      body: input.text,
      data: { ...data, sending: true },
      actorId: user.id,
      personId: row.personId,
      companyId: row.companyId,
      externalId: null,
      conversationId: input.id,
    };
    const claimed = await claimReply(ctx, activityId, input.id, claim);
    if (claimed) return claimed;

    let providerId: string;
    try {
      ({ providerId } = await ctx.mail.send({
        from,
        to,
        cc,
        replyTo: { name: workspace.name, email: replyAddress(inbox, row.replyToken) },
        subject,
        text: `${input.text}${quote(lastIn)}`,
        ...(lastInId ? { inReplyTo: bracketed(lastInId) } : {}),
        ...(ids.length > 0 ? { references: ids.map(bracketed) } : {}),
        idempotencyKey: activityId,
      }));
    } catch (err) {
      // An error can come after the provider sent the email. The claim then stays, and the reply shows as
      // "Not confirmed". Only when the provider clearly did not send does the claim go, so the member can
      // try again with the same draft.
      if (!(err instanceof MailSendError)) throw err;
      if (err.kind === "unknown") {
        console.error("reply possibly sent", ctx.mail.provider, err.code);
        throw new AppError("email_not_sent", STATUS.unknown, NOT_CONFIRMED, { kind: "unknown" });
      }
      await ctx.db.run(sql`DELETE FROM activity WHERE id = ${activityId} AND kind = 'email'`);
      console.error("reply not sent", ctx.mail.provider, err.kind, err.code);
      throw new AppError("email_not_sent", STATUS[err.kind], err.message, { kind: err.kind });
    }

    const now = ctx.clock.now();
    const sentId = messageIdOf(providerId);
    const externalId = `inbox:${sentId ?? providerId}`;
    const results = await ctx.db.batch([
      sql`UPDATE activity SET data = json_set(json_remove(data, '$.sending'), '$.messageId', ${sentId},
            '$.providerId', ${providerId}), externalId = ${externalId}
          WHERE id = ${activityId} AND kind = 'email'`,
      // A reply marks the conversation as read and gives it to the member, if no member has it.
      sql`UPDATE conversations SET lastMessageAt = ${now}, lastDirection = 'out', unread = 0,
            preview = ${input.text.replace(/\s+/g, " ").slice(0, INBOX_PREVIEW_MAX)},
            assigneeId = COALESCE(assigneeId, ${user.id}), updatedAt = ${now}
          WHERE id = ${input.id}`,
      authoredQuery(activityId),
    ]);
    let item = results[2]?.rows[0];
    // A member deleted the claim during the send. The email went out, so the CRM writes its row again.
    // An error here would make the member send the same reply a second time.
    if (!item && results[0]?.changes === 0) {
      const [, again] = await ctx.db.batch([
        activityInsert(ctx, { ...claim, data: { ...data, messageId: sentId, providerId }, externalId }),
        authoredQuery(activityId),
      ]);
      item = again?.rows[0];
    }
    if (!item) throw notFound("The reply");
    const reply = timelineFromRow(item);
    if (reply.personId) emit(ctx, "activity.created", { activity: reply });
    return reply;
  },
});
