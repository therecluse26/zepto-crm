import { describe, expect, it } from "vitest";
import { IMPORT_BATCH_SIZE } from "../src/shared/config";
import { uuidv7 } from "../src/shared/id";
import { guessMapping, importTargets } from "../src/shared/import";
import type { ImportOptions } from "../src/shared/types";
import { loadConfig } from "../src/worker/env";
import { AppError } from "../src/worker/errors";
import { sql } from "../src/worker/platform/sql";
import { createCompany, getCompany, listCompanies } from "../src/worker/services/companies";
import { createDeal, getDeal, listDeals, updateDeal } from "../src/worker/services/deals";
import { exportPeople } from "../src/worker/services/export";
import { createField } from "../src/worker/services/fields";
import {
  cancelImport,
  getImport,
  importBatch,
  listImports,
  parseDateCell,
  previewImport,
  startImport,
} from "../src/worker/services/imports";
import { mergeRecords } from "../src/worker/services/merge";
import {
  createPerson,
  deletePerson,
  getPerson,
  listPeople,
  updatePerson,
} from "../src/worker/services/people";
import { createPipeline } from "../src/worker/services/pipelines";
import { getDashboard, rollupStats } from "../src/worker/services/stats";
import { createTag, listTags } from "../src/worker/services/tags";
import { createTask, listTasks } from "../src/worker/services/tasks";
import { createActivity, listTimeline } from "../src/worker/services/timeline";
import { asUser, bulkPeople, cost, makeUser, testCtx, testEnv, type TestCtx } from "./helpers";

async function fails(work: Promise<unknown>, code: string): Promise<AppError> {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `expected the error "${code}"`).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
  return error as AppError;
}

const row = (cells: Record<string, string>) => ({ id: uuidv7(), cells });

function salesPipeline(ctx: TestCtx) {
  return createPipeline(ctx, {
    name: "Sales",
    stages: [{ name: "Lead" }, { name: "Qualified" }, { name: "Proposal" }],
  });
}

function options(mapped: string[], more: Partial<ImportOptions> = {}): ImportOptions {
  return {
    mapping: Object.fromEntries(mapped.map((key) => [`Column ${key}`, key])),
    duplicates: "skip",
    dateFormat: "ymd",
    ownerId: null,
    pipelineId: null,
    ...more,
  };
}

async function start(
  ctx: TestCtx,
  entity: "person" | "company" | "deal",
  totalRows: number,
  opts: ImportOptions,
) {
  return startImport(ctx, { entity, fileName: `${entity}.csv`, totalRows, options: opts });
}

describe("import: mapping", () => {
  it("maps known column titles and uses a target one time", () => {
    const targets = importTargets("person", []);
    expect(
      guessMapping(["First Name", "Surname", "E-mail", "Company", "Shoe size", "Email"], targets),
    ).toEqual({ "First Name": "firstName", Surname: "lastName", "E-mail": "email", Company: "company" });
  });

  it("reads dates in the three formats", () => {
    expect(parseDateCell("2026-04-03", "mdy")).toBe("2026-04-03");
    expect(parseDateCell("2026-4-3 10:00", "dmy")).toBe("2026-04-03");
    expect(parseDateCell("04/03/2026", "mdy")).toBe("2026-04-03");
    expect(parseDateCell("04/03/2026", "dmy")).toBe("2026-03-04");
    expect(parseDateCell("3.4.26", "dmy")).toBe("2026-04-03");
    expect(parseDateCell("2026/04/03", "ymd")).toBe("2026-04-03");
    expect(parseDateCell("31/02/2026", "dmy")).toBeNull();
    expect(parseDateCell("soon", "ymd")).toBeNull();
  });

  it("refuses a mapping that is not complete or names an unknown field", async () => {
    const ctx = await testCtx();
    await fails(start(ctx, "person", 1, options(["phone"])), "validation_failed");
    await fails(start(ctx, "person", 1, options(["email", "salary"])), "validation_failed");
    await fails(start(ctx, "deal", 1, options(["name"])), "validation_failed");
    await fails(
      start(ctx, "person", 1, { ...options(["email"]), mapping: { A: "email", B: "email" } }),
      "validation_failed",
    );
  });
});

describe("import: people", () => {
  it("creates people with a company, an owner, tags and custom values", async () => {
    const ctx = await testCtx();
    const owner = await makeUser("member", "olga@example.com");
    const size = await createField(ctx, { entity: "person", label: "Team size", type: "number" });
    const source = await createField(ctx, {
      entity: "person",
      label: "Source",
      type: "select",
      options: [{ label: "Web" }, { label: "Event" }],
    });
    const since = await createField(ctx, { entity: "person", label: "Customer since", type: "date" });
    await createTag(ctx, { name: "VIP" });
    await createCompany(ctx, { name: "Acme Inc" });

    const opts = options(
      ["fullName", "email", "phone", "title", "company", "owner", "tags", `custom.${size.id}`, `custom.${source.id}`, `custom.${since.id}`], // prettier-ignore
      { dateFormat: "dmy" },
    );
    const state = await start(ctx, "person", 3, opts);
    const result = await importBatch(ctx, {
      id: state.id,
      firstRow: 0,
      rows: [
        row({
          fullName: "Ada King Lovelace",
          email: " Ada@Example.com ",
          phone: "555 0100",
          title: "Analyst",
          company: "acme  inc",
          owner: "OLGA@example.com",
          tags: "vip, Newsletter",
          [`custom.${size.id}`]: "1,200",
          [`custom.${source.id}`]: "event",
          [`custom.${since.id}`]: "03/04/2025",
        }),
        row({
          fullName: "Grace Hopper",
          email: "grace@example.com",
          company: "Navy",
          owner: "nobody@example.com",
        }),
        row({ fullName: "Linus", email: "", tags: "Newsletter" }),
      ],
    });
    expect(result.status).toBe("done");
    expect(result.counts).toEqual({ created: 3, updated: 0, skipped: 0, failed: 0 });

    const people = await listPeople(ctx, { sort: "createdAt", dir: "asc" });
    const [ada, grace, linus] = people.items;
    expect(ada).toMatchObject({
      firstName: "Ada King",
      lastName: "Lovelace",
      email: "ada@example.com",
      phone: "555 0100",
      title: "Analyst",
      companyName: "Acme Inc",
      ownerId: owner.id,
    });
    expect(ada?.custom).toEqual({
      [size.id]: 1200,
      [source.id]: source.options?.[1]?.id,
      [since.id]: "2025-04-03",
    });
    const tags = (await listTags(ctx, {})).items;
    expect(tags.map((t) => t.name).sort()).toEqual(["Newsletter", "VIP"]);
    expect(ada?.tagIds).toHaveLength(2);
    // A new company for an unknown name. An unknown owner gives the default owner of the import.
    expect(grace).toMatchObject({ companyName: "Navy", ownerId: null });
    expect(linus).toMatchObject({ firstName: "Linus", lastName: "", email: null });
    expect((await listCompanies(ctx, {})).items.map((c) => c.name).sort()).toEqual(["Acme Inc", "Navy"]);

    // A filter by tag finds the people. A second person with the email is refused.
    const tagged = await listPeople(ctx, {
      filter: { field: "tag", op: "has", value: tags.find((t) => t.name === "Newsletter")?.id },
    });
    expect(tagged.items).toHaveLength(2);
    await fails(createPerson(ctx, { firstName: "Copy", email: "ada@example.com" }), "conflict");
    // The import writes no timeline entry for each row.
    expect((await listTimeline(ctx, { entity: "person", id: ada?.id ?? "" })).items).toHaveLength(0);
  });

  it("finds duplicates by email, and by name when no email exists", async () => {
    const ctx = await testCtx();
    const ada = await createPerson(ctx, { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    const bob = await createPerson(ctx, { firstName: "Bob", lastName: "Stone", phone: "1" });
    await createPerson(ctx, { firstName: "Cy", lastName: "Young", email: "cy@example.com" });
    const rows = [
      row({ firstName: "Ada B.", lastName: "Lovelace", email: "ADA@example.com", title: "Countess" }),
      row({ firstName: "bob", lastName: "STONE", phone: "2" }),
      // The same name as Cy, but Cy has an email and this row has none: not a duplicate.
      row({ firstName: "Cy", lastName: "Young" }),
      row({ firstName: "Dan", lastName: "New", email: "dan@example.com" }),
      // A duplicate of the row before it, in the same file.
      row({ firstName: "Daniel", lastName: "New", email: "dan@example.com", phone: "3" }),
      row({ firstName: "Eve", lastName: "", email: "not-an-email" }),
      row({ firstName: "", lastName: "", email: "" }),
    ];
    const mapped = ["firstName", "lastName", "email", "title", "phone"];

    const preview = await previewImport(ctx, { entity: "person", options: options(mapped), rows });
    expect(preview.verdicts.map((v) => v.action)).toEqual(["skip", "skip", "create", "create", "skip", "error", "error"]); // prettier-ignore
    expect(preview.verdicts[5]?.message).toBe("“not-an-email” is not an email address.");
    expect(preview.verdicts[6]).toMatchObject({ row: 8, message: "The row has no name and no email." });
    expect((await listPeople(ctx, {})).items).toHaveLength(3);

    // Skip: the people stay as they are.
    const skip = await start(ctx, "person", rows.length, options(mapped));
    const skipped = await importBatch(ctx, { id: skip.id, firstRow: 0, rows });
    expect(skipped.counts).toEqual({ created: 2, updated: 0, skipped: 3, failed: 2 });
    expect(skipped.errors.map((e) => e.row)).toEqual([7, 8]);
    expect(await getPerson(ctx, { id: ada.id })).toMatchObject({ firstName: "Ada", title: null });

    // Update: a cell with a value replaces the field. An empty cell changes nothing.
    const again = rows.map((r) => row(r.cells));
    const update = await start(ctx, "person", rows.length, options(mapped, { duplicates: "update" }));
    const updated = await importBatch(ctx, { id: update.id, firstRow: 0, rows: again });
    // Cy and Dan exist from the first import and have the same data: no change.
    expect(updated.counts).toEqual({ created: 0, updated: 3, skipped: 2, failed: 2 });
    expect(await getPerson(ctx, { id: ada.id })).toMatchObject({
      firstName: "Ada B.",
      title: "Countess",
      email: "ada@example.com",
    });
    expect(await getPerson(ctx, { id: bob.id })).toMatchObject({
      firstName: "bob",
      lastName: "STONE",
      phone: "2",
    });
    const dan = (await listPeople(ctx, { filter: { field: "email", op: "eq", value: "dan@example.com" } }))
      .items;
    expect(dan).toHaveLength(1);
    expect(dan[0]).toMatchObject({ firstName: "Daniel", phone: "3" });
    // The search index follows an update.
    expect(
      (await listPeople(ctx, { filter: { field: "title", op: "eq", value: "Countess" } })).items,
    ).toHaveLength(1);

    // Create: no search for a name. An email that exists is an error, because one email is one person.
    const create = await start(ctx, "person", 2, options(mapped, { duplicates: "create" }));
    const created = await importBatch(ctx, {
      id: create.id,
      firstRow: 0,
      rows: [
        row({ firstName: "Bob", lastName: "Stone" }),
        row({ firstName: "Ada", email: "ada@example.com" }),
      ],
    });
    expect(created.counts).toEqual({ created: 1, updated: 0, skipped: 0, failed: 1 });
    expect(created.errors[0]?.message).toBe("A person with this email exists already.");
  });

  it("applies a batch one time and keeps the row order", async () => {
    const ctx = await testCtx();
    const mapped = ["firstName", "email"];
    const state = await start(ctx, "person", 5, options(mapped));
    const first = [
      row({ firstName: "A", email: "a@example.com" }),
      row({ firstName: "B", email: "b@example.com" }),
    ];
    const second = [
      row({ firstName: "C", email: "c@example.com" }),
      row({ firstName: "D", email: "d@example.com" }),
    ];

    await fails(importBatch(ctx, { id: state.id, firstRow: 2, rows: second }), "conflict");
    const one = await importBatch(ctx, { id: state.id, firstRow: 0, rows: first });
    expect(one).toMatchObject({ status: "running", nextRow: 2 });
    // The browser did not get the answer and sends the batch again.
    const repeat = await importBatch(ctx, { id: state.id, firstRow: 0, rows: first });
    expect(repeat).toMatchObject({ nextRow: 2, counts: { created: 2, skipped: 0 } });
    expect((await listPeople(ctx, {})).items).toHaveLength(2);

    await importBatch(ctx, { id: state.id, firstRow: 2, rows: second });
    // More rows than the import has.
    await fails(
      importBatch(ctx, {
        id: state.id,
        firstRow: 4,
        rows: [row({ firstName: "E" }), row({ firstName: "F" })],
      }),
      "validation_failed",
    );
    const done = await importBatch(ctx, { id: state.id, firstRow: 4, rows: [row({ firstName: "E" })] });
    expect(done).toMatchObject({ status: "done", nextRow: 5, counts: { created: 5 } });
    await fails(importBatch(ctx, { id: state.id, firstRow: 5, rows: [row({ firstName: "G" })] }), "conflict");

    const audit = await ctx.db.all<{ kind: string }>(
      sql`SELECT kind FROM activity WHERE kind LIKE 'audit.import%' ORDER BY pk`,
    );
    expect(audit.map((a) => a.kind)).toEqual(["audit.import_started", "audit.import_completed"]);
    expect((await listImports(ctx, {})).items[0]).toMatchObject({ id: state.id, status: "done" });
  });

  it("stops at the daily write limit and continues on the next day", async () => {
    const config = loadConfig(testEnv({ IMPORT_DAILY_WRITE_CAP: "200" }));
    const ctx = await testCtx("admin", { config });
    const people = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) =>
        row({ firstName: `P${from + i}`, email: `p${from + i}@cap.example` }),
      );
    const state = await start(ctx, "person", 150, options(["firstName", "email"]));
    const one = await importBatch(ctx, { id: state.id, firstRow: 0, rows: people(0, 50) });
    expect(one.status).toBe("running");
    // One person with an email is 5 rows written: the row, 3 index entries and the search index.
    expect(one.writesToday).toBeGreaterThan(200);
    expect(one.writesToday).toBeLessThanOrEqual(50 * 5 + 4);

    // The limit is reached: the next batch writes no record.
    const two = await importBatch(ctx, { id: state.id, firstRow: 50, rows: people(50, 50) });
    expect(two).toMatchObject({ status: "paused", nextRow: 50, dailyCap: 200 });
    expect(two.resumeAt).toBe(Date.UTC(2026, 10, 19));
    expect((await getImport(ctx, { id: state.id })).status).toBe("paused");
    expect((await listPeople(ctx, { limit: 100 })).items).toHaveLength(50);
    // The limit is for the workspace: a second import waits too.
    const other = await start(ctx, "person", 1, options(["firstName"]));
    expect((await importBatch(ctx, { id: other.id, firstRow: 0, rows: [row({ firstName: "X" })] })).status).toBe("paused"); // prettier-ignore

    // Cloudflare starts a new day at 00:00 UTC.
    ctx.clock.advance(10 * 3_600_000);
    const three = await importBatch(ctx, { id: state.id, firstRow: 50, rows: people(50, 50) });
    expect(three).toMatchObject({ status: "running", nextRow: 100 });
    expect(three.writesToday).toBeLessThanOrEqual(50 * 5 + 4);

    // `0` removes the limit.
    const free = await testCtx("admin", { config: loadConfig(testEnv({ IMPORT_DAILY_WRITE_CAP: "0" })) });
    const open = await importBatch(free, { id: state.id, firstRow: 100, rows: people(100, 50) }).catch(
      (e: unknown) => e,
    );
    // Another admin can continue the import of a user.
    expect(open).toMatchObject({ status: "done", dailyCap: 0 });
  });

  it("imports a full batch inside the budget", async () => {
    const ctx = await testCtx();
    await bulkPeople(ctx, 2000);
    const state = await start(ctx, "person", IMPORT_BATCH_SIZE * 2, options(["firstName", "lastName", "email", "company", "tags"])); // prettier-ignore
    const rows = (from: number) =>
      Array.from({ length: IMPORT_BATCH_SIZE }, (_, i) =>
        row({
          firstName: `Imp${from + i}`,
          lastName: "Orted",
          email: `imp${from + i}@budget.example`,
          company: `Company ${(from + i) % 20}`,
          tags: i % 2 === 0 ? "Alpha" : "Alpha, Beta",
        }),
      );
    const first = await cost(ctx, () => importBatch(ctx, { id: state.id, firstRow: 0, rows: rows(0) }));
    const queries = ctx.db.meter.queries;
    const second = await cost(ctx, () =>
      importBatch(ctx, { id: state.id, firstRow: IMPORT_BATCH_SIZE, rows: rows(IMPORT_BATCH_SIZE) }),
    );
    // Recorded in docs/free-tier-budget.md. One person with an email, a company and 1.5 tags.
    console.log(`import batch of ${IMPORT_BATCH_SIZE} people: first`, first, "second", second);
    expect(second.written).toBeLessThanOrEqual(IMPORT_BATCH_SIZE * 8);
    expect(second.read).toBeLessThanOrEqual(IMPORT_BATCH_SIZE * 12);
    // One request has 50 queries at most on the free plan.
    expect(ctx.db.meter.queries - queries).toBeLessThan(30);
  });

  it("checks permissions", async () => {
    const admin = await testCtx();
    const mel = asUser(admin, await makeUser("member"));
    const sam = asUser(admin, await makeUser("member"));
    const reader = asUser(admin, await makeUser("member"), "read");
    const opts = options(["firstName"]);
    await fails(start(reader, "person", 1, opts), "forbidden");
    await fails(previewImport(reader, { entity: "person", options: opts, rows: [row({ firstName: "A" })] }), "forbidden"); // prettier-ignore

    const state = await start(mel, "person", 2, opts);
    // A member does not continue or cancel the import of another member. An admin does.
    await fails(
      importBatch(sam, { id: state.id, firstRow: 0, rows: [row({ firstName: "A" })] }),
      "forbidden",
    );
    await fails(cancelImport(sam, { id: state.id }), "forbidden");
    await importBatch(mel, { id: state.id, firstRow: 0, rows: [row({ firstName: "A" })] });
    expect(await cancelImport(admin, { id: state.id })).toMatchObject({ status: "cancelled", nextRow: 1 });
    await fails(importBatch(mel, { id: state.id, firstRow: 1, rows: [row({ firstName: "B" })] }), "conflict");
    expect((await listPeople(admin, {})).items).toHaveLength(1);
  });
});

describe("import: companies and deals", () => {
  it("imports companies and finds duplicates by name", async () => {
    const ctx = await testCtx();
    const acme = await createCompany(ctx, { name: "Acme Inc", phone: "1" });
    const rows = [
      row({ name: "ACME  inc", domain: "https://www.acme.com/about", address: "1 Road" }),
      row({ name: "Beta", domain: "beta.io", tags: "Partner" }),
      row({ name: "Gamma", domain: "not a domain" }),
      row({ name: "" }),
    ];
    const mapped = ["name", "domain", "address", "tags"];
    const skip = await start(ctx, "company", 4, options(mapped));
    expect((await importBatch(ctx, { id: skip.id, firstRow: 0, rows })).counts).toEqual({
      created: 1,
      updated: 0,
      skipped: 1,
      failed: 2,
    });
    const update = await start(ctx, "company", 4, options(mapped, { duplicates: "update" }));
    const again = rows.map((r) => row(r.cells));
    expect((await importBatch(ctx, { id: update.id, firstRow: 0, rows: again })).counts).toEqual({
      created: 0,
      updated: 1,
      skipped: 1,
      failed: 2,
    });
    expect(await getCompany(ctx, { id: acme.id })).toMatchObject({
      name: "Acme Inc",
      domain: "acme.com",
      address: "1 Road",
      phone: "1",
    });
    expect((await listCompanies(ctx, {})).items).toHaveLength(2);
  });

  it("imports deals into the stages of a pipeline", async () => {
    const ctx = await testCtx();
    const pipeline = await salesPipeline(ctx);
    const ada = await createPerson(ctx, { firstName: "Ada", email: "ada@example.com" });
    const before = await createDeal(ctx, { name: "Before", pipelineId: pipeline.id });
    const second = pipeline.stages[1];
    const mapped = ["name", "value", "stage", "status", "expectedCloseDate", "company", "person"];
    const state = await start(
      ctx,
      "deal",
      5,
      options(mapped, { pipelineId: pipeline.id, dateFormat: "mdy" }),
    );
    const result = await importBatch(ctx, {
      id: state.id,
      firstRow: 0,
      rows: [
        row({ name: "One", value: "$1,200.50", person: "ADA@example.com", company: "Acme" }),
        row({
          name: "Two",
          value: "300",
          stage: second?.name.toUpperCase() ?? "",
          expectedCloseDate: "12/24/2026",
        }),
        row({ name: "Three", status: "Won", value: "50" }),
        row({ name: "Four", stage: "No such stage" }),
        row({ name: "Five", value: "many" }),
      ],
    });
    expect(result.counts).toEqual({ created: 3, updated: 0, skipped: 0, failed: 2 });
    expect(result.errors.map((e) => e.message)).toEqual([
      `“No such stage” is not a stage of the pipeline ${pipeline.name}.`,
      "Value: “many” is not an amount.",
    ]);
    const deals = (await listDeals(ctx, { sort: "createdAt", dir: "asc" })).items;
    expect(deals.map((d) => [d.name, d.value, d.status, d.stageId])).toEqual([
      ["Before", 0, "open", pipeline.stages[0]?.id],
      ["One", 120050, "open", pipeline.stages[0]?.id],
      ["Two", 30000, "open", second?.id],
      ["Three", 5000, "won", pipeline.stages[0]?.id],
    ]);
    const one = await getDeal(ctx, { id: deals[1]?.id ?? "" });
    expect(one.people?.map((p) => p.id)).toEqual([ada.id]);
    expect(one.companyName).toBe("Acme");
    expect(one.position).toBeGreaterThan(before.position);
    expect(deals[2]?.expectedCloseDate).toBe("2026-12-24");
    expect(deals[3]?.closedAt).toBe(ctx.clock.now());
  });
});

describe("merge", () => {
  it("merges two people and keeps the timeline, the tasks, the tags and the links", async () => {
    const ctx = await testCtx();
    await salesPipeline(ctx);
    const acme = await createCompany(ctx, { name: "Acme" });
    const vip = await createTag(ctx, { name: "VIP" });
    const lead = await createTag(ctx, { name: "Lead" });
    const nick = await createField(ctx, { entity: "person", label: "Nickname", type: "text" });
    const city = await createField(ctx, { entity: "person", label: "City", type: "text" });
    const keep = await createPerson(ctx, {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      tagIds: [vip.id],
      custom: { [nick.id]: "Countess" },
    });
    const remove = await createPerson(ctx, {
      firstName: "A.",
      lastName: "Lovelace",
      email: "ada@work.example",
      phone: "555 0100",
      title: "Analyst",
      companyId: acme.id,
      tagIds: [vip.id, lead.id],
      custom: { [nick.id]: "AAL", [city.id]: "London" },
    });
    await createActivity(ctx, {
      kind: "note",
      body: "Note on the kept person",
      entity: "person",
      recordId: keep.id,
    });
    await createActivity(ctx, {
      kind: "call",
      body: "Call with the removed person",
      entity: "person",
      recordId: remove.id,
    });
    await createTask(ctx, { title: "Send the offer", entity: "person", recordId: remove.id });
    const deal = await createDeal(ctx, { name: "Engine", personIds: [remove.id] });
    const both = await createDeal(ctx, { name: "Both", personIds: [keep.id, remove.id] });

    const result = await mergeRecords(ctx, {
      entity: "person",
      keepId: keep.id,
      removeId: remove.id,
      take: ["title", `custom.${nick.id}`],
    });
    expect(result).toMatchObject({ id: keep.id, name: "Ada Lovelace", removed: { name: "A. Lovelace" } });

    const merged = await getPerson(ctx, { id: keep.id });
    // The kept record wins. An empty field gets the value of the removed record. `take` turns this around.
    expect(merged).toMatchObject({
      firstName: "Ada",
      email: "ada@example.com",
      phone: "555 0100",
      title: "Analyst",
      companyId: acme.id,
    });
    expect(merged.custom).toEqual({ [nick.id]: "AAL", [city.id]: "London" });
    expect([...merged.tagIds].sort()).toEqual([vip.id, lead.id].sort());
    await fails(getPerson(ctx, { id: remove.id }), "not_found");

    const timeline = (await listTimeline(ctx, { entity: "person", id: keep.id })).items;
    expect(timeline.map((t) => t.kind).sort()).toEqual(["call", "created", "created", "merged", "note"]);
    const entry = timeline.find((t) => t.kind === "merged");
    expect(entry?.title).toBe("Merged with A. Lovelace");
    expect(entry?.data).toMatchObject({
      removedId: remove.id,
      removed: { email: "ada@work.example", phone: "555 0100" },
    });
    expect(JSON.stringify(entry?.data)).not.toContain('"pk"');

    const tasks = await listTasks(ctx, { entity: "person", recordId: keep.id });
    expect(tasks.items.map((t) => t.title)).toEqual(["Send the offer"]);
    expect((await getDeal(ctx, { id: deal.id })).people?.map((p) => p.id)).toEqual([keep.id]);
    expect((await getDeal(ctx, { id: both.id })).people?.map((p) => p.id)).toEqual([keep.id]);
    expect((await listPeople(ctx, { filter: { field: "tag", op: "has", value: lead.id } })).items.map((p) => p.id)).toEqual([keep.id]); // prettier-ignore

    // Both addresses now belong to the kept person: a new person cannot take the old address.
    await fails(createPerson(ctx, { firstName: "X", email: "ada@work.example" }), "conflict");
    const audit = await ctx.db.first<{ title: string }>(
      sql`SELECT title FROM activity WHERE kind = 'audit.record_merged'`,
    );
    expect(audit?.title).toBe("Person merged: A. Lovelace into Ada Lovelace");
    // A delete of the merged person frees the two addresses.
    await deletePerson(ctx, { id: keep.id });
    await createPerson(ctx, { firstName: "X", email: "ada@work.example" });
  });

  it("merges companies and deals", async () => {
    const ctx = await testCtx();
    await salesPipeline(ctx);
    const keep = await createCompany(ctx, { name: "Acme" });
    const remove = await createCompany(ctx, { name: "Acme Incorporated", domain: "acme.com" });
    const person = await createPerson(ctx, { firstName: "Ada", companyId: remove.id });
    const deal = await createDeal(ctx, { name: "Engine", companyId: remove.id, value: 500 });
    const other = await createDeal(ctx, { name: "Engine (copy)", personIds: [person.id] });
    await createActivity(ctx, { kind: "note", body: "About the copy", entity: "deal", recordId: other.id });

    await mergeRecords(ctx, { entity: "company", keepId: keep.id, removeId: remove.id, take: ["name"] });
    expect(await getCompany(ctx, { id: keep.id })).toMatchObject({
      name: "Acme Incorporated",
      domain: "acme.com",
    });
    expect((await getPerson(ctx, { id: person.id })).companyId).toBe(keep.id);
    expect((await getDeal(ctx, { id: deal.id })).companyId).toBe(keep.id);
    // The sort name follows the new name.
    expect((await listCompanies(ctx, { filter: { field: "name", op: "eq", value: "Acme Incorporated" } })).items).toHaveLength(1); // prettier-ignore

    await mergeRecords(ctx, { entity: "deal", keepId: deal.id, removeId: other.id });
    const merged = await getDeal(ctx, { id: deal.id });
    expect(merged).toMatchObject({ name: "Engine", value: 500, companyId: keep.id });
    expect(merged.people?.map((p) => p.id)).toEqual([person.id]);
    const kinds = (await listTimeline(ctx, { entity: "deal", id: deal.id })).items.map((t) => t.kind);
    expect(kinds.sort()).toEqual(["created", "created", "merged", "note"]);
    await fails(getDeal(ctx, { id: other.id }), "not_found");
  });

  it("checks the input and the permission", async () => {
    const ctx = await testCtx();
    const a = await createPerson(ctx, { firstName: "A" });
    const b = await createPerson(ctx, { firstName: "B" });
    await fails(mergeRecords(ctx, { entity: "person", keepId: a.id, removeId: a.id }), "validation_failed");
    await fails(mergeRecords(ctx, { entity: "person", keepId: a.id, removeId: uuidv7() }), "not_found");
    await fails(mergeRecords(ctx, { entity: "person", keepId: a.id, removeId: b.id, take: ["pk"] }), "validation_failed"); // prettier-ignore
    const reader = asUser(ctx, await makeUser("member"), "read");
    await fails(mergeRecords(reader, { entity: "person", keepId: a.id, removeId: b.id }), "forbidden");
    const member = asUser(ctx, await makeUser("member"));
    await mergeRecords(member, { entity: "person", keepId: a.id, removeId: b.id });
  });
});

describe("dashboard", () => {
  it("counts each timeline entry one time", async () => {
    const ctx = await testCtx();
    const mel = await makeUser("member");
    const person = await createPerson(ctx, { firstName: "Ada" });
    await createActivity(ctx, { kind: "note", body: "One", entity: "person", recordId: person.id });
    await createActivity(ctx, { kind: "note", body: "Two", entity: "person", recordId: person.id });
    await createActivity(asUser(ctx, mel), {
      kind: "call",
      body: "Call",
      entity: "person",
      recordId: person.id,
    });
    expect((await rollupStats(ctx)).counted).toBeGreaterThan(0);
    // No new entry: the job reads two rows and writes nothing.
    expect(await cost(ctx, () => rollupStats(ctx))).toEqual({ read: 2, written: 0 });
    await createActivity(ctx, { kind: "note", body: "Three", entity: "person", recordId: person.id });
    await rollupStats(ctx);

    const rows = await ctx.db.all(sql`SELECT day, userId, metric, value FROM stats_daily ORDER BY metric`);
    const me = ctx.principal.kind === "user" ? ctx.principal.user.id : "";
    expect(rows).toEqual([
      { day: "2026-11-18", userId: mel.id, metric: "call", value: 1 },
      { day: "2026-11-18", userId: me, metric: "note", value: 3 },
    ]);
  });

  it("returns the open value of each stage, the closed deals of each day and the work of each user", async () => {
    const ctx = await testCtx();
    const me = ctx.principal.kind === "user" ? ctx.principal.user.id : "";
    const pipeline = await salesPipeline(ctx);
    const [first, second] = pipeline.stages;
    await createDeal(ctx, { name: "Open 1", value: 1000 });
    await createDeal(ctx, { name: "Open 2", value: 500, stageId: second?.id });
    await createDeal(ctx, { name: "Open 3", value: 250, stageId: second?.id });
    const won = await createDeal(ctx, { name: "Won", value: 4000 });
    const lost = await createDeal(ctx, { name: "Lost", value: 700 });
    const old = await createDeal(ctx, { name: "Old", value: 9000 });
    await updateDeal(ctx, { id: old.id, status: "won" });
    ctx.clock.advance(40 * 86_400_000);
    await updateDeal(ctx, { id: won.id, status: "won" });
    // 23:30 UTC on the next day is the day after in Berlin (UTC+1).
    ctx.clock.advance(86_400_000 + 8.5 * 3_600_000);
    await updateDeal(ctx, { id: lost.id, status: "lost", outcomeReason: "Price" });
    await createActivity(ctx, { kind: "meeting", body: "Kickoff", entity: "deal", recordId: won.id });

    const dash = await getDashboard(ctx, { days: 30, tz: 60 });
    expect(dash.stages.slice(0, 2)).toEqual([
      { stageId: first?.id, name: first?.name, count: 1, value: 1000 },
      { stageId: second?.id, name: second?.name, count: 2, value: 750 },
    ]);
    expect(dash.closed).toEqual([
      { day: "2026-12-28", won: 1, wonValue: 4000, lost: 0, lostValue: 0 },
      { day: "2026-12-30", won: 0, wonValue: 0, lost: 1, lostValue: 700 },
    ]);
    expect(dash).toMatchObject({ from: "2026-12-01", to: "2026-12-30", days: 30 });
    expect(dash.users).toEqual([
      { userId: me, note: 0, call: 0, meeting: 1, email: 0, won: 1, wonValue: 4000 },
    ]);

    // A longer period has the old deal. A deal that opens again leaves the numbers.
    await updateDeal(ctx, { id: won.id, status: "open" });
    const long = await getDashboard(ctx, { days: 90, pipelineId: pipeline.id });
    expect(long.closed.map((d) => [d.day, d.won, d.lost])).toEqual([
      ["2026-11-18", 1, 0],
      ["2026-12-29", 0, 1],
    ]);
    await fails(getDashboard(ctx, { pipelineId: uuidv7() }), "validation_failed");
    const reader = asUser(ctx, await makeUser("member"), "read");
    expect((await getDashboard(reader, {})).stages).toHaveLength(pipeline.stages.length);
  });
});

describe("tags of a record", () => {
  it("changes the tags of one record without a read of all tag links", async () => {
    const ctx = await testCtx();
    const tag = await createTag(ctx, { name: "Bulk" });
    const other = await createTag(ctx, { name: "Other" });
    await bulkPeople(ctx, 3000);
    await ctx.db.run(
      sql`INSERT INTO record_tags (tagId, entity, recordId) SELECT ${tag.id}, 'person', id FROM people`,
    );
    const person = await createPerson(ctx, { firstName: "Ada", tagIds: [tag.id] });
    const change = await cost(ctx, () => updatePerson(ctx, { id: person.id, tagIds: [other.id] }));
    expect(change.read).toBeLessThan(60);
    const remove = await cost(ctx, () => deletePerson(ctx, { id: person.id }));
    expect(remove.read).toBeLessThan(60);
  });
});

describe("export", () => {
  it("returns all records of a filter in pages of 500 and writes one audit entry", async () => {
    const ctx = await testCtx();
    await bulkPeople(ctx, 1200);
    const ids = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    let worst = 0;
    do {
      let page: Awaited<ReturnType<typeof exportPeople>> | undefined;
      const used = await cost(ctx, async () => {
        page = await exportPeople(ctx, { cursor });
      });
      worst = Math.max(worst, used.read);
      for (const person of page?.items ?? []) ids.add(person.id);
      cursor = page?.nextCursor ?? undefined;
      pages++;
    } while (cursor !== undefined && pages < 10);
    expect(ids.size).toBe(1200);
    expect(pages).toBe(3);
    // A page reads its records and little more.
    expect(worst).toBeLessThan(600);

    // A filter that the index does not cover reads 1,000 records for each request. The page is then
    // not full and has a cursor: the caller continues until the cursor is absent.
    const filter = { and: [{ field: "title", op: "eq", value: "Manager" }] };
    const first = await exportPeople(ctx, { filter });
    expect(first.partial).toBe(true);
    let found = first.items.length;
    for (let next = first.nextCursor; next;) {
      const page = await exportPeople(ctx, { filter, cursor: next });
      found += page.items.length;
      next = page.nextCursor;
    }
    expect(found).toBe(120);
    const audit = await ctx.db.all<{ kind: string }>(
      sql`SELECT kind FROM activity WHERE kind = 'audit.records_exported'`,
    );
    expect(audit).toHaveLength(2);
  });

  it("is open to a read-only token, and import and merge are not", async () => {
    const ctx = await testCtx();
    const reader = asUser(ctx, await makeUser("member"), "read");
    await expect(exportPeople(reader, {})).resolves.toMatchObject({ items: [] });
    await fails(start(reader, "person", 1, options(["firstName"])), "forbidden");
    await fails(mergeRecords(reader, { entity: "person", keepId: uuidv7(), removeId: uuidv7(), take: [] }), "forbidden"); // prettier-ignore
  });
});
