import { normName, splitName } from "../../shared/normalize";
import type { Ctx } from "../context";
import { AppError } from "../errors";
import { sql } from "../platform/sql";
import { createPerson } from "./people";

/** A contact that comes from outside the app: a lead form, a booking or a webhook. */
export interface Contact {
  email: string;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  title?: string | null;
  /** The name of the company. The person is linked only if a company with this name exists. */
  company?: string | null;
}

export interface IntakeResult {
  personId: string;
  companyId: string | null;
  /** True if this call created the person. */
  created: boolean;
}

const clip = (value: string | null | undefined, max: number) => (value ?? "").trim().slice(0, max);

function findQuery(email: string) {
  return sql`SELECT id, companyId FROM people WHERE id IN (
      SELECT id FROM people WHERE email = ${email}
      UNION ALL SELECT personId FROM person_emails WHERE email = ${email}) LIMIT 1`;
}

/**
 * Finds the person with this email address, or creates the person. An existing person is not changed:
 * data from outside must not overwrite data that the team wrote. See docs/decisions.md D-101.
 */
export async function findOrCreatePerson(
  ctx: Ctx,
  contact: Contact,
  defaults: { ownerId: string | null; tagIds: string[] } = { ownerId: null, tagIds: [] },
): Promise<IntakeResult> {
  const email = contact.email.trim().toLowerCase();
  const companyName = clip(contact.company, 200);
  const [found, company, tags] = await ctx.db.batch([
    findQuery(email),
    sql`SELECT id FROM companies WHERE nameNorm = ${normName(companyName)} AND ${companyName !== "" ? 1 : 0} = 1
        ORDER BY id LIMIT 1`,
    // A tag of a lead form can be deleted later. Only the tags that exist are used.
    sql`SELECT id FROM tags WHERE id IN (SELECT value FROM json_each(${JSON.stringify(defaults.tagIds)}))`,
  ]);
  const existing = found?.rows[0];
  if (existing) {
    return {
      personId: existing.id as string,
      companyId: (existing.companyId as string | null) ?? null,
      created: false,
    };
  }

  const split = splitName(contact.name ?? "");
  const companyId = (company?.rows[0]?.id as string | undefined) ?? null;
  try {
    const person = await createPerson(ctx, {
      firstName: clip(contact.firstName, 120) || split.firstName.slice(0, 120),
      lastName: clip(contact.lastName, 120) || split.lastName.slice(0, 120),
      email,
      phone: clip(contact.phone, 60) || null,
      title: clip(contact.title, 160) || null,
      companyId,
      ownerId: defaults.ownerId,
      tagIds: (tags?.rows ?? []).map((row) => row.id as string),
    });
    return { personId: person.id, companyId, created: true };
  } catch (err) {
    // Two requests with the same new address at the same time: the second one uses the person of the first.
    const duplicate =
      (err instanceof AppError && err.code === "conflict") ||
      (err instanceof Error && /UNIQUE constraint failed/i.test(err.message));
    if (!duplicate) throw err;
    const row = await ctx.db.first<{ id: string; companyId: string | null }>(findQuery(email));
    if (!row) throw err;
    return { personId: row.id, companyId: row.companyId, created: false };
  }
}
