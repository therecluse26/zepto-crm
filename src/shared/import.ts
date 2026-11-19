/** What a CSV column can map to. The mapping screen and the Worker use the same list. */
import type { Entity } from "./config";
import type { FieldDef } from "./types";

export interface ImportTarget {
  /** A built-in key or `custom.<fieldId>`. */
  key: string;
  label: string;
  /** Column titles that map to this target without a question. Lowercase, letters and digits only. */
  aliases: string[];
  hint?: string;
}

const owner: ImportTarget = {
  key: "owner",
  label: "Owner (email)",
  aliases: ["owner", "owneremail", "assignedto", "accountowner"],
  hint: "The email address of a member.",
};
const tags: ImportTarget = {
  key: "tags",
  label: "Tags",
  aliases: ["tags", "tag", "labels"],
  hint: "Many tags in one cell: put a comma between them.",
};
const company: ImportTarget = {
  key: "company",
  label: "Company (name)",
  aliases: ["company", "companyname", "organization", "organisation", "account", "employer"],
  hint: "Finds the company by its name, or creates it.",
};

const BUILT_IN: Record<Entity, ImportTarget[]> = {
  person: [
    { key: "firstName", label: "First name", aliases: ["firstname", "first", "givenname", "forename"] },
    { key: "lastName", label: "Last name", aliases: ["lastname", "last", "surname", "familyname"] },
    {
      key: "fullName",
      label: "Full name",
      aliases: ["name", "fullname", "contact", "contactname", "person"],
      hint: "The last word becomes the last name.",
    },
    { key: "email", label: "Email", aliases: ["email", "emailaddress", "mail", "workemail"] },
    { key: "phone", label: "Phone", aliases: ["phone", "phonenumber", "mobile", "telephone", "tel", "cell"] },
    { key: "title", label: "Job title", aliases: ["title", "jobtitle", "position", "role"] },
    company,
    owner,
    tags,
  ],
  company: [
    {
      key: "name",
      label: "Name",
      aliases: ["name", "company", "companyname", "organization", "organisation", "account"],
    },
    { key: "domain", label: "Domain", aliases: ["domain", "website", "url", "web", "site"] },
    { key: "phone", label: "Phone", aliases: ["phone", "phonenumber", "telephone", "tel"] },
    { key: "address", label: "Address", aliases: ["address", "street", "location"] },
    owner,
    tags,
  ],
  deal: [
    { key: "name", label: "Name", aliases: ["name", "deal", "dealname", "title", "opportunity"] },
    { key: "value", label: "Value", aliases: ["value", "amount", "dealvalue", "price", "revenue"] },
    {
      key: "stage",
      label: "Stage (name)",
      aliases: ["stage", "dealstage", "pipelinestage"],
      hint: "A stage of the selected pipeline. An empty cell gives the first stage.",
    },
    {
      key: "status",
      label: "Status",
      aliases: ["status", "outcome", "result"],
      hint: "open, won or lost. An empty cell gives open.",
    },
    {
      key: "expectedCloseDate",
      label: "Expected close",
      aliases: ["expectedclose", "expectedclosedate", "closedate", "closingdate"],
    },
    company,
    {
      key: "person",
      label: "Person (email)",
      aliases: ["person", "contact", "contactemail", "email", "personemail"],
      hint: "Links the deal to the person who has this email.",
    },
    owner,
    tags,
  ],
};

export const REQUIRED_TARGETS: Record<Entity, string> = {
  person: "A person needs a name or an email. Map one of these columns.",
  company: "A company needs a name. Map the name column.",
  deal: "A deal needs a name. Map the name column.",
};

/** True when the mapping has the columns that each row needs. */
export function mappingIsComplete(entity: Entity, mapped: string[]): boolean {
  if (entity === "person") {
    return ["firstName", "lastName", "fullName", "email"].some((key) => mapped.includes(key));
  }
  return mapped.includes("name");
}

const simple = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

export function importTargets(entity: Entity, fields: FieldDef[]): ImportTarget[] {
  const custom = fields
    .filter((field) => field.entity === entity && field.archivedAt === null)
    .map((field): ImportTarget => ({
      key: `custom.${field.id}`,
      label: field.label,
      aliases: [simple(field.label)],
    }));
  return [...BUILT_IN[entity], ...custom];
}

/** Maps each column title to a target when the title is a known name. A target is used once. */
export function guessMapping(headers: string[], targets: ImportTarget[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  for (const header of headers) {
    const title = simple(header);
    const target = targets.find(
      (t) => !used.has(t.key) && (t.aliases.includes(title) || simple(t.label) === title),
    );
    if (!target) continue;
    mapping[header] = target.key;
    used.add(target.key);
  }
  return mapping;
}
