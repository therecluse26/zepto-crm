/**
 * Fills the LOCAL D1 database with demo data. The data is the same on every run, except for dates,
 * which are relative to today.
 *
 *   pnpm seed                      demo workspace: 3 users, 120 companies, 420 people, 90 deals
 *   pnpm seed --large              the same plus 50,000 people, to measure the free-tier budget
 *   pnpm seed --persist-to <dir>   use another local state directory (the e2e tests do this)
 *   pnpm seed --dry-run            write the SQL file and print what it adds; change no database
 *   pnpm seed --help               print this list
 *
 * The script deletes all existing rows first. It cannot write to a remote database.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { normName, sortName } from "../src/shared/normalize";

const USAGE = `Usage: pnpm seed [--large] [--persist-to <dir>] [--dry-run]

  --large              add 50,000 people, to measure the free-tier budget
  --persist-to <dir>   use another local state directory
  --dry-run            write the SQL file and print what it adds; change no database
  --help               print this text`;

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(USAGE);
  process.exit(0);
}
if (args.includes("--remote")) throw new Error("The seed script writes only to a local database.");
const large = args.includes("--large");
const dryRun = args.includes("--dry-run");
const persistIndex = args.indexOf("--persist-to");
const persistTo = persistIndex >= 0 ? args[persistIndex + 1] : undefined;
if (persistIndex >= 0 && (!persistTo || persistTo.startsWith("--"))) {
  console.error("--persist-to needs a directory.\n\n" + USAGE);
  process.exit(2);
}
const unknown = args.filter(
  (arg, i) =>
    !["--large", "--dry-run", "--persist-to"].includes(arg) && !(persistIndex >= 0 && i === persistIndex + 1),
);
if (unknown.length > 0) {
  console.error(`Unknown option: ${unknown.join(" ")}\n\n${USAGE}`);
  process.exit(2);
}

// --- deterministic random numbers ----------------------------------------------------------------
let state = 20261118;
function rnd(): number {
  state |= 0;
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1));
const pick = <T>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)] as T;
const chance = (p: number) => rnd() < p;
const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join("");

/** A UUIDv7 for a time in the past. `src/shared/id.ts` cannot do this: its clock never goes back. */
let seq = 0;
function id(ms: number): string {
  const t = Math.floor(ms).toString(16).padStart(12, "0");
  seq = (seq + 1) & 0xfff;
  return `${t.slice(0, 8)}-${t.slice(8)}-7${seq.toString(16).padStart(3, "0")}-${pick(["8", "9", "a", "b"])}${hex(3)}-${hex(12)}`;
}

const DAY = 86_400_000;
const NOW = Date.now();
const daysAgo = (d: number) => NOW - Math.floor(d * DAY);
const dateOnly = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// --- SQL output ------------------------------------------------------------------------------------
const out: string[] = [];
function lit(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "1" : "0";
  const text = typeof v === "string" ? v : JSON.stringify(v);
  return `'${text.replace(/'/g, "''")}'`;
}
function insert(table: string, rows: Record<string, unknown>[], chunk = 50): void {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const first = part[0];
    if (!first) continue;
    const cols = Object.keys(first);
    const values = part.map((r) => `(${cols.map((c) => lit(r[c])).join(",")})`).join(",\n");
    out.push(`INSERT INTO ${table} (${cols.join(",")}) VALUES\n${values};`);
  }
}

const TABLES = [
  "activity", "tasks", "deal_people", "record_tags", "person_emails", "deals", "people", "companies",
  "saved_views", "tags", "field_defs", "stages", "pipelines", "settings", "users", "api_tokens",
  "webhooks_out", "webhook_retries", "inbound_hooks", "lead_forms", "imports", "stats_daily",
]; // prettier-ignore
for (const t of TABLES) out.push(`DELETE FROM ${t};`);

// --- team and configuration ------------------------------------------------------------------------
const users = [
  { id: id(daysAgo(400)), email: "ada@example.com", name: "Ada Okafor", role: "admin" },
  { id: id(daysAgo(380)), email: "ben@example.com", name: "Ben Lindqvist", role: "member" },
  { id: id(daysAgo(200)), email: "chloe@example.com", name: "Chloé Marchetti", role: "member" },
];
insert("users", users.map((u) => ({ ...u, status: "active", createdAt: daysAgo(400), lastSeenDay: dateOnly(NOW) }))); // prettier-ignore
insert("settings", [{ key: "workspace", value: { name: "Northwind Studio", currency: "USD" } }]);

const pipelineDefs = [
  { name: "Sales", stages: ["Lead", "Qualified", "Proposal", "Negotiation"] },
  { name: "Partnerships", stages: ["Prospect", "In talks", "Contract"] },
];
const pipelines = pipelineDefs.map((p, i) => ({
  id: id(daysAgo(399 - i)),
  name: p.name,
  position: i + 1,
  stages: p.stages.map((name, j) => ({ id: id(daysAgo(399 - i) + j + 1), name, position: j + 1 })),
}));
insert("pipelines", pipelines.map((p) => ({ id: p.id, name: p.name, position: p.position, archivedAt: null, createdAt: daysAgo(399) }))); // prettier-ignore
insert("stages", pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, pipelineId: p.id, name: s.name, position: s.position, createdAt: daysAgo(399) })))); // prettier-ignore

const option = (label: string) => ({ id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-"), label });
const fields = {
  linkedin: { id: id(daysAgo(390)), entity: "person", label: "LinkedIn", type: "url", options: null },
  source: { id: id(daysAgo(390) + 1), entity: "person", label: "Lead source", type: "select", options: ["Website", "Referral", "Event", "Outbound"].map(option) }, // prettier-ignore
  birthday: { id: id(daysAgo(390) + 2), entity: "person", label: "Birthday", type: "date", options: null },
  industry: { id: id(daysAgo(390) + 3), entity: "company", label: "Industry", type: "select", options: ["Software", "Design", "Manufacturing", "Retail", "Healthcare", "Education", "Finance"].map(option) }, // prettier-ignore
  employees: {
    id: id(daysAgo(390) + 4),
    entity: "company",
    label: "Employees",
    type: "number",
    options: null,
  },
  stack: { id: id(daysAgo(390) + 5), entity: "company", label: "Tools in use", type: "multiselect", options: ["Slack", "Notion", "Figma", "Shopify", "Stripe", "HubSpot"].map(option) }, // prettier-ignore
  nextStep: { id: id(daysAgo(390) + 6), entity: "deal", label: "Next step", type: "text", options: null },
  term: {
    id: id(daysAgo(390) + 7),
    entity: "deal",
    label: "Contract length (months)",
    type: "number",
    options: null,
  },
};
insert("field_defs", Object.values(fields).map((f, i) => ({ ...f, position: i + 1, archivedAt: null, createdAt: daysAgo(390) }))); // prettier-ignore

const tagDefs = [["Customer", "green"], ["Prospect", "blue"], ["VIP", "amber"], ["Partner", "violet"], ["Churn risk", "red"], ["Newsletter", "gray"]] as const; // prettier-ignore
const tags = tagDefs.map(([name, color], i) => ({
  id: id(daysAgo(389) + i),
  name,
  color,
  createdAt: daysAgo(389),
}));
insert("tags", tags);
const recordTags: Record<string, unknown>[] = [];
function tagSet(entity: string, recordId: string, names: string[]): string {
  const ids = names.map((n) => tags.find((t) => t.name === n)?.id).filter((t): t is string => !!t);
  for (const tagId of ids) recordTags.push({ tagId, entity, recordId });
  return JSON.stringify(ids);
}

// --- companies ---------------------------------------------------------------------------------------
const A = ["North", "Blue", "Bright", "Copper", "Juniper", "Harbor", "Quiet", "Lumen", "Tidal", "Ember", "Field", "Atlas", "Willow", "Signal", "Paper", "Granite", "Maple", "Kestrel", "Onyx", "Saffron"]; // prettier-ignore
const B = ["wind", "peak", "works", "line", "forge", "labs", "field", "house", "craft", "loop", "grid", "mill", "stone", "path", "wave"]; // prettier-ignore
const SUFFIX = ["", "", "", " Studio", " Labs", " Co", " Group", " Collective", " Systems", " & Partners"];
const CITIES = [
  "Lisbon",
  "Austin",
  "Toronto",
  "Berlin",
  "Leeds",
  "Denver",
  "Malmö",
  "Dublin",
  "Lyon",
  "Portland",
];

const companies: { id: string; name: string; domain: string; createdAt: number; ownerId: string }[] = [];
const usedNames = new Set<string>();
while (companies.length < 120) {
  const base = pick(A) + pick(B);
  const name = base + pick(SUFFIX);
  if (usedNames.has(base)) continue;
  usedNames.add(base);
  const createdAt = daysAgo(int(5, 360));
  companies.push({
    id: id(createdAt),
    name,
    domain: `${base.toLowerCase()}.example`,
    createdAt,
    ownerId: pick(users).id,
  });
}
insert(
  "companies",
  companies.map((c) => ({
    id: c.id,
    name: c.name,
    nameNorm: normName(c.name),
    domain: c.domain,
    phone: chance(0.6) ? `+1 555 ${int(100, 999)} ${int(1000, 9999)}` : null,
    address: chance(0.7) ? pick(CITIES) : null,
    ownerId: c.ownerId,
    custom: {
      [fields.industry.id]: pick(fields.industry.options).id,
      [fields.employees.id]: pick([4, 9, 12, 25, 40, 80, 150, 320, 900]),
      ...(chance(0.5) ? { [fields.stack.id]: [pick(fields.stack.options).id, pick(fields.stack.options).id].filter((v, i, a) => a.indexOf(v) === i) } : {}), // prettier-ignore
    },
    tagIds: tagSet("company", c.id, chance(0.3) ? ["Customer"] : chance(0.15) ? ["Partner"] : []),
    createdAt: c.createdAt,
    updatedAt: c.createdAt,
  })),
);

// --- people --------------------------------------------------------------------------------------------
const FIRST = ["Amara", "Jonas", "Priya", "Mateo", "Sofia", "Kenji", "Leila", "Tomás", "Ingrid", "Noah", "Zainab", "Lucas", "Mei", "Oskar", "Farah", "Daniel", "Nia", "Elias", "Hana", "Rafael", "Greta", "Samir", "Isla", "Viktor", "Yara", "Hugo", "Anika", "Felix", "Renée", "Omar"]; // prettier-ignore
const LAST = ["Okonkwo", "Berg", "Sharma", "Alvarez", "Rossi", "Tanaka", "Haddad", "Silva", "Nilsson", "Carter", "Khan", "Moreau", "Chen", "Novak", "Rahimi", "Weiss", "Mensah", "Lund", "Sato", "Costa", "Fischer", "Nasser", "Murray", "Petrov", "Aziz", "Dubois", "Patel", "Keller", "Laurent", "Farouk"]; // prettier-ignore
const TITLES = ["Founder", "Head of Operations", "Marketing Lead", "Product Manager", "CTO", "Office Manager", "Design Director", "Procurement", "CEO", "Account Manager", "Finance Lead"]; // prettier-ignore

interface Person { id: string; firstName: string; lastName: string; email: string; companyId: string | null; createdAt: number } // prettier-ignore
const people: Person[] = [];
const peopleRows: Record<string, unknown>[] = [];
const usedEmails = new Set<string>();
function addPerson(company: (typeof companies)[number] | null, createdAt: number): Person {
  const firstName = pick(FIRST);
  const lastName = pick(LAST);
  const ascii = (s: string) => s.normalize("NFD").replace(/[^a-zA-Z]/g, "").toLowerCase(); // prettier-ignore
  let email = `${ascii(firstName)}.${ascii(lastName)}@${company ? company.domain : "mail.example"}`;
  for (let n = 2; usedEmails.has(email); n++) email = email.replace(/\d*@/, `${n}@`);
  usedEmails.add(email);
  const p: Person = {
    id: id(createdAt),
    firstName,
    lastName,
    email,
    companyId: company?.id ?? null,
    createdAt,
  };
  people.push(p);
  peopleRows.push({
    ...p,
    sortName: sortName(firstName, lastName, email),
    phone: chance(0.45) ? `+1 555 ${int(100, 999)} ${int(1000, 9999)}` : null,
    title: company ? pick(TITLES) : null,
    ownerId: company?.ownerId ?? null,
    custom: {
      ...(chance(0.7) ? { [fields.source.id]: pick(fields.source.options).id } : {}),
      ...(chance(0.4) ? { [fields.linkedin.id]: `https://www.linkedin.com/in/${ascii(firstName)}-${ascii(lastName)}` } : {}), // prettier-ignore
    },
    tagIds: tagSet("person", p.id, [...(chance(0.12) ? ["VIP"] : []), ...(chance(0.25) ? ["Newsletter"] : []), ...(chance(0.2) ? ["Prospect"] : [])]), // prettier-ignore
    updatedAt: createdAt,
  });
  return p;
}
for (const c of companies) {
  const n = int(1, 5);
  for (let i = 0; i < n; i++) addPerson(c, Math.min(NOW - 3_600_000, c.createdAt + int(0, 20) * DAY * rnd()));
}
while (people.length < 420) addPerson(null, daysAgo(int(1, 300)));

if (large) {
  for (let i = 0; i < 50_000; i++) {
    const createdAt = daysAgo(rnd() * 360);
    const firstName = pick(FIRST);
    const lastName = pick(LAST);
    const email = `person${i}@bulk${i % 900}.example`;
    peopleRows.push({ id: id(createdAt), firstName, lastName, email, companyId: null, createdAt, sortName: sortName(firstName, lastName, email), phone: null, title: null, ownerId: null, custom: {}, tagIds: "[]", updatedAt: createdAt }); // prettier-ignore
  }
}
insert("people", peopleRows, 100);

// --- deals and timeline --------------------------------------------------------------------------------
const activity: Record<string, unknown>[] = [];
function log(kind: string, at: number, e: Record<string, unknown>): void {
  activity.push({
    id: id(at), kind, occurredAt: at, createdAt: at, actorId: null, personId: null, companyId: null, dealId: null,
    title: null, body: null, data: null, externalId: null, ...e,
  }); // prettier-ignore
}
const NOTES = [
  "Wants a pilot with the design team first. Budget owner is the COO.",
  "Asked for references from two customers of similar size.",
  "Current contract with their vendor ends next quarter. Good timing.",
  "Prefers email. Does not take calls on Fridays.",
  "Sent the pricing sheet. They will review it with finance.",
  "Met at the Lisbon meetup. Interested in the onboarding package.",
  "Concerned about migration effort. Offered a guided import.",
  "Decision moved to next month because of a reorganisation.",
];
const SUBJECTS = ["Intro and next steps", "Proposal attached", "Quick question about pricing", "Follow-up from our call", "Contract draft", "Scheduling a demo"]; // prettier-ignore
const DEAL_KINDS = ["Annual plan", "Pilot", "Onboarding package", "Expansion", "Renewal", "Workshop series"];
const LOST = ["Chose a competitor", "No budget this year", "Project cancelled", "No reply"];

for (const p of people.slice(0, 420)) {
  const company = companies.find((c) => c.id === p.companyId);
  log("created", p.createdAt, { personId: p.id, companyId: p.companyId, actorId: company?.ownerId ?? users[0]?.id, data: { entity: "person" } }); // prettier-ignore
  const n = chance(0.5) ? int(1, 4) : 0;
  for (let i = 0; i < n; i++) {
    const at = Math.min(NOW - 3_600_000, p.createdAt + rnd() * (NOW - p.createdAt));
    const actor = pick(users);
    const base = { personId: p.id, companyId: p.companyId, actorId: actor.id };
    const kind = pick(["note", "note", "call", "email", "email", "meeting"]);
    if (kind === "note") log("note", at, { ...base, body: pick(NOTES) });
    else if (kind === "call")
      log("call", at, { ...base, title: "Call", body: pick(NOTES), data: { durationMin: int(5, 45) } }); // prettier-ignore
    else if (kind === "meeting")
      log("meeting", at, { ...base, title: `Meeting with ${p.firstName}`, body: null, data: { startsAt: at, endsAt: at + 30 * 60_000 } }); // prettier-ignore
    else {
      const outbound = chance(0.6);
      const messageId = `<${hex(16)}@mail.example>`;
      const them = { name: `${p.firstName} ${p.lastName}`, email: p.email };
      const us = { name: actor.name, email: actor.email };
      log("email", at, { ...base, title: pick(SUBJECTS), body: `Hi ${outbound ? p.firstName : actor.name.split(" ")[0]},\n\n${pick(NOTES)}\n\nBest,\n${outbound ? actor.name : p.firstName}`, data: { direction: outbound ? "out" : "in", from: outbound ? us : them, to: [outbound ? them : us], cc: [], messageId }, externalId: messageId }); // prettier-ignore
    }
  }
}

const deals: Record<string, unknown>[] = [];
const dealPeople: Record<string, unknown>[] = [];
const positions = new Map<string, number>();
for (let i = 0; i < 90; i++) {
  const company = pick(companies);
  const pipeline = i % 6 === 0 ? pipelines[1] : pipelines[0];
  if (!pipeline) continue;
  const createdAt = daysAgo(int(2, 170));
  const dealId = id(createdAt);
  const owner = users.find((u) => u.id === company.ownerId) ?? pick(users);
  const status = i < 58 ? "open" : i < 78 ? "won" : "lost";
  const reached = status === "won" ? pipeline.stages.length - 1 : int(0, pipeline.stages.length - 1);
  const stage = pipeline.stages[reached];
  if (!stage) continue;
  const value = int(20, 1200) * 10_000;
  const name = `${company.name} — ${pick(DEAL_KINDS)}`;

  log("created", createdAt, { dealId, companyId: company.id, actorId: owner.id, data: { entity: "deal" } });
  let at = createdAt;
  for (let s = 1; s <= reached; s++) {
    at = Math.min(NOW - 7_200_000, at + int(2, 14) * DAY);
    const from = pipeline.stages[s - 1];
    const to = pipeline.stages[s];
    if (from && to) log("stage_changed", at, { dealId, companyId: company.id, actorId: owner.id, data: { fromStageId: from.id, toStageId: to.id, fromStage: from.name, toStage: to.name } }); // prettier-ignore
  }
  const stageEnteredAt = at;
  let closedAt: number | null = null;
  let outcomeReason: string | null = null;
  if (status !== "open") {
    closedAt = Math.min(NOW - 3_600_000, at + int(1, 20) * DAY);
    outcomeReason = status === "lost" ? pick(LOST) : chance(0.5) ? "Strong fit with their team" : null;
    log(status, closedAt, { dealId, companyId: company.id, actorId: owner.id, data: { reason: outcomeReason, value } }); // prettier-ignore
  }
  if (chance(0.7)) log("note", Math.min(NOW - 600_000, createdAt + int(1, 30) * DAY), { dealId, companyId: company.id, actorId: owner.id, body: pick(NOTES) }); // prettier-ignore

  const key = `${pipeline.id}:${stage.id}:${status}`;
  const position = (positions.get(key) ?? 0) + 1;
  positions.set(key, position);
  deals.push({
    id: dealId, name, pipelineId: pipeline.id, stageId: stage.id, status, value, ownerId: owner.id, companyId: company.id,
    expectedCloseDate: status === "open" ? dateOnly(NOW + int(-10, 75) * DAY) : dateOnly(closedAt ?? NOW),
    outcomeReason, closedAt, position, stageEnteredAt,
    custom: { ...(status === "open" && chance(0.6) ? { [fields.nextStep.id]: pick(["Send proposal", "Book demo", "Legal review", "Intro to CFO"]) } : {}), ...(chance(0.5) ? { [fields.term.id]: pick([6, 12, 24, 36]) } : {}) },
    tagIds: "[]", createdAt, updatedAt: closedAt ?? stageEnteredAt,
  }); // prettier-ignore
  const contacts = people.filter((p) => p.companyId === company.id).slice(0, int(1, 2));
  for (const p of contacts) dealPeople.push({ dealId, personId: p.id });
}
insert("deals", deals);
insert("deal_people", dealPeople, 200);
insert("record_tags", recordTags, 200);
activity.sort((a, b) => (a.occurredAt as number) - (b.occurredAt as number));
insert("activity", activity);

// --- tasks ---------------------------------------------------------------------------------------------
const TASKS = ["Send proposal", "Follow up on pricing", "Book a demo", "Share case study", "Check in after trial", "Prepare contract", "Ask for referral", "Update forecast"]; // prettier-ignore
const tasks: Record<string, unknown>[] = [];
for (let i = 0; i < 70; i++) {
  const createdAt = daysAgo(int(0, 40));
  const done = chance(0.35);
  const onDeal = chance(0.5);
  const target = onDeal ? (pick(deals).id as string) : pick(people.slice(0, 420)).id;
  tasks.push({
    id: id(createdAt), title: pick(TASKS), notes: null,
    dueDate: chance(0.9) ? dateOnly(NOW + int(-6, 14) * DAY) : null,
    doneAt: done ? Math.min(NOW, createdAt + int(1, 5) * DAY) : null,
    ownerId: pick(users).id, entity: onDeal ? "deal" : "person", recordId: target,
    createdBy: pick(users).id, createdAt, updatedAt: createdAt,
  }); // prettier-ignore
}
insert("tasks", tasks);

// --- saved views ---------------------------------------------------------------------------------------
const tagId = (name: string) => tags.find((t) => t.name === name)?.id ?? "";
const admin = users[0]?.id ?? "";
const views = [
  {
    entity: "person",
    name: "Referrals",
    shared: 1,
    config: {
      filter: { and: [{ field: `custom.${fields.source.id}`, op: "eq", value: "referral" }] },
      sort: "createdAt",
      dir: "desc",
      columns: ["email", "companyId", `custom.${fields.source.id}`, "ownerId", "createdAt"],
    },
  },
  {
    entity: "person",
    name: "VIP",
    shared: 0,
    config: { filter: { and: [{ field: "tag", op: "has", value: tagId("VIP") }] } },
  },
  {
    entity: "company",
    name: "Software, 50+ employees",
    shared: 1,
    config: {
      filter: {
        and: [
          { field: `custom.${fields.industry.id}`, op: "eq", value: "software" },
          { field: `custom.${fields.employees.id}`, op: "gte", value: 50 },
        ],
      },
      columns: [
        "domain",
        `custom.${fields.industry.id}`,
        `custom.${fields.employees.id}`,
        "ownerId",
        "tagIds",
      ],
    },
  },
  {
    entity: "deal",
    name: "Open, $20k and more",
    shared: 1,
    config: {
      filter: {
        and: [
          { field: "status", op: "eq", value: "open" },
          { field: "value", op: "gte", value: 2_000_000 },
        ],
      },
      sort: "value",
      dir: "desc",
    },
  },
];
insert(
  "saved_views",
  views.map((view, i) => ({
    id: id(daysAgo(200) + i),
    ...view,
    ownerId: admin,
    position: i + 1,
    createdAt: daysAgo(200),
  })),
);

// --- apply ---------------------------------------------------------------------------------------------
const dir = join(import.meta.dirname, "..", ".wrangler", "tmp");
mkdirSync(dir, { recursive: true });
const file = join(dir, "seed.sql");
writeFileSync(file, out.join("\n"));

const counts = `${users.length} users, ${companies.length} companies, ${peopleRows.length} people, ${deals.length} deals, ${activity.length} timeline entries and ${tasks.length} tasks`;
if (dryRun) {
  console.log(`Dry run: the seed would add ${counts}.`);
  console.log(`The SQL is in ${relative(process.cwd(), file)}. No database was changed.`);
  process.exit(0);
}

const persist = persistTo ? ["--persist-to", persistTo] : [];
const run = (cmd: string[]) =>
  execFileSync("npx", ["wrangler", ...cmd], { stdio: ["ignore", "ignore", "inherit"] });
run(["d1", "migrations", "apply", "DB", "--local", ...persist]);
run(["d1", "execute", "DB", "--local", "--file", file, "--yes", ...persist]);
console.log(`Seeded ${counts}.`);
console.log("Sign in locally as ada@example.com (admin). Run `pnpm dev:setup` once, then `pnpm dev`.");
