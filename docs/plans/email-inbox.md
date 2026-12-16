# Plan: the email inbox

Status: approved by the owner on 2026-12-14. All four steps are done. The decisions are D-135 to D-147 in
[../decisions.md](../decisions.md). Step 3 changed the first choice of step 2: see D-144.

## Goal

Customers send email to one shared address, for example `inbox@your-domain.com`. The email arrives in an
inbox in the CRM. A member reads it and replies from the CRM. The reply goes out through an email
provider that the admin selects.

## Decisions of the owner

- **One shared inbox** for the team. Each conversation can have one assigned member.
- **A reply comes from the inbox address.** The display name is the name of the member, for example
  `Brad (Zepto) <inbox@your-domain.com>`. So the answer of the customer always comes back to the CRM.
- **Mail from an unknown address** makes a new conversation without a person. The conversation has a
  "Create person" action. A daily cap stops spam from using up the write budget.
- **Sending uses a generic port with adapters.** Resend, Brevo and Cloudflare Email Sending are adapters
  behind one interface. Resend is the first provider that the owner uses.

## Facts that shape the design

These facts come from the documentation of each provider, read on 2026-12-14.

| Fact                                                                                       | Effect on the design                                            |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Cloudflare Email Sending sends to any recipient only on Workers Paid.                      | Cloudflare is one adapter. It is not the default.               |
| Cloudflare `message.reply()` works only while the `email()` handler runs.                  | It cannot send the reply of a member. The plan does not use it. |
| Resend free plan: 100 emails a day.                                                        | The free path works for a small team.                           |
| Brevo free plan: 300 emails a day.                                                         | A second free choice.                                           |
| Cloudflare does not let a sender set `Message-ID`. Brevo does not accept standard headers. | Threading cannot depend on our own `Message-ID`.                |
| Cloudflare accepts `In-Reply-To` and `References`. Resend accepts custom headers.          | An adapter says if it can send threading headers.               |
| Email Routing supports subaddresses (`inbox+detail@…`) after one switch in its settings.   | A reply address with a token finds the conversation.            |
| Email Routing rejects mail that fails the DMARC policy of the sender.                      | A forged sender is less likely, but still possible.             |

## How a reply finds its conversation

Each conversation has a random `replyToken`. A reply of the CRM sets `Reply-To` to
`inbox+<replyToken>@your-domain.com`. The inbound path tries these steps in order:

1. The `+token` part of the envelope recipient matches a conversation.
2. A `Message-ID` in `In-Reply-To` or `References` matches an email of a conversation. The customer's
   mail program keeps the ID of the first customer email in `References`, and the CRM keeps that ID.
3. No match: a new conversation.

The token is not a strong secret. A stranger who knows it can add an email to that conversation. The
cost is one extra message in one conversation.

## Steps

### Step 1: the `MailSender` port and its adapters

- `MailSender` and `OutboundMail` in `src/worker/platform/ports.ts`.
- `disabledMailSender`: the default. `enabled` is false and `send()` refuses.
- `resendSender` and `brevoSender` in `src/worker/platform/mail.ts`. They use the `HttpClient` port, so the
  tests record the calls.
- `cloudflareSender` in `src/worker/platform/cloudflare.ts`, for an optional `send_email` binding.
- Each adapter changes the errors of its provider to one `MailSendError` with a kind: `rejected`, `quota`,
  `temporary` or `config`.
- Configuration in `AppEnv` and `loadConfig`: `INBOX_ADDRESS`, `MAIL_PROVIDER` and the secret
  `MAIL_API_KEY`. A missing or unknown value gives `disabledMailSender`.
- `Deps` and `Ctx` get a `mail` field.

### Step 2: conversations and the inbound path

- A new table `conversations`: subject, status (`open` or `closed`), assigned member, person, contact
  address and name, `replyToken`, time of the last message, unread flag.
- A new column `activity.conversationId`, with a partial index. Each message stays an `email` entry, so it
  also shows on the timeline of the person.
- In `email()`: mail to the inbox address goes to the new inbox path. Mail to any other address keeps the
  current logging path (D-108).
- The inbox path accepts mail from any sender. It does not accept automatic mail (`Auto-Submitted`,
  `Precedence: bulk`, `list` or `auto_reply`), and it never sends an automatic reply.
- A daily cap of inbound messages, `INBOX_DAILY_CAP`. Above it, the CRM rejects the mail and the sender
  gets a bounce.

Choices made during step 2 (they become decisions in step 4):

- Mail from an active member to the inbox address goes to email logging, not to a conversation. A
  member who answers from a mail program therefore logs the email on the timeline only.
- An inbox email has the prefix `inbox:` in `externalId`. The same message can then also arrive at the
  logging address without being a duplicate.
- The daily counter is the settings row `inboxDay`. Mail above the cap gets a bounce. Automatic mail is
  dropped without a bounce, so an out-of-office reply never starts a loop.
- A message of an unknown sender in a conversation with a person goes on the timeline of that person.
- A deleted person leaves the conversation and its emails. They lose the link to the person.
- `lastMessageAt` is the time of arrival, not the `Date` header, so the inbox order cannot be faked.
- Measured cost: a new conversation writes 9 rows and reads 10. A reply writes 8 rows and reads 12.

### Step 3: the inbox page and the reply box

- An "Inbox" page: open and closed conversations, unread first, filter by assigned member.
- A conversation page: the messages, the person, "Assign", "Close", "Create person".
- A reply box with plain text. The reply quotes the last message.
- A reply is sent during the request. A failed send shows an error and a "Try again" button. The CRM does
  not try again by itself, so a customer never gets one reply two times.
- Without a provider, the reply box is a `mailto:` link. It fills in the address, the `Re:` subject and the
  CRM address in Bcc. The current logging path then puts the sent reply on the timeline. (Changed in step
  3 and after the review: the link puts `inbox+<token>@…` in Cc, and the reply goes into the
  conversation. See D-144.)

Choices made during step 3 (they become decisions in step 4):

- A new permission `email.send`. An API token never has it, also with full scope: email goes to people
  outside the team, so only a member in the browser sends it.
- The inbox list shows unread conversations in bold, in the order of the last message. "Unread first"
  needs another index, and a short inbox does not need it.
- The reply has the member's text; the quote of the last customer message is added only to the sent
  email. The timeline keeps the member's text alone.
- The CRM makes the ID of the reply in the browser. The same ID a second time sends nothing, and Resend
  gets it as `Idempotency-Key`.
- A reply assigns the conversation to the member when no member has it.
- Mail from a member to `inbox+<token>@…` is a reply in that conversation. The `mailto:` link puts this
  address in Cc (Bcc before the review), so a reply from a mail program also comes into the conversation.
- If the provider sends the email but the database write fails, the email is sent and not recorded.
  A second click with the same draft sends nothing at Resend for 24 hours.

### Step 4: documentation

- New entries in `docs/decisions.md`, from D-135.
- `docs/free-tier-budget.md`: rows of each inbound message and each reply, and the limits of each
  provider.
- `README.md` and **Settings → Email**: how to set up the inbox address, subaddresses and a provider.
- `docs/architecture.md`: the new port.

## Open questions

- Can a `send_email` binding in `wrangler.jsonc` make the deploy button fail on a free account? Until a
  test answers this, the binding is not in the default `wrangler.jsonc`. An admin who uses Cloudflare
  Email Sending adds it.
- Does Resend accept `In-Reply-To` and `References` in `headers`? Its page does not say. The adapter sends
  them; a real send must confirm it.
