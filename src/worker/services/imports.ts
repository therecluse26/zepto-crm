import { z } from "zod";
import { ENTITIES, IMPORT_BATCH_SIZE, MAX_TAGS, type Entity } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { importTargets, mappingIsComplete, REQUIRED_TARGETS } from "../../shared/import";
import { parseMoney } from "../../shared/money";
import { normDomain, normEmail, normName, personName, sortName, splitName } from "../../shared/normalize";
import {
  DATE_FORMATS,
  IMPORT_DUPLICATES,
  type CustomValues,
  type DateFormat,
  type FieldDef,
  type ImportCounts,
  type ImportError,
  type ImportOptions,
  type ImportState,
  type ImportVerdict,
  type Pipeline,
} from "../../shared/types";
import { isAdmin } from "../auth/policy";
import { actorId } from "../auth/principal";
import { utcDay, type Ctx } from "../context";
import { AppError, conflict, forbidden, notFound } from "../errors";
import { ident, join, sql, type Sql } from "../platform/sql";
import { auditInsert } from "./activity-log";
import { assemblePipelines, pipelineQueries } from "./pipelines";
import { invalidField } from "./records/common";
import { checkCustom, fieldFromRow, mergeCustom, parseJson } from "./records/custom";
import { emit } from "./events";
import { defineService } from "./service";
import { isCalendarDate, zId, zText } from "./zod";

/**
 * CSV import. The browser reads the file and sends batches of rows. One batch is one request:
 * one read batch, then one write batch that holds the records and the progress of the import. So a batch
 * is applied completely or not at all, and a repeated request does no harm.
 *
 * The import writes no timeline entry for each row. See docs/decisions.md D-40, D-41 and D-81 to D-88.
 */

const MAX_ERRORS = 100;
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

// --- input ---------------------------------------------------------------------------------------------

const optionsInput = z.object({
  mapping: z.record(z.string().max(200), z.string().max(60)).refine((m) => Object.keys(m).length <= 200, {
    message: "The mapping has too many columns",
  }),
  duplicates: z.enum(IMPORT_DUPLICATES).default("skip"),
  dateFormat: z.enum(DATE_FORMATS).default("ymd"),
  ownerId: zId.nullable().default(null),
  pipelineId: zId.nullable().default(null),
});

/** One row of the file. `cells` has the text of each mapped column, by the key of its import target. */
const rowInput = z.object({
  id: zId,
  cells: z.record(z.string().max(60), z.string().max(4000)),
});
type RowIn = z.output<typeof rowInput>;

// --- state ---------------------------------------------------------------------------------------------

const ZERO: ImportCounts = { created: 0, updated: 0, skipped: 0, failed: 0 };

function nextUtcDay(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

function stateFromRow(ctx: Ctx, row: Record<string, unknown>, writesToday: number): ImportState {
  const status = row.status as ImportState["status"];
  return {
    id: row.id as string,
    entity: row.entity as Entity,
    userId: row.userId as string,
    status,
    fileName: row.fileName as string,
    totalRows: row.totalRows as number,
    nextRow: row.nextRow as number,
    options: parseJson<ImportOptions>(row.options, {
      mapping: {},
      duplicates: "skip",
      dateFormat: "ymd",
      ownerId: null,
      pipelineId: null,
    }),
    counts: { ...ZERO, ...parseJson<Partial<ImportCounts>>(row.counts, {}) },
    errors: parseJson<ImportError[]>(row.errors, []),
    writesToday,
    dailyCap: ctx.config.importDailyWriteCap,
    resumeAt: status === "paused" ? nextUtcDay(ctx.clock.now()) : null,
    createdAt: row.createdAt as number,
    updatedAt: row.updatedAt as number,
  };
}

const COLUMNS = sql`id, entity, userId, status, fileName, totalRows, nextRow, options, counts, errors, createdAt, updatedAt`;

/** Rows that all imports wrote in the current UTC day. */
function writesTodayQuery(ctx: Ctx): Sql {
  return sql`SELECT COALESCE(SUM(writesToday), 0) AS n FROM imports WHERE writesDay = ${utcDay(ctx.clock.now())}`;
}

async function loadImport(ctx: Ctx, id: string): Promise<ImportState> {
  const [rows, writes] = await ctx.db.batch([
    sql`SELECT ${COLUMNS} FROM imports WHERE id = ${id}`,
    writesTodayQuery(ctx),
  ]);
  const row = rows?.rows[0];
  if (!row) throw notFound("The import");
  return stateFromRow(ctx, row, (writes?.rows[0]?.n as number | undefined) ?? 0);
}

/** A member works only on the imports that the member started. An admin works on all imports. */
function assertOwn(ctx: Ctx, state: ImportState): void {
  if (state.userId !== actorId(ctx.principal) && !isAdmin(ctx.principal)) throw forbidden();
}

// --- cell values ---------------------------------------------------------------------------------------

/** A problem with one row. The row is not imported; the import continues. */
class RowError extends Error {}

type Cells = Record<string, string>;

function cell(cells: Cells, key: string): string {
  return (cells[key] ?? "").trim();
}

function textCell(cells: Cells, key: string, label: string, max: number): string | null {
  const value = cell(cells, key);
  if (value.length > max) throw new RowError(`${label} is too long. The limit is ${max} characters.`);
  return value === "" ? null : value;
}

const pad = (n: string) => n.padStart(2, "0");

/** Reads a date cell. `2026-04-03` always works. The format gives the order of the parts in `03/04/2026`. */
export function parseDateCell(text: string, format: DateFormat): string | null {
  const value = text.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(value);
  let date: string;
  if (iso) {
    date = `${iso[1]}-${pad(iso[2] ?? "")}-${pad(iso[3] ?? "")}`;
  } else {
    const parts = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})(?:[T ].*)?$/.exec(value);
    if (!parts) return null;
    const [a, b, c] = [parts[1] ?? "", parts[2] ?? "", parts[3] ?? ""];
    if (a.length === 4) date = `${a}-${pad(b)}-${pad(c)}`;
    else {
      const year = c.length === 2 ? `20${c}` : c;
      if (year.length !== 4) return null;
      date = format === "dmy" ? `${year}-${pad(b)}-${pad(a)}` : `${year}-${pad(a)}-${pad(b)}`;
    }
  }
  return isCalendarDate(date) ? date : null;
}

function customCell(field: FieldDef, raw: string, format: DateFormat): unknown {
  const option = (text: string): string => {
    const wanted = text.trim().toLowerCase();
    const found = field.options?.find((o) => o.label.trim().toLowerCase() === wanted || o.id === text.trim());
    if (!found) throw new RowError(`${field.label}: “${text.trim()}” is not an option of the field.`);
    return found.id;
  };
  switch (field.type) {
    case "number": {
      const n = Number(raw.replace(/[\s,]/g, ""));
      if (!Number.isFinite(n)) throw new RowError(`${field.label}: “${raw}” is not a number.`);
      return n;
    }
    case "date": {
      const date = parseDateCell(raw, format);
      if (!date) throw new RowError(`${field.label}: “${raw}” is not a date.`);
      return date;
    }
    case "select":
      return option(raw);
    case "multiselect":
      return raw
        .split(/[,;|]/)
        .filter((part) => part.trim() !== "")
        .map(option);
    default:
      return raw;
  }
}

// --- reference data -------------------------------------------------------------------------------------

interface NewCompany {
  id: string;
  name: string;
  nameNorm: string;
  domain: string | null;
  phone: string | null;
  address: string | null;
  ownerId: string | null;
  custom: string;
  tagIds: string;
}

/** What one batch needs to know about the workspace, and what it adds to it. */
interface Refs {
  now: number;
  options: ImportOptions;
  /** Email to ID, active users only. */
  users: Map<string, string>;
  /** Lowercase tag name to ID. */
  tags: Map<string, string>;
  newTags: { id: string; name: string }[];
  fields: FieldDef[];
  currency: string;
  pipeline: Pipeline | null;
  /** Normalised company name to ID: the companies that the rows name and that exist. */
  companies: Map<string, string>;
  newCompanies: NewCompany[];
  /** Tag links to write: `[tagId, recordId]`. */
  tagLinks: [string, string][];
}

function ownerOf(refs: Refs, cells: Cells): string | null | undefined {
  const email = normEmail(cell(cells, "owner"));
  if (email === null) return undefined;
  return refs.users.get(email);
}

function tagsOf(refs: Refs, cells: Cells): string[] {
  const names = cell(cells, "tags")
    .split(/[,;|]/)
    .map((name) => name.trim().replace(/\s+/g, " "))
    .filter((name) => name !== "");
  const ids: string[] = [];
  for (const name of names) {
    if (name.length > 40)
      throw new RowError(`The tag “${name.slice(0, 20)}…” is too long. The limit is 40 characters.`);
    let id = refs.tags.get(name.toLowerCase());
    if (!id) {
      if (refs.tags.size >= MAX_TAGS) {
        throw new RowError(
          `The tag “${name}” does not exist and the workspace has ${MAX_TAGS} tags already.`,
        );
      }
      id = uuidv7(refs.now);
      refs.tags.set(name.toLowerCase(), id);
      refs.newTags.push({ id, name });
    }
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > 50) throw new RowError("A record can have 50 tags at most.");
  return ids;
}

function customOf(refs: Refs, cells: Cells): CustomValues {
  const patch: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(cells)) {
    if (!key.startsWith("custom.") || raw.trim() === "") continue;
    const field = refs.fields.find((f) => f.id === key.slice(7));
    if (!field) continue;
    patch[field.id] = customCell(field, raw.trim(), refs.options.dateFormat);
  }
  try {
    return mergeCustom({}, checkCustom(refs.fields, patch));
  } catch (error) {
    if (error instanceof AppError && Array.isArray(error.details)) {
      const first = error.details[0] as { message?: string } | undefined;
      throw new RowError(`${first?.message ?? "A custom field is not valid"}.`);
    }
    throw error;
  }
}

/** The ID of the company that a row names. Makes the company if it does not exist. */
function companyOf(refs: Refs, cells: Cells, ownerId: string | null): string | null {
  const name = textCell(cells, "company", "Company", 200);
  if (name === null) return null;
  const key = normName(name);
  let id = refs.companies.get(key);
  if (!id) {
    id = uuidv7(refs.now);
    refs.companies.set(key, id);
    refs.newCompanies.push({
      id,
      name,
      nameNorm: key,
      domain: null,
      phone: null,
      address: null,
      ownerId,
      custom: "{}",
      tagIds: "[]",
    });
  }
  return id;
}

/** Adds the tags of a row to a record that exists. Returns the tags that the record did not have. */
function addTags(record: { tagIds: string[] }, tagIds: string[]): string[] {
  const added = tagIds.filter((id) => !record.tagIds.includes(id));
  record.tagIds = [...record.tagIds, ...added];
  return added;
}

// --- the plan of one batch ------------------------------------------------------------------------------

interface Plan {
  verdicts: ImportVerdict[];
  /** Statements that write the records. `guard` is a condition that each statement must include. */
  statements: (guard: Sql, importId: string | null) => Sql[];
}

/** `INSERT … SELECT … FROM json_each(?)`: many rows, one statement, few bound parameters. */
function insertFromJson(
  table: string,
  columns: readonly string[],
  rows: unknown[],
  fixed: Record<string, unknown>,
  guard: Sql,
): Sql {
  const names = [...columns, ...Object.keys(fixed)].map(ident);
  const values = [
    ...columns.map((column) => sql`json_extract(value, ${`$.${column}`})`),
    ...Object.values(fixed).map((value) => sql`${value}`),
  ];
  return sql`INSERT OR IGNORE INTO ${ident(table)} (${join(names, sql`, `)})
    SELECT ${join(values, sql`, `)} FROM json_each(${JSON.stringify(rows)}) WHERE ${guard}`;
}

/** `UPDATE … FROM json_each(?)`: sets the given columns of many rows with one statement. */
function updateFromJson(
  table: string,
  columns: readonly string[],
  rows: unknown[],
  now: number,
  guard: Sql,
): Sql {
  const set = columns.map((column) => sql`${ident(column)} = json_extract(j.value, ${`$.${column}`})`);
  return sql`UPDATE ${ident(table)} SET ${join(set, sql`, `)}, updatedAt = ${now}
    FROM json_each(${JSON.stringify(rows)}) AS j
    WHERE ${ident(table)}.id = json_extract(j.value, '$.id') AND ${guard}`;
}

function sharedStatements(refs: Refs, entity: Entity, guard: Sql, importId: string | null): Sql[] {
  const out: Sql[] = [];
  if (refs.newTags.length > 0) {
    out.push(
      insertFromJson("tags", ["id", "name"], refs.newTags, { color: "gray", createdAt: refs.now }, guard),
    );
  }
  if (refs.newCompanies.length > 0) {
    out.push(
      insertFromJson(
        "companies",
        ["id", "name", "nameNorm", "domain", "phone", "address", "ownerId", "custom", "tagIds"],
        refs.newCompanies,
        { importId, createdAt: refs.now, updatedAt: refs.now },
        guard,
      ),
    );
  }
  if (refs.tagLinks.length > 0) {
    out.push(
      sql`INSERT OR IGNORE INTO record_tags (tagId, entity, recordId)
          SELECT json_extract(value, '$[0]'), ${entity}, json_extract(value, '$[1]')
          FROM json_each(${JSON.stringify(refs.tagLinks)}) WHERE ${guard}`,
    );
  }
  return out;
}

const names = (values: (string | null)[]): string => JSON.stringify([...new Set(values.filter(Boolean))]);
const inJson = (list: string) => sql`IN (SELECT value FROM json_each(${list}))`;

// --- people ---

interface PersonWork {
  id: string;
  firstName: string;
  lastName: string;
  sortName: string;
  email: string | null;
  phone: string | null;
  title: string | null;
  companyId: string | null;
  ownerId: string | null;
  custom: CustomValues;
  tagIds: string[];
  isNew: boolean;
  changed: boolean;
}

const PERSON_SELECT = sql`p.id, p.firstName, p.lastName, p.sortName, p.email, p.phone, p.title, p.companyId,
  p.ownerId, p.custom, p.tagIds`;
const PERSON_COLUMNS = ["firstName", "lastName", "sortName", "phone", "title", "companyId", "ownerId", "custom", "tagIds"]; // prettier-ignore

function personFromRow(row: Record<string, unknown>): PersonWork {
  return {
    id: row.id as string,
    firstName: row.firstName as string,
    lastName: row.lastName as string,
    sortName: row.sortName as string,
    email: (row.email as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    title: (row.title as string | null) ?? null,
    companyId: (row.companyId as string | null) ?? null,
    ownerId: (row.ownerId as string | null) ?? null,
    custom: parseJson<CustomValues>(row.custom, {}),
    tagIds: parseJson<string[]>(row.tagIds, []),
    isNew: false,
    changed: false,
  };
}

const jsonRecord = <T extends { custom: CustomValues; tagIds: string[] }>(work: T) => ({
  ...work,
  custom: JSON.stringify(work.custom),
  tagIds: JSON.stringify(work.tagIds),
});

function personNames(cells: Cells): { firstName: string; lastName: string } {
  let firstName = cell(cells, "firstName");
  let lastName = cell(cells, "lastName");
  if (firstName === "" && lastName === "") ({ firstName, lastName } = splitName(cell(cells, "fullName")));
  return { firstName, lastName };
}

function planPeople(refs: Refs, rows: RowIn[], firstRow: number, found: Record<string, unknown>[][]): Plan {
  const byEmail = new Map<string, PersonWork>();
  const byName = new Map<string, PersonWork>();
  for (const row of found[0] ?? []) {
    const person = personFromRow(row);
    byEmail.set(row.matchEmail as string, person);
  }
  for (const row of found[1] ?? []) {
    const person = personFromRow(row);
    if (!byName.has(person.sortName)) byName.set(person.sortName, person);
  }
  const created: PersonWork[] = [];
  const updated = new Set<PersonWork>();
  const strategy = refs.options.duplicates;

  const verdicts = rows.map((row, index): ImportVerdict => {
    const line = firstRow + index + 2;
    let name = "";
    try {
      const { firstName, lastName } = personNames(row.cells);
      const emailText = cell(row.cells, "email");
      const email = normEmail(emailText);
      name = personName({ firstName, lastName, email });
      if (firstName.length > 120 || lastName.length > 120) {
        throw new RowError("The name is too long. The limit is 120 characters for each part.");
      }
      if (email !== null && (email.length > 254 || !EMAIL.test(email))) {
        throw new RowError(`“${emailText}” is not an email address.`);
      }
      if (firstName === "" && lastName === "" && email === null) {
        throw new RowError("The row has no name and no email.");
      }
      const phone = textCell(row.cells, "phone", "Phone", 60);
      const title = textCell(row.cells, "title", "Job title", 160);
      const owner = ownerOf(refs, row.cells);
      const custom = customOf(refs, row.cells);
      const sort = sortName(firstName, lastName, email);

      const match =
        email !== null ? byEmail.get(email) : strategy === "create" ? undefined : byName.get(sort);
      const why =
        email !== null
          ? "A person with this email exists already."
          : "A person with this name exists already.";
      if (match && strategy === "create") throw new RowError(why);
      if (match && strategy === "skip") return { row: line, action: "skip", name, message: why };

      // The steps that can add a tag or a company come last. A row with an error adds nothing.
      const tagIds = tagsOf(refs, row.cells);
      if (match) {
        const before = JSON.stringify(match);
        if (firstName !== "" || lastName !== "") {
          match.firstName = firstName;
          match.lastName = lastName;
        }
        match.sortName = sortName(match.firstName, match.lastName, match.email);
        match.phone = phone ?? match.phone;
        match.title = title ?? match.title;
        match.companyId = companyOf(refs, row.cells, match.ownerId) ?? match.companyId;
        match.ownerId = owner ?? match.ownerId;
        match.custom = mergeCustom(match.custom, custom);
        const added = addTags(match, tagIds);
        if (JSON.stringify(match) === before) {
          return {
            row: line,
            action: "skip",
            name,
            message: "The person exists already and has the same data.",
          };
        }
        for (const tagId of added) refs.tagLinks.push([tagId, match.id]);
        match.changed = true;
        if (!match.isNew) updated.add(match);
        return { row: line, action: "update", name: personName(match), message: null };
      }

      const ownerId = owner ?? refs.options.ownerId;
      const person: PersonWork = {
        id: row.id,
        firstName,
        lastName,
        sortName: sort,
        email,
        phone,
        title,
        companyId: companyOf(refs, row.cells, ownerId),
        ownerId,
        custom,
        tagIds,
        isNew: true,
        changed: true,
      };
      created.push(person);
      if (email !== null) byEmail.set(email, person);
      else byName.set(sort, person);
      for (const tagId of tagIds) refs.tagLinks.push([tagId, person.id]);
      return { row: line, action: "create", name, message: null };
    } catch (error) {
      if (error instanceof RowError) return { row: line, action: "error", name, message: error.message };
      throw error;
    }
  });

  return {
    verdicts,
    statements: (guard, importId) => {
      const out = sharedStatements(refs, "person", guard, importId);
      if (created.length > 0) {
        out.push(
          insertFromJson(
            "people",
            ["id", "email", ...PERSON_COLUMNS],
            created.map(jsonRecord),
            { importId, createdAt: refs.now, updatedAt: refs.now },
            guard,
          ),
        );
      }
      if (updated.size > 0) {
        out.push(updateFromJson("people", PERSON_COLUMNS, [...updated].map(jsonRecord), refs.now, guard));
      }
      return out;
    },
  };
}

// --- companies ---

interface CompanyWork {
  id: string;
  name: string;
  nameNorm: string;
  domain: string | null;
  phone: string | null;
  address: string | null;
  ownerId: string | null;
  custom: CustomValues;
  tagIds: string[];
  isNew: boolean;
}

const COMPANY_COLUMNS = ["name", "nameNorm", "domain", "phone", "address", "ownerId", "custom", "tagIds"];

function planCompanies(
  refs: Refs,
  rows: RowIn[],
  firstRow: number,
  found: Record<string, unknown>[][],
): Plan {
  const byName = new Map<string, CompanyWork>();
  for (const row of found[0] ?? []) {
    const nameNorm = row.nameNorm as string;
    if (byName.has(nameNorm)) continue;
    byName.set(nameNorm, {
      id: row.id as string,
      name: row.name as string,
      nameNorm,
      domain: (row.domain as string | null) ?? null,
      phone: (row.phone as string | null) ?? null,
      address: (row.address as string | null) ?? null,
      ownerId: (row.ownerId as string | null) ?? null,
      custom: parseJson<CustomValues>(row.custom, {}),
      tagIds: parseJson<string[]>(row.tagIds, []),
      isNew: false,
    });
  }
  const created: CompanyWork[] = [];
  const updated = new Set<CompanyWork>();
  const strategy = refs.options.duplicates;

  const verdicts = rows.map((row, index): ImportVerdict => {
    const line = firstRow + index + 2;
    const name = cell(row.cells, "name");
    try {
      if (name === "") throw new RowError("The row has no name.");
      if (name.length > 200) throw new RowError("The name is too long. The limit is 200 characters.");
      const nameNorm = normName(name);
      const domainText = cell(row.cells, "domain");
      const domain = normDomain(domainText);
      if (domain !== null && (domain.length > 253 || !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(domain))) {
        throw new RowError(`“${domainText}” is not a domain.`);
      }
      const phone = textCell(row.cells, "phone", "Phone", 60);
      const address = textCell(row.cells, "address", "Address", 500);
      const owner = ownerOf(refs, row.cells);
      const custom = customOf(refs, row.cells);

      const match = strategy === "create" ? undefined : byName.get(nameNorm);
      if (match && strategy === "skip") {
        return { row: line, action: "skip", name, message: "A company with this name exists already." };
      }
      const tagIds = tagsOf(refs, row.cells);
      if (match) {
        const before = JSON.stringify(match);
        match.domain = domain ?? match.domain;
        match.phone = phone ?? match.phone;
        match.address = address ?? match.address;
        match.ownerId = owner ?? match.ownerId;
        match.custom = mergeCustom(match.custom, custom);
        const added = addTags(match, tagIds);
        if (JSON.stringify(match) === before) {
          return {
            row: line,
            action: "skip",
            name,
            message: "The company exists already and has the same data.",
          };
        }
        for (const tagId of added) refs.tagLinks.push([tagId, match.id]);
        if (!match.isNew) updated.add(match);
        return { row: line, action: "update", name: match.name, message: null };
      }
      const company: CompanyWork = {
        id: row.id,
        name,
        nameNorm,
        domain,
        phone,
        address,
        ownerId: owner ?? refs.options.ownerId,
        custom,
        tagIds,
        isNew: true,
      };
      created.push(company);
      if (strategy !== "create") byName.set(nameNorm, company);
      for (const tagId of tagIds) refs.tagLinks.push([tagId, company.id]);
      return { row: line, action: "create", name, message: null };
    } catch (error) {
      if (error instanceof RowError) return { row: line, action: "error", name, message: error.message };
      throw error;
    }
  });

  return {
    verdicts,
    statements: (guard, importId) => {
      const out = sharedStatements(refs, "company", guard, importId);
      if (created.length > 0) {
        out.push(
          insertFromJson(
            "companies",
            ["id", ...COMPANY_COLUMNS],
            created.map(jsonRecord),
            { importId, createdAt: refs.now, updatedAt: refs.now },
            guard,
          ),
        );
      }
      if (updated.size > 0) {
        out.push(updateFromJson("companies", COMPANY_COLUMNS, [...updated].map(jsonRecord), refs.now, guard));
      }
      return out;
    },
  };
}

// --- deals ---

const STATUS_WORDS: Record<string, "open" | "won" | "lost"> = {
  "": "open",
  open: "open",
  won: "won",
  "closed won": "won",
  lost: "lost",
  "closed lost": "lost",
};

function planDeals(refs: Refs, rows: RowIn[], firstRow: number, found: Record<string, unknown>[][]): Plan {
  const pipeline = refs.pipeline;
  if (!pipeline) throw invalidField("options.pipelineId", "This pipeline does not exist");
  const people = new Map<string, string>();
  for (const row of found[0] ?? []) people.set(row.email as string, row.personId as string);
  const ends = new Map<string, number>();
  for (const row of found[1] ?? []) ends.set(row.id as string, (row.last as number | null) ?? 0);

  const created: Record<string, unknown>[] = [];
  const links: [string, string][] = [];

  const verdicts = rows.map((row, index): ImportVerdict => {
    const line = firstRow + index + 2;
    const name = cell(row.cells, "name");
    try {
      if (name === "") throw new RowError("The row has no name.");
      if (name.length > 200) throw new RowError("The name is too long. The limit is 200 characters.");
      const valueText = cell(row.cells, "value");
      // Text without a digit is not an amount. `parseMoney` reads it as an empty input.
      const value = valueText !== "" && !/\d/.test(valueText) ? null : parseMoney(valueText, refs.currency);
      if (value === null || !Number.isSafeInteger(value))
        throw new RowError(`Value: “${valueText}” is not an amount.`);
      const stageText = cell(row.cells, "stage");
      const stage =
        stageText === ""
          ? pipeline.stages[0]
          : pipeline.stages.find((s) => s.name.trim().toLowerCase() === stageText.toLowerCase());
      if (!stage) throw new RowError(`“${stageText}” is not a stage of the pipeline ${pipeline.name}.`);
      const statusText = cell(row.cells, "status");
      const status = STATUS_WORDS[statusText.toLowerCase()];
      if (!status) throw new RowError(`Status: “${statusText}” is not open, won or lost.`);
      const closeText = cell(row.cells, "expectedCloseDate");
      const expectedCloseDate = closeText === "" ? null : parseDateCell(closeText, refs.options.dateFormat);
      if (closeText !== "" && expectedCloseDate === null) {
        throw new RowError(`Expected close: “${closeText}” is not a date.`);
      }
      const ownerId = ownerOf(refs, row.cells) ?? refs.options.ownerId;
      const custom = customOf(refs, row.cells);
      const tagIds = tagsOf(refs, row.cells);
      const companyId = companyOf(refs, row.cells, ownerId);
      const personEmail = normEmail(cell(row.cells, "person"));
      const personId = personEmail === null ? undefined : people.get(personEmail);

      const position = (ends.get(stage.id) ?? 0) + 1;
      if (status === "open") ends.set(stage.id, position);
      created.push({
        id: row.id,
        name,
        stageId: stage.id,
        status,
        value,
        ownerId,
        companyId,
        expectedCloseDate,
        closedAt: status === "open" ? null : refs.now,
        position,
        custom: JSON.stringify(custom),
        tagIds: JSON.stringify(tagIds),
      });
      if (personId) links.push([row.id, personId]);
      for (const tagId of tagIds) refs.tagLinks.push([tagId, row.id]);
      return { row: line, action: "create", name, message: null };
    } catch (error) {
      if (error instanceof RowError) return { row: line, action: "error", name, message: error.message };
      throw error;
    }
  });

  return {
    verdicts,
    statements: (guard, importId) => {
      const out = sharedStatements(refs, "deal", guard, importId);
      if (created.length > 0) {
        out.push(
          insertFromJson(
            "deals",
            ["id", "name", "stageId", "status", "value", "ownerId", "companyId", "expectedCloseDate", "closedAt", "position", "custom", "tagIds"], // prettier-ignore
            created,
            {
              pipelineId: pipeline.id,
              stageEnteredAt: refs.now,
              importId,
              createdAt: refs.now,
              updatedAt: refs.now,
            },
            guard,
          ),
        );
      }
      if (links.length > 0) {
        out.push(
          sql`INSERT OR IGNORE INTO deal_people (dealId, personId)
              SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
              FROM json_each(${JSON.stringify(links)}) WHERE ${guard}`,
        );
      }
      return out;
    },
  };
}

/**
 * Reads what the rows need and decides what to do with each row. It writes nothing. The preview and the
 * batch use the same plan, so the preview shows what the import does.
 */
async function planRows(
  ctx: Ctx,
  entity: Entity,
  options: ImportOptions,
  rows: RowIn[],
  firstRow: number,
): Promise<Plan> {
  const cells = rows.map((row) => row.cells);
  const companyNames = names(
    cells.map((c) => normName(cell(c, entity === "company" ? "name" : "company")) || null),
  );
  const emails = names(cells.map((c) => normEmail(cell(c, entity === "deal" ? "person" : "email"))));

  const lookups: Sql[] = [];
  if (entity === "person") {
    const noEmail = cells.filter((c) => normEmail(cell(c, "email")) === null).map(personNames);
    const sortNames = names(noEmail.map((n) => sortName(n.firstName, n.lastName) || null));
    lookups.push(
      // A person has the address as the primary address or as an extra address.
      sql`SELECT p.email AS matchEmail, ${PERSON_SELECT} FROM people p WHERE p.email ${inJson(emails)}
          UNION ALL
          SELECT e.email AS matchEmail, ${PERSON_SELECT}
          FROM person_emails e JOIN people p ON p.id = e.personId WHERE e.email ${inJson(emails)}`,
      sql`SELECT id, firstName, lastName, sortName, email, phone, title, companyId, ownerId, custom, tagIds
          FROM people WHERE sortName ${inJson(options.duplicates === "create" ? "[]" : sortNames)} AND email IS NULL
          ORDER BY sortName, id`,
    );
  } else if (entity === "company") {
    lookups.push(
      sql`SELECT id, name, nameNorm, domain, phone, address, ownerId, custom, tagIds FROM companies
          WHERE nameNorm ${inJson(options.duplicates === "create" ? "[]" : companyNames)} ORDER BY nameNorm, id`,
    );
  } else {
    lookups.push(
      sql`SELECT email, id AS personId FROM people WHERE email ${inJson(emails)}
          UNION ALL SELECT email, personId FROM person_emails WHERE email ${inJson(emails)}`,
      sql`SELECT s.id, (SELECT MAX(d.position) FROM deals d
            WHERE d.pipelineId = s.pipelineId AND d.status = 'open' AND d.stageId = s.id) AS last
          FROM stages s WHERE s.pipelineId = ${options.pipelineId}`,
    );
  }

  const [users, tags, fields, pipelines, stages, workspace, linked, ...found] = await ctx.db.batch([
    sql`SELECT id, email FROM users WHERE status = 'active'`,
    sql`SELECT id, name FROM tags`,
    sql`SELECT id, entity, label, type, options, position, archivedAt FROM field_defs
        WHERE entity = ${entity} AND archivedAt IS NULL ORDER BY position, id`,
    ...pipelineQueries(),
    sql`SELECT value FROM settings WHERE key = 'workspace'`,
    sql`SELECT id, nameNorm FROM companies WHERE nameNorm ${inJson(entity === "company" ? "[]" : companyNames)}
        ORDER BY nameNorm, id DESC`,
    ...lookups,
  ]);

  const refs: Refs = {
    now: ctx.clock.now(),
    options,
    users: new Map((users?.rows ?? []).map((u) => [(u.email as string).toLowerCase(), u.id as string])),
    tags: new Map((tags?.rows ?? []).map((t) => [(t.name as string).toLowerCase(), t.id as string])),
    newTags: [],
    fields: (fields?.rows ?? []).map(fieldFromRow),
    currency: parseJson<{ currency?: string }>(workspace?.rows[0]?.value, {}).currency ?? "USD",
    pipeline:
      assemblePipelines(pipelines?.rows ?? [], stages?.rows ?? []).find(
        (p) => p.id === options.pipelineId && p.archivedAt === null,
      ) ?? null,
    // The oldest company wins when two companies have the same name.
    companies: new Map((linked?.rows ?? []).map((c) => [c.nameNorm as string, c.id as string])),
    newCompanies: [],
    tagLinks: [],
  };
  const foundRows = found.map((result) => result.rows);
  if (entity === "person") return planPeople(refs, rows, firstRow, foundRows);
  if (entity === "company") return planCompanies(refs, rows, firstRow, foundRows);
  return planDeals(refs, rows, firstRow, foundRows);
}

function countVerdicts(verdicts: ImportVerdict[]): ImportCounts {
  const counts = { ...ZERO };
  for (const v of verdicts) {
    if (v.action === "create") counts.created += 1;
    else if (v.action === "update") counts.updated += 1;
    else if (v.action === "skip") counts.skipped += 1;
    else counts.failed += 1;
  }
  return counts;
}

/** Checks the options against the workspace. `start` and `preview` use it. */
async function checkOptions(ctx: Ctx, entity: Entity, options: ImportOptions): Promise<void> {
  const [fields, pipelines, stages, owner] = await ctx.db.batch([
    sql`SELECT id, entity, label, type, options, position, archivedAt FROM field_defs
        WHERE entity = ${entity} AND archivedAt IS NULL`,
    ...pipelineQueries(),
    sql`SELECT id FROM users WHERE id = ${options.ownerId} AND status = 'active'`,
  ]);
  const targets = importTargets(entity, (fields?.rows ?? []).map(fieldFromRow)).map((t) => t.key);
  const mapped = Object.values(options.mapping);
  for (const key of mapped) {
    if (!targets.includes(key))
      throw invalidField("options.mapping", `“${key}” is not a field of the import`);
  }
  if (new Set(mapped).size !== mapped.length) {
    throw invalidField("options.mapping", "Two columns map to the same field");
  }
  if (!mappingIsComplete(entity, mapped)) throw invalidField("options.mapping", REQUIRED_TARGETS[entity]);
  if (options.ownerId && !owner?.rows[0]) throw invalidField("options.ownerId", "This user does not exist");
  if (entity === "deal") {
    const pipeline = assemblePipelines(pipelines?.rows ?? [], stages?.rows ?? []).find(
      (p) => p.id === options.pipelineId && p.archivedAt === null,
    );
    if (!pipeline) throw invalidField("options.pipelineId", "Select a pipeline for the deals");
    if (pipeline.stages.length === 0) throw invalidField("options.pipelineId", "The pipeline has no stage");
  }
}

// --- services ------------------------------------------------------------------------------------------

export const previewImport = defineService({
  name: "imports.preview",
  summary:
    "Shows what an import does with the first rows of a file: create, update, skip or error. It writes nothing.",
  permission: "records.import",
  input: z.object({
    entity: z.enum(ENTITIES),
    options: optionsInput,
    rows: z.array(rowInput).min(1).max(20),
  }),
  run: async (ctx, input) => {
    await checkOptions(ctx, input.entity, input.options);
    const plan = await planRows(ctx, input.entity, input.options, input.rows, 0);
    return { verdicts: plan.verdicts, counts: countVerdicts(plan.verdicts) };
  },
});

export const startImport = defineService({
  name: "imports.start",
  summary:
    "Starts an import. The client then sends the rows in order with `imports.batch`. The client may set the ID (UUIDv7).",
  permission: "records.import",
  input: z.object({
    id: zId.optional(),
    entity: z.enum(ENTITIES),
    fileName: zText(200),
    totalRows: z.number().int().min(1).max(1_000_000),
    options: optionsInput,
  }),
  run: async (ctx, input) => {
    const now = ctx.clock.now();
    const id = input.id ?? uuidv7(now);
    const existing = await ctx.db.first(sql`SELECT id FROM imports WHERE id = ${id}`);
    if (existing) return loadImport(ctx, id);
    await checkOptions(ctx, input.entity, input.options);
    await ctx.db.batch([
      sql`INSERT INTO imports (id, entity, userId, status, fileName, totalRows, nextRow, options, counts, errors, createdAt, updatedAt)
          VALUES (${id}, ${input.entity}, ${actorId(ctx.principal)}, 'running', ${input.fileName}, ${input.totalRows}, 0,
            ${JSON.stringify(input.options)}, ${JSON.stringify(ZERO)}, '[]', ${now}, ${now})`,
      auditInsert(ctx, "import_started", `Import started: ${input.fileName}`, {
        importId: id,
        entity: input.entity,
        rows: input.totalRows,
      }),
    ]);
    return loadImport(ctx, id);
  },
});

export const importBatch = defineService({
  name: "imports.batch",
  summary: `Imports the next rows of a file, ${IMPORT_BATCH_SIZE} rows at most. \`firstRow\` must be the \`nextRow\` of the import. The result has status \`paused\` when the daily write limit is reached.`,
  permission: "records.import",
  input: z.object({
    id: zId,
    firstRow: z.number().int().min(0),
    rows: z.array(rowInput).min(1).max(IMPORT_BATCH_SIZE),
  }),
  run: async (ctx, input): Promise<ImportState> => {
    const state = await loadImport(ctx, input.id);
    assertOwn(ctx, state);
    if (state.status === "done" || state.status === "cancelled") {
      throw conflict(`The import is ${state.status === "done" ? "complete" : "cancelled"}`);
    }
    // A repeated request for rows that the import has already. The first request did the work.
    if (input.firstRow + input.rows.length <= state.nextRow) return state;
    if (input.firstRow !== state.nextRow) {
      throw conflict("The import expects a different row", { nextRow: state.nextRow });
    }
    if (input.firstRow + input.rows.length > state.totalRows) {
      throw invalidField("rows", "The import has fewer rows than this");
    }

    const now = ctx.clock.now();
    const cap = state.dailyCap;
    if (cap > 0 && state.writesToday >= cap) {
      if (state.status !== "paused") {
        await ctx.db.run(
          sql`UPDATE imports SET status = 'paused', updatedAt = ${now} WHERE id = ${state.id}`,
        );
      }
      return { ...state, status: "paused", resumeAt: nextUtcDay(now) };
    }

    const before = ctx.db.meter.rowsWritten;
    const plan = await planRows(ctx, state.entity, state.options, input.rows, input.firstRow);
    const batch = countVerdicts(plan.verdicts);
    const counts: ImportCounts = {
      created: state.counts.created + batch.created,
      updated: state.counts.updated + batch.updated,
      skipped: state.counts.skipped + batch.skipped,
      failed: state.counts.failed + batch.failed,
    };
    const errors = [
      ...state.errors,
      ...plan.verdicts
        .filter((v) => v.action === "error")
        .map((v): ImportError => ({ row: v.row, message: v.message ?? "The row is not valid." })),
    ].slice(0, MAX_ERRORS);
    const nextRow = input.firstRow + input.rows.length;
    const done = nextRow >= state.totalRows;

    // Each statement works only while the import still waits for this batch. Two requests with the same
    // batch cannot both write.
    const guard = sql`(SELECT nextRow FROM imports WHERE id = ${state.id}) = ${input.firstRow}`;
    const statements = plan.statements(guard, state.id);
    if (done) {
      statements.push(
        sql`INSERT INTO activity (id, kind, occurredAt, createdAt, actorId, title, data)
            SELECT ${uuidv7(now)}, 'audit.import_completed', ${now}, ${now}, ${actorId(ctx.principal)},
              ${`Import completed: ${state.fileName}`},
              ${JSON.stringify({ importId: state.id, entity: state.entity, counts })}
            WHERE ${guard}`,
      );
    }
    statements.push(
      sql`UPDATE imports SET nextRow = ${nextRow}, counts = ${JSON.stringify(counts)}, errors = ${JSON.stringify(errors)},
            status = ${done ? "done" : "running"}, updatedAt = ${now}
          WHERE id = ${state.id} AND nextRow = ${input.firstRow}`,
    );
    const results = await ctx.db.batch(statements);
    if (results[results.length - 1]?.changes !== 1) {
      throw conflict("Another request sent this batch", { nextRow: state.nextRow });
    }
    // An import sends one event when it is complete, not one event for each row. See docs/decisions.md D-41.
    if (done) {
      emit(ctx, "import.completed", {
        import: {
          id: state.id,
          entity: state.entity,
          fileName: state.fileName,
          totalRows: state.totalRows,
          counts,
        },
      });
    }

    // The database reports the rows that it wrote, indexes included. The limit uses this real number.
    const day = utcDay(now);
    const written = ctx.db.meter.rowsWritten - before + 1;
    await ctx.db.run(
      sql`UPDATE imports SET writesToday = CASE WHEN writesDay = ${day} THEN writesToday + ${written} ELSE ${written} END,
            writesDay = ${day} WHERE id = ${state.id}`,
    );
    return {
      ...state,
      status: done ? "done" : "running",
      nextRow,
      counts,
      errors,
      writesToday: state.writesToday + written,
      resumeAt: null,
      updatedAt: now,
    };
  },
});

export const listImports = defineService({
  name: "imports.list",
  summary: "Lists the 20 newest imports of the workspace.",
  permission: "records.import",
  input: z.object({}),
  run: async (ctx) => {
    const [rows, writes] = await ctx.db.batch([
      sql`SELECT ${COLUMNS} FROM imports ORDER BY id DESC LIMIT 20`,
      writesTodayQuery(ctx),
    ]);
    const writesToday = (writes?.rows[0]?.n as number | undefined) ?? 0;
    return {
      items: (rows?.rows ?? []).map((row) => stateFromRow(ctx, row, writesToday)),
      writesToday,
      dailyCap: ctx.config.importDailyWriteCap,
    };
  },
});

export const getImport = defineService({
  name: "imports.get",
  summary: "Returns one import with its progress, its counts and its first 100 errors.",
  permission: "records.import",
  input: z.object({ id: zId }),
  run: (ctx, { id }) => loadImport(ctx, id),
});

export const cancelImport = defineService({
  name: "imports.cancel",
  summary: "Stops an import. The records that it made stay.",
  permission: "records.import",
  input: z.object({ id: zId }),
  run: async (ctx, { id }): Promise<ImportState> => {
    const state = await loadImport(ctx, id);
    assertOwn(ctx, state);
    if (state.status === "done" || state.status === "cancelled") return state;
    const now = ctx.clock.now();
    await ctx.db.batch([
      sql`UPDATE imports SET status = 'cancelled', updatedAt = ${now} WHERE id = ${id}`,
      auditInsert(ctx, "import_cancelled", `Import cancelled: ${state.fileName}`, {
        importId: id,
        entity: state.entity,
        counts: state.counts,
        nextRow: state.nextRow,
      }),
    ]);
    return { ...state, status: "cancelled", resumeAt: null, updatedAt: now };
  },
});
