/** The addresses of the shared inbox and the address that replies come from. See docs/decisions.md D-148. */
import { z } from "zod";
import { INBOX_ADDRESS_PATTERN, INBOX_ADDRESSES_MAX } from "../../shared/config";
import type { InboxSettings } from "../../shared/types";
import type { Ctx } from "../context";
import type { AppConfig } from "../env";
import { sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { invalidField } from "./records/common";
import { parseJson } from "./records/custom";
import { defineService } from "./service";

/** The saved addresses: the settings row `inboxAddresses`, `{ "addresses": [...], "replyFrom": "..." }`. */
export const inboxAddressesQuery = () => sql`SELECT value FROM settings WHERE key = 'inboxAddresses'`;

/** The saved addresses, or the `INBOX_ADDRESS` secret when none are saved. */
export function resolveInbox(config: Pick<AppConfig, "inboxAddress">, value: unknown): InboxSettings {
  const saved = parseJson<{ addresses?: unknown; replyFrom?: unknown }>(value, {});
  const addresses = Array.isArray(saved.addresses)
    ? saved.addresses.filter((a): a is string => typeof a === "string" && INBOX_ADDRESS_PATTERN.test(a))
    : [];
  const first = addresses[0];
  if (first) {
    const replyFrom =
      typeof saved.replyFrom === "string" && addresses.includes(saved.replyFrom) ? saved.replyFrom : first;
    return { addresses, replyFrom, source: "settings" };
  }
  const secret = config.inboxAddress;
  return secret
    ? { addresses: [secret], replyFrom: secret, source: "secret" }
    : { addresses: [], replyFrom: null, source: null };
}

export async function loadInbox(ctx: Pick<Ctx, "db" | "config">): Promise<InboxSettings> {
  const row = await ctx.db.first<{ value: string }>(inboxAddressesQuery());
  return resolveInbox(ctx.config, row?.value);
}

const zInboxAddress = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(INBOX_ADDRESS_PATTERN, "Use a plain address, without a + part");

export const updateInboxAddresses = defineService({
  name: "inbox.addresses.update",
  summary:
    "Sets the addresses that the shared inbox receives and the address that replies come from. An empty list goes back to the INBOX_ADDRESS secret. Each address needs an Email Routing rule to this Worker.",
  permission: "config.write",
  input: z.object({
    addresses: z.array(zInboxAddress).max(INBOX_ADDRESSES_MAX),
    /** One of `addresses`. Default: the first address. */
    replyFrom: zInboxAddress.optional(),
  }),
  run: async (ctx, input): Promise<InboxSettings> => {
    const addresses = [...new Set(input.addresses)];
    const replyFrom = input.replyFrom ?? addresses[0];
    if (addresses.length === 0) {
      await ctx.db.batch([
        sql`DELETE FROM settings WHERE key = 'inboxAddresses'`,
        auditInsert(
          ctx,
          "inbox_addresses_changed",
          "Inbox addresses removed: the INBOX_ADDRESS secret applies",
          {
            addresses,
          },
        ),
      ]);
      return resolveInbox(ctx.config, null);
    }
    if (!replyFrom || !addresses.includes(replyFrom)) {
      throw invalidField("replyFrom", "Select one of the inbox addresses");
    }
    const value = JSON.stringify({ addresses, replyFrom });
    await ctx.db.batch([
      sql`INSERT INTO settings (key, value) VALUES ('inboxAddresses', ${value})
          ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      auditInsert(ctx, "inbox_addresses_changed", `Inbox addresses: ${addresses.join(", ")}`, {
        addresses,
        replyFrom,
      }),
    ]);
    return resolveInbox(ctx.config, value);
  },
});
