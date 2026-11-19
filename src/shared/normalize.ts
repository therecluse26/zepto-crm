/** Shared rules for the derived columns. The Worker, the import preview and the seed script use them. */

export function normEmail(value: string | null | undefined): string | null {
  const v = (value ?? "").trim().toLowerCase();
  return v === "" ? null : v;
}

/** Lowercase name with single spaces. Used for sort and for duplicate detection. */
export function normName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** The sort key of a person: "last first". A person without a name sorts by email. */
export function sortName(firstName: string, lastName: string, email?: string | null): string {
  const key = normName(`${lastName} ${firstName}`);
  return key !== "" ? key : (email ?? "").toLowerCase();
}

export function personName(p: { firstName: string; lastName: string; email?: string | null }): string {
  const name = `${p.firstName} ${p.lastName}`.trim();
  return name !== "" ? name : (p.email ?? "Unnamed person");
}

/** `https://www.Acme.com/about` and `info@acme.com` both give `acme.com`. */
export function normDomain(value: string | null | undefined): string | null {
  let v = (value ?? "").trim().toLowerCase();
  if (v === "") return null;
  v = v
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^.*@/, "")
    .replace(/^www\./, "");
  v = v.split(/[/?#:]/)[0] ?? "";
  return v === "" ? null : v;
}

/** Mail providers whose domain says nothing about the company of a person. */
export const FREE_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "gmx.com",
  "gmx.de",
  "web.de",
]);

/** Splits "Ada Lovelace" into first and last name. One word becomes the first name. */
export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] ?? "", lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] ?? "" };
}
