import { describe, expect, it } from "vitest";
import { uuidv7 } from "../src/shared/id";
import type { Filter, TimelineItem } from "../src/shared/types";
import { AppError } from "../src/worker/errors";
import { sql } from "../src/worker/platform/sql";
import { bootstrap } from "../src/worker/services/bootstrap";
import { createCompany, deleteCompany, listCompanies, updateCompany } from "../src/worker/services/companies";
import {
  createDeal,
  deleteDeal,
  getBoard,
  getDeal,
  listDeals,
  updateDeal,
} from "../src/worker/services/deals";
import {
  createPerson,
  deletePeople,
  deletePerson,
  getPerson,
  listPeople,
  updatePerson,
} from "../src/worker/services/people";
import { createPipeline, deletePipeline, updatePipeline } from "../src/worker/services/pipelines";
import { ftsQuery, search } from "../src/worker/services/search";
import { createTask, deleteTask, listTasks, updateTask } from "../src/worker/services/tasks";
import {
  createActivity,
  deleteActivity,
  getActivity,
  listTimeline,
  updateActivity,
} from "../src/worker/services/timeline";
import { asUser, bulkPeople, cost, makeUser, testCtx, type TestCtx } from "./helpers";

async function fails(work: Promise<unknown>, code: string): Promise<AppError> {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `expected the error "${code}"`).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
  return error as AppError;
}

async function timeline(
  ctx: TestCtx,
  entity: "person" | "company" | "deal",
  id: string,
): Promise<TimelineItem[]> {
  return (await listTimeline(ctx, { entity, id })).items;
}

async function salesPipeline(ctx: TestCtx) {
  return createPipeline(ctx, {
    name: "Sales",
    stages: [{ name: "Lead" }, { name: "Qualified" }, { name: "Proposal" }],
  });
}

describe("people", () => {
  it("creates a person, with the caller as owner and a timeline entry", async () => {
    const ctx = await testCtx();
    const company = await createCompany(ctx, { name: "Acme Corp", domain: "https://www.Acme.com/about" });
    expect(company.domain).toBe("acme.com");
    const person = await createPerson(ctx, {
      firstName: " Ada ",
      lastName: "Lovelace",
      email: "ADA@Example.com",
      companyId: company.id,
    });
    expect(person).toMatchObject({
      firstName: "Ada",
      name: "Ada Lovelace",
      email: "ada@example.com",
      companyName: "Acme Corp",
      ownerId: ctx.principal.kind === "user" ? ctx.principal.user.id : null,
    });
    expect(await getPerson(ctx, { id: person.id })).toEqual(person);
    const items = await timeline(ctx, "person", person.id);
    expect(items.map((i) => i.kind)).toEqual(["created"]);
    // The entry of a person shows on the timeline of the company too.
    expect((await timeline(ctx, "company", company.id)).some((i) => i.personId === person.id)).toBe(true);
  });

  it("returns the first result when a create request is sent again with the same ID", async () => {
    const ctx = await testCtx();
    const id = uuidv7();
    const first = await createPerson(ctx, { id, firstName: "Ada", email: "ada@example.com" });
    const { written } = await cost(ctx, async () => {
      expect(await createPerson(ctx, { id, firstName: "Ada", email: "ada@example.com" })).toEqual(first);
    });
    expect(written).toBe(0);
  });

  it("rejects a second person with the same email and names the first one", async () => {
    const ctx = await testCtx();
    const first = await createPerson(ctx, { firstName: "Ada", email: "ada@example.com" });
    const error = await fails(
      createPerson(ctx, { firstName: "Other", email: " Ada@example.com" }),
      "conflict",
    );
    expect(error.details).toMatchObject({ existingId: first.id });
    const second = await createPerson(ctx, { firstName: "Other" });
    await fails(updatePerson(ctx, { id: second.id, email: "ada@example.com" }), "conflict");
    // The address is free again after a change.
    await updatePerson(ctx, { id: first.id, email: "ada@new.example" });
    expect((await updatePerson(ctx, { id: second.id, email: "ada@example.com" })).email).toBe(
      "ada@example.com",
    );
  });

  it("validates input", async () => {
    const ctx = await testCtx();
    await fails(createPerson(ctx, {}), "validation_failed");
    await fails(createPerson(ctx, { firstName: "A", email: "not an email" }), "validation_failed");
    await fails(createPerson(ctx, { firstName: "A", id: "1" }), "validation_failed");
    await fails(createPerson(ctx, { firstName: "A", companyId: uuidv7() }), "validation_failed");
    await fails(createPerson(ctx, { firstName: "A", ownerId: uuidv7() }), "validation_failed");
    await fails(createPerson(ctx, { firstName: "A", tagIds: [uuidv7()] }), "validation_failed");
    await fails(createPerson(ctx, { firstName: "A", custom: { nope: 1 } }), "validation_failed");
    await fails(getPerson(ctx, { id: uuidv7() }), "not_found");
    await fails(updatePerson(ctx, { id: uuidv7(), firstName: "A" }), "not_found");
  });

  it("writes one timeline entry with all field changes of an update", async () => {
    const ctx = await testCtx();
    const acme = await createCompany(ctx, { name: "Acme" });
    const person = await createPerson(ctx, { firstName: "Ada", lastName: "Byron" });
    const updated = await updatePerson(ctx, {
      id: person.id,
      lastName: "Lovelace",
      title: "Analyst",
      companyId: acme.id,
    });
    expect(updated).toMatchObject({ name: "Ada Lovelace", title: "Analyst", companyName: "Acme" });
    const [entry] = await timeline(ctx, "person", person.id);
    expect(entry?.kind).toBe("updated");
    expect(entry?.data?.changes).toEqual([
      { field: "lastName", label: "Last name", from: "Byron", to: "Lovelace" },
      { field: "title", label: "Job title", from: null, to: "Analyst" },
      { field: "companyId", label: "Company", from: null, to: "Acme" },
    ]);
    // The same values again change nothing and write nothing.
    const { written } = await cost(ctx, () =>
      updatePerson(ctx, { id: person.id, lastName: "Lovelace", title: "Analyst" }),
    );
    expect(written).toBe(0);
    // A person keeps a name or an email.
    await fails(updatePerson(ctx, { id: person.id, firstName: "", lastName: "" }), "validation_failed");
  });

  it("deletes a person with the timeline, tasks and links", async () => {
    const ctx = await testCtx();
    await salesPipeline(ctx);
    const person = await createPerson(ctx, { firstName: "Ada", email: "ada@example.com" });
    const deal = await createDeal(ctx, { name: "Deal", personIds: [person.id] });
    await createActivity(ctx, {
      kind: "note",
      entity: "person",
      recordId: person.id,
      body: "A private note",
    });
    await createTask(ctx, { title: "Call", entity: "person", recordId: person.id });
    await deletePerson(ctx, { id: person.id });
    await fails(getPerson(ctx, { id: person.id }), "not_found");
    await fails(deletePerson(ctx, { id: person.id }), "not_found");
    expect((await getDeal(ctx, { id: deal.id })).people).toEqual([]);
    expect((await listTasks(ctx, {})).items).toEqual([]);
    expect((await search(ctx, { q: "private" })).hits).toEqual([]);
    expect((await search(ctx, { q: "ada" })).hits).toEqual([]);
    // The email is free again.
    await createPerson(ctx, { firstName: "Ada 2", email: "ada@example.com" });
    const audit = await ctx.db.first<{ title: string }>(
      sql`SELECT title FROM activity WHERE kind = 'audit.record_deleted'`,
    );
    expect(audit?.title).toContain("Ada");
  });
});

describe("companies", () => {
  it("updates a company and keeps its people when it is deleted", async () => {
    const ctx = await testCtx();
    const company = await createCompany(ctx, { name: "Acme" });
    const person = await createPerson(ctx, { firstName: "Ada", companyId: company.id });
    await createActivity(ctx, {
      kind: "note",
      entity: "company",
      recordId: company.id,
      body: "Company note",
    });
    await createActivity(ctx, { kind: "note", entity: "person", recordId: person.id, body: "Person note" });
    expect((await updateCompany(ctx, { id: company.id, name: "Acme Ltd", domain: "acme.io" })).domain).toBe(
      "acme.io",
    );
    expect(
      (await listCompanies(ctx, { filter: { field: "name", op: "contains", value: "ltd" } })).items,
    ).toHaveLength(1);
    await deleteCompany(ctx, { id: company.id });
    const after = await getPerson(ctx, { id: person.id });
    expect(after.companyId).toBeNull();
    const kinds = (await timeline(ctx, "person", person.id)).map((i) => i.kind);
    expect(kinds).toContain("note");
    expect((await search(ctx, { q: "company note" })).hits).toEqual([]);
  });
});

describe("deals and pipelines", () => {
  it("creates a deal at the end of the first stage", async () => {
    const ctx = await testCtx();
    const pipeline = await salesPipeline(ctx);
    const a = await createDeal(ctx, { name: "A", value: 120_000 });
    const b = await createDeal(ctx, { name: "B" });
    expect(a).toMatchObject({
      pipelineId: pipeline.id,
      stageId: pipeline.stages[0]?.id,
      status: "open",
      position: 1,
    });
    expect(b.position).toBe(2);
    await fails(createDeal(ctx, { name: "C", stageId: uuidv7() }), "validation_failed");
    await fails(createDeal(ctx, { name: "C", value: -1 }), "validation_failed");
    await fails(createDeal(ctx, { name: "C", value: 1.5 }), "validation_failed");
  });

  it("moves a deal across stages and logs each move", async () => {
    const ctx = await testCtx();
    const pipeline = await salesPipeline(ctx);
    const [lead, qualified] = pipeline.stages;
    const deal = await createDeal(ctx, { name: "A" });
    const other = await createDeal(ctx, { name: "Other", stageId: qualified?.id });
    ctx.clock.advance(60_000);
    const moved = await updateDeal(ctx, { id: deal.id, stageId: qualified?.id });
    expect(moved).toMatchObject({
      stageId: qualified?.id,
      position: other.position + 1,
      stageEnteredAt: ctx.clock.now(),
    });
    const [entry] = await timeline(ctx, "deal", deal.id);
    expect(entry).toMatchObject({ kind: "stage_changed", data: { fromStage: "Lead", toStage: "Qualified" } });
    // A drag inside a stage writes only the new position: no timeline entry.
    const { written } = await cost(ctx, () => updateDeal(ctx, { id: deal.id, position: 0.5 }));
    expect(written).toBeLessThanOrEqual(2);
    expect((await timeline(ctx, "deal", deal.id))[0]?.kind).toBe("stage_changed");
    const board = await getBoard(ctx, { id: pipeline.id });
    expect(board.deals.filter((d) => d.stageId === qualified?.id).map((d) => d.name)).toEqual(["A", "Other"]);
    expect(board.deals.filter((d) => d.stageId === lead?.id)).toEqual([]);
  });

  it("closes a deal as won or lost with a reason, and opens it again", async () => {
    const ctx = await testCtx();
    const pipeline = await salesPipeline(ctx);
    const deal = await createDeal(ctx, { name: "A", value: 5000 });
    await fails(updateDeal(ctx, { id: deal.id, outcomeReason: "x" }), "validation_failed");
    ctx.clock.advance(1000);
    const lost = await updateDeal(ctx, { id: deal.id, status: "lost", outcomeReason: "No budget" });
    expect(lost).toMatchObject({ status: "lost", outcomeReason: "No budget", closedAt: ctx.clock.now() });
    expect((await timeline(ctx, "deal", deal.id))[0]).toMatchObject({
      kind: "lost",
      data: { reason: "No budget", value: 5000 },
    });
    expect((await getBoard(ctx, { id: pipeline.id })).deals).toEqual([]);
    const open = await updateDeal(ctx, { id: deal.id, status: "open" });
    expect(open).toMatchObject({ status: "open", outcomeReason: null, closedAt: null });
    const won = await updateDeal(ctx, { id: deal.id, status: "won" });
    expect(won.status).toBe("won");
    expect((await timeline(ctx, "deal", deal.id)).map((i) => i.kind)).toEqual([
      "won",
      "reopened",
      "lost",
      "created",
    ]);
  });

  it("links people and a company to a deal", async () => {
    const ctx = await testCtx();
    await salesPipeline(ctx);
    const company = await createCompany(ctx, { name: "Acme" });
    const ada = await createPerson(ctx, { firstName: "Ada" });
    const bob = await createPerson(ctx, { firstName: "Bob" });
    const deal = await createDeal(ctx, { name: "A", companyId: company.id, personIds: [ada.id] });
    expect(deal.people?.map((p) => p.id)).toEqual([ada.id]);
    expect((await getDeal(ctx, { id: deal.id })).people).toEqual([{ id: ada.id, name: "Ada" }]);
    const updated = await updateDeal(ctx, { id: deal.id, personIds: [bob.id] });
    expect(updated.people).toEqual([{ id: bob.id, name: "Bob" }]);
    expect(
      (await listDeals(ctx, { filter: { field: "personId", op: "eq", value: bob.id } })).items,
    ).toHaveLength(1);
    expect(
      (await listDeals(ctx, { filter: { field: "personId", op: "eq", value: ada.id } })).items,
    ).toHaveLength(0);
    expect(
      (await listDeals(ctx, { filter: { field: "companyId", op: "eq", value: company.id } })).items,
    ).toHaveLength(1);
    await fails(updateDeal(ctx, { id: deal.id, personIds: [uuidv7()] }), "validation_failed");
    await deleteDeal(ctx, { id: deal.id });
    await fails(getDeal(ctx, { id: deal.id }), "not_found");
  });

  it("changes the stages of a pipeline and moves the deals of a removed stage", async () => {
    const ctx = await testCtx();
    const pipeline = await salesPipeline(ctx);
    const [lead, qualified, proposal] = pipeline.stages;
    const deal = await createDeal(ctx, { name: "A", stageId: proposal?.id });
    const keep = [{ id: qualified?.id, name: "Qualified!" }, { id: lead?.id, name: "Lead" }, { name: "Won soon" }]; // prettier-ignore
    await fails(updatePipeline(ctx, { id: pipeline.id, stages: keep }), "conflict");
    const after = await updatePipeline(ctx, {
      id: pipeline.id,
      name: "New sales",
      stages: keep,
      moveDealsTo: { [proposal?.id ?? ""]: lead?.id ?? "" },
    });
    expect(after.name).toBe("New sales");
    expect(after.stages.map((s) => s.name)).toEqual(["Qualified!", "Lead", "Won soon"]);
    expect((await getDeal(ctx, { id: deal.id })).stageId).toBe(lead?.id);
    await fails(deletePipeline(ctx, { id: pipeline.id }), "conflict");
    const second = await createPipeline(ctx, { name: "Partners", stages: [{ name: "One" }] });
    await fails(deletePipeline(ctx, { id: pipeline.id }), "conflict"); // it has a deal
    await deletePipeline(ctx, { id: second.id });
    await fails(updatePipeline(ctx, { id: pipeline.id, archived: true }), "conflict");
  });

  it("lets only an admin change pipelines", async () => {
    const ctx = await testCtx();
    const member = asUser(ctx, await makeUser("member"));
    await fails(createPipeline(member, { name: "X", stages: [{ name: "A" }] }), "forbidden");
    const pipeline = await salesPipeline(ctx);
    await fails(updatePipeline(member, { id: pipeline.id, name: "Y" }), "forbidden");
    await fails(deletePipeline(member, { id: pipeline.id }), "forbidden");
    expect((await createDeal(member, { name: "A member can sell" })).ownerId).toBe(
      member.principal.kind === "user" ? member.principal.user.id : "",
    );
  });
});

describe("timeline entries", () => {
  it("adds, changes and deletes a note, a call and a meeting", async () => {
    const ctx = await testCtx();
    const person = await createPerson(ctx, { firstName: "Ada" });
    await fails(
      createActivity(ctx, { kind: "note", entity: "person", recordId: person.id, body: " " }),
      "validation_failed",
    );
    await fails(
      createActivity(ctx, { kind: "note", entity: "person", recordId: uuidv7(), body: "x" }),
      "validation_failed",
    );
    const note = await createActivity(ctx, {
      kind: "note",
      entity: "person",
      recordId: person.id,
      body: "First note",
    });
    const call = await createActivity(ctx, {
      kind: "call",
      entity: "person",
      recordId: person.id,
      title: "Intro call",
      durationMin: 20,
      occurredAt: ctx.clock.now() - 3_600_000,
    });
    expect(call.data).toEqual({ durationMin: 20 });
    expect((await timeline(ctx, "person", person.id)).map((i) => i.kind)).toEqual([
      "note",
      "created",
      "call",
    ]);
    const changed = await updateActivity(ctx, { id: note.id, body: "Changed note" });
    expect(changed.body).toBe("Changed note");
    expect((await getActivity(ctx, { id: note.id })).body).toBe("Changed note");
    expect((await search(ctx, { q: "changed" })).hits).toMatchObject([
      { type: "note", entity: "person", id: person.id },
    ]);
    await deleteActivity(ctx, { id: note.id });
    await fails(getActivity(ctx, { id: note.id }), "not_found");
    // The audit log keeps the text from before each change.
    const audit = await ctx.db.all(
      sql`SELECT kind, data FROM activity WHERE kind LIKE 'audit.activity_%' ORDER BY pk`,
    );
    expect(audit.map((row) => row.kind)).toEqual(["audit.activity_updated", "audit.activity_deleted"]);
    expect(JSON.parse(audit[1]?.data as string)).toMatchObject({ id: note.id, body: "Changed note" });
    // A system entry is not a note: it cannot be changed or deleted.
    const created = (await timeline(ctx, "person", person.id)).find((i) => i.kind === "created");
    await fails(deleteActivity(ctx, { id: created?.id ?? "" }), "not_found");
    await fails(updateActivity(ctx, { id: created?.id ?? "", body: "x" }), "not_found");
  });

  it("pages through a long timeline without gaps", async () => {
    const ctx = await testCtx();
    const person = await createPerson(ctx, { firstName: "Ada" });
    for (let i = 0; i < 7; i++) {
      await createActivity(ctx, { kind: "note", entity: "person", recordId: person.id, body: `Note ${i}` });
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listTimeline(ctx, { entity: "person", id: person.id, limit: 3, cursor });
      seen.push(...page.items.map((i) => i.body ?? i.kind));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(["Note 6", "Note 5", "Note 4", "Note 3", "Note 2", "Note 1", "Note 0", "created"]);
  });
});

describe("tasks", () => {
  it("lists open tasks by due date, with the record name", async () => {
    const ctx = await testCtx();
    const me = ctx.principal.kind === "user" ? ctx.principal.user.id : "";
    const other = await makeUser("member");
    const person = await createPerson(ctx, { firstName: "Ada", lastName: "Lovelace" });
    const late = await createTask(ctx, {
      title: "Late",
      dueDate: "2026-11-01",
      entity: "person",
      recordId: person.id,
    });
    await createTask(ctx, { title: "No date" });
    await createTask(ctx, { title: "Soon", dueDate: "2026-11-20", ownerId: other.id });
    await fails(createTask(ctx, { title: "Bad", dueDate: "2026-02-30" }), "validation_failed");
    await fails(createTask(ctx, { title: "Bad", entity: "person" }), "validation_failed");
    await fails(createTask(ctx, { title: "Bad", entity: "deal", recordId: person.id }), "validation_failed");
    expect(late).toMatchObject({ ownerId: me, recordName: "Ada Lovelace" });
    expect((await listTasks(ctx, {})).items.map((t) => t.title)).toEqual(["Late", "Soon", "No date"]);
    expect((await listTasks(ctx, { ownerId: me })).items.map((t) => t.title)).toEqual(["Late", "No date"]);
    expect(
      (await listTasks(ctx, { entity: "person", recordId: person.id })).items.map((t) => t.title),
    ).toEqual(["Late"]);
    expect((await listTasks(ctx, { dueBefore: "2026-11-20" })).items.map((t) => t.title)).toEqual(["Late"]);
    expect((await listTasks(ctx, { dueBefore: "2026-12-01" })).items.map((t) => t.title)).toEqual([
      "Late",
      "Soon",
    ]);
    await fails(listTasks(ctx, { dueBefore: "2026-13-01" }), "validation_failed");
    await fails(listTasks(ctx, { entity: "person" }), "validation_failed");
    await fails(listTasks(ctx, { recordId: person.id }), "validation_failed");
    const page = await listTasks(ctx, { limit: 2 });
    expect(
      (await listTasks(ctx, { limit: 2, cursor: page.nextCursor ?? "" })).items.map((t) => t.title),
    ).toEqual(["No date"]);

    const done = await updateTask(ctx, { id: late.id, done: true });
    expect(done.doneAt).toBe(ctx.clock.now());
    expect((await listTasks(ctx, { status: "done" })).items.map((t) => t.title)).toEqual(["Late"]);
    expect((await updateTask(ctx, { id: late.id, done: false, title: "Later" })).doneAt).toBeNull();
    await deleteTask(ctx, { id: late.id });
    await fails(deleteTask(ctx, { id: late.id }), "not_found");
  });
});

describe("search", () => {
  it("builds a safe FTS5 query", () => {
    expect(ftsQuery("Ada Love")).toBe('"ada"* "love"*');
    expect(ftsQuery('" OR 1=1 -- NEAR(x)')).toBe('"or"* "1"* "1"* "near"* "x"*');
    expect(ftsQuery("  ")).toBeNull();
    expect(ftsQuery("ada@example.com")).toBe('"ada"* "example"* "com"*');
  });

  it("finds people, companies, deals and notes", async () => {
    const ctx = await testCtx();
    await salesPipeline(ctx);
    const acme = await createCompany(ctx, { name: "Acme Rockets", domain: "acme.example" });
    const ada = await createPerson(ctx, {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@math.example",
      companyId: acme.id,
    });
    const deal = await createDeal(ctx, { name: "Rocket fuel contract", companyId: acme.id });
    await createActivity(ctx, {
      kind: "note",
      entity: "deal",
      recordId: deal.id,
      body: "Asked about bulk kerosene prices",
    });
    const find = async (q: string, types?: string) =>
      (await search(ctx, { q, types })).hits.map((h) => `${h.type}:${h.title}`);
    expect(await find("ada")).toEqual(["person:Ada Lovelace"]);
    expect(await find("lovel")).toEqual(["person:Ada Lovelace"]);
    expect(await find("math.example")).toEqual(["person:Ada Lovelace"]);
    expect(await find("rocket")).toEqual(["company:Acme Rockets", "deal:Rocket fuel contract"]);
    expect(await find("rocket", "deal")).toEqual(["deal:Rocket fuel contract"]);
    expect((await search(ctx, { q: "kerosene" })).hits).toMatchObject([
      { type: "note", entity: "deal", id: deal.id },
    ]);
    expect(await find("zzz")).toEqual([]);
    expect(await find('"*')).toEqual([]);
    await updatePerson(ctx, { id: ada.id, lastName: "Byron" });
    expect(await find("lovelace")).toEqual([]);
    expect(await find("byron")).toEqual(["person:Ada Byron"]);
    await fails(search(ctx, { q: "x", types: "secrets" }), "validation_failed");
  });
});

describe("the list engine", () => {
  const names = (page: { items: { name: string }[] }) => page.items.map((p) => p.name);

  it("pages through people by name and by date created, in both directions", async () => {
    const ctx = await testCtx();
    for (const [first, last] of [
      ["Ada", "Lovelace"],
      ["Bob", "Byron"],
      ["Cy", "Adams"],
      ["Di", "Zed"],
      ["Ed", "Moss"],
    ]) {
      // prettier-ignore
      await createPerson(ctx, { firstName: first, lastName: last });
    }
    const all: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listPeople(ctx, { limit: 2, cursor });
      all.push(...names(page));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(all).toEqual(["Cy Adams", "Bob Byron", "Ada Lovelace", "Ed Moss", "Di Zed"]);
    expect(names(await listPeople(ctx, { sort: "name", dir: "desc", limit: 2 }))).toEqual([
      "Di Zed",
      "Ed Moss",
    ]);
    expect(names(await listPeople(ctx, { sort: "createdAt", dir: "desc", limit: 2 }))).toEqual([
      "Ed Moss",
      "Di Zed",
    ]);
    expect(names(await listPeople(ctx, { sort: "createdAt", limit: 2 }))).toEqual([
      "Ada Lovelace",
      "Bob Byron",
    ]);
    // A sort without an index works on a small table.
    expect(names(await listPeople(ctx, { sort: "firstName", dir: "desc", limit: 2 }))).toEqual([
      "Ed Moss",
      "Di Zed",
    ]);
    await fails(listPeople(ctx, { sort: "nope" }), "validation_failed");
    await fails(listPeople(ctx, { sort: "tag" }), "validation_failed");
    await fails(listPeople(ctx, { cursor: "garbage" }), "bad_request");
  });

  it("filters with every kind of condition", async () => {
    const ctx = await testCtx();
    const acme = await createCompany(ctx, { name: "Acme" });
    const owner = await makeUser("member");
    await createPerson(ctx, {
      firstName: "Ada",
      lastName: "Lovelace",
      title: "Analyst",
      companyId: acme.id,
      email: "ada@x.example",
    });
    await createPerson(ctx, { firstName: "Bob", lastName: "Byron", title: "Poet", ownerId: owner.id });
    await createPerson(ctx, { firstName: "Cy", lastName: "Adams", ownerId: null });
    const find = async (filter: Filter) => names(await listPeople(ctx, { filter }));
    expect(await find({ field: "name", op: "contains", value: "ada l" })).toEqual(["Ada Lovelace"]);
    expect(await find({ field: "title", op: "eq", value: "POET" })).toEqual(["Bob Byron"]);
    expect(await find({ field: "title", op: "neq", value: "poet" })).toEqual(["Cy Adams", "Ada Lovelace"]);
    expect(await find({ field: "title", op: "empty" })).toEqual(["Cy Adams"]);
    expect(await find({ field: "email", op: "starts", value: "ada@" })).toEqual(["Ada Lovelace"]);
    expect(await find({ field: "companyId", op: "eq", value: acme.id })).toEqual(["Ada Lovelace"]);
    expect(await find({ field: "ownerId", op: "in", value: [owner.id] })).toEqual(["Bob Byron"]);
    expect(await find({ field: "ownerId", op: "empty" })).toEqual(["Cy Adams"]);
    expect(await find({ field: "createdAt", op: "gte", value: 0 })).toHaveLength(3);
    expect(await find({ or: [{ field: "title", op: "eq", value: "poet" }, { field: "firstName", op: "eq", value: "cy" }] })).toEqual(["Cy Adams", "Bob Byron"]); // prettier-ignore
    expect(await find({ and: [{ field: "title", op: "notEmpty" }, { not: { field: "firstName", op: "eq", value: "ada" } }] })).toEqual(["Bob Byron"]); // prettier-ignore
    // The filter can come as JSON text, as in a query string.
    expect(
      names(await listPeople(ctx, { filter: JSON.stringify({ field: "title", op: "eq", value: "poet" }) })),
    ).toEqual(["Bob Byron"]);

    for (const bad of [
      { field: "nope", op: "eq", value: "x" },
      { field: "constructor", op: "eq", value: "x" },
      { field: "title", op: "gt", value: "x" },
      { field: "createdAt", op: "gt", value: "yesterday" },
      { field: "title", op: "eq" },
      { field: "title; DROP TABLE people", op: "eq", value: "x" },
      { field: "custom.nope", op: "eq", value: "x" },
    ]) {
      await fails(listPeople(ctx, { filter: bad as Filter }), "validation_failed");
    }
    await fails(listPeople(ctx, { filter: "{not json" }), "validation_failed");
  });

  it("treats a value as data, never as SQL", async () => {
    const ctx = await testCtx();
    await createPerson(ctx, { firstName: "Robert'); DROP TABLE people;--", lastName: "Tables" });
    const hostile = "x' OR '1'='1";
    expect(
      (await listPeople(ctx, { filter: { field: "firstName", op: "eq", value: hostile } })).items,
    ).toEqual([]);
    expect(
      (await listPeople(ctx, { filter: { field: "firstName", op: "contains", value: "'); drop" } })).items,
    ).toHaveLength(1);
    expect((await listPeople(ctx, { filter: { field: "name", op: "contains", value: "%" } })).items).toEqual(
      [],
    );
  });

  it("reads a bounded number of rows on a large table", async () => {
    const ctx = await testCtx();
    const acme = await createCompany(ctx, { name: "Acme" });
    await bulkPeople(ctx, 2500, (i) => (i < 40 ? { companyId: acme.id } : {}));

    // Default list: one page of the index.
    let page = await listPeople(ctx, {});
    const plain = await cost(ctx, async () => void (page = await listPeople(ctx, {})));
    expect(page.items).toHaveLength(50);
    expect(plain.read).toBeLessThanOrEqual(110);
    const next = await cost(
      ctx,
      async () => void (page = await listPeople(ctx, { cursor: page.nextCursor ?? "" })),
    );
    expect(page.items[0]?.lastName).toBe("Last00050");
    expect(next.read).toBeLessThanOrEqual(110);

    // A filter without an index examines one window of the index for each request.
    const managers: string[] = [];
    let cursor: string | undefined;
    let requests = 0;
    let worst = 0;
    do {
      const { read } = await cost(ctx, async () => {
        page = await listPeople(ctx, {
          filter: { field: "title", op: "eq", value: "manager" },
          limit: 100,
          cursor,
        });
      });
      worst = Math.max(worst, read);
      managers.push(...page.items.map((p) => p.lastName));
      cursor = page.nextCursor ?? undefined;
      requests++;
    } while (cursor);
    expect(managers).toHaveLength(250);
    expect(new Set(managers).size).toBe(250);
    expect(managers).toEqual([...managers].sort());
    expect(requests).toBeLessThanOrEqual(4);
    expect(worst).toBeLessThanOrEqual(2300);

    // A sort without an index is refused on a large table…
    const error = await fails(listPeople(ctx, { sort: "email" }), "too_many_rows");
    expect(error.message).toContain("1000");
    // …but it works when an indexed condition selects a small set.
    const inCompany: Filter = { field: "companyId", op: "eq", value: acme.id };
    const small = await cost(ctx, async () => {
      page = await listPeople(ctx, { filter: inCompany, sort: "email", dir: "desc", limit: 30 });
    });
    expect(page.items).toHaveLength(30);
    expect(page.items[0]?.email).toBe("p9@bulk.example");
    expect(small.read).toBeLessThanOrEqual(400);
    const rest = await listPeople(ctx, {
      filter: inCompany,
      sort: "email",
      dir: "desc",
      limit: 30,
      cursor: page.nextCursor ?? "",
    });
    expect(rest.items).toHaveLength(10);
    expect(rest.nextCursor).toBeNull();
  });
});

describe("permissions of records", () => {
  it("lets a read-only token read and nothing else", async () => {
    const ctx = await testCtx();
    await salesPipeline(ctx);
    const person = await createPerson(ctx, { firstName: "Ada" });
    const reader = asUser(ctx, await makeUser("member"), "read");
    expect((await listPeople(reader, {})).items).toHaveLength(1);
    expect((await bootstrap(reader, {})).scope).toBe("read");
    await fails(createPerson(reader, { firstName: "B" }), "forbidden");
    await fails(updatePerson(reader, { id: person.id, firstName: "B" }), "forbidden");
    await fails(deletePeople(reader, { ids: [person.id] }), "forbidden");
    await fails(createDeal(reader, { name: "D" }), "forbidden");
    await fails(createTask(reader, { title: "T" }), "forbidden");
    await fails(
      createActivity(reader, { kind: "note", entity: "person", recordId: person.id, body: "x" }),
      "forbidden",
    );
  });

  it("gives a client all configuration in one request", async () => {
    const ctx = await testCtx();
    await salesPipeline(ctx);
    const { read } = await cost(ctx, async () => {
      const data = await bootstrap(ctx, {});
      expect(data.pipelines[0]?.stages.map((s) => s.name)).toEqual(["Lead", "Qualified", "Proposal"]);
      expect(data.workspace.currency).toBe("USD");
      expect(data.users).toHaveLength(1);
    });
    expect(read).toBeLessThanOrEqual(20);
  });
});
