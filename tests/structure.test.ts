import { describe, expect, it } from "vitest";
import { AppError } from "../src/worker/errors";
import { sql } from "../src/worker/platform/sql";
import { bootstrap } from "../src/worker/services/bootstrap";
import { createCompany, getCompany } from "../src/worker/services/companies";
import { createField, deleteField, listFields, updateField } from "../src/worker/services/fields";
import { createPerson, getPerson, listPeople, updatePerson } from "../src/worker/services/people";
import { createTag, deleteTag, listTags, updateTag } from "../src/worker/services/tags";
import { createView, deleteView, listViews, updateView } from "../src/worker/services/views";
import { asUser, cost, makeUser, testCtx } from "./helpers";

async function fails(work: Promise<unknown>, code: string): Promise<AppError> {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `expected the error "${code}"`).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
  return error as AppError;
}

describe("custom fields", () => {
  it("creates each type and validates values against the field", async () => {
    const ctx = await testCtx();
    const text = await createField(ctx, { entity: "person", label: "Nickname", type: "text" });
    const size = await createField(ctx, { entity: "person", label: "Team size", type: "number" });
    const source = await createField(ctx, {
      entity: "person",
      label: "Source",
      type: "select",
      options: [{ label: "Web" }, { label: "Event" }],
    });
    const web = source.options?.[0]?.id ?? "";
    const person = await createPerson(ctx, {
      firstName: "Ada",
      custom: { [text.id]: "Countess", [size.id]: 12, [source.id]: web },
    });
    expect(person.custom).toEqual({ [text.id]: "Countess", [size.id]: 12, [source.id]: web });
    await fails(updatePerson(ctx, { id: person.id, custom: { [size.id]: "many" } }), "validation_failed");
    await fails(
      updatePerson(ctx, { id: person.id, custom: { [source.id]: "not-an-option" } }),
      "validation_failed",
    );

    // A filter and a sort work on a custom field.
    await createPerson(ctx, { firstName: "Bob", custom: { [size.id]: 3 } });
    const big = await listPeople(ctx, { filter: { field: `custom.${size.id}`, op: "gt", value: 5 } });
    expect(big.items.map((p) => p.name)).toEqual(["Ada"]);
    const sorted = await listPeople(ctx, { sort: `custom.${size.id}`, dir: "asc" });
    expect(sorted.items.map((p) => p.name)).toEqual(["Bob", "Ada"]);
  });

  it("checks labels, options and limits", async () => {
    const ctx = await testCtx();
    await createField(ctx, { entity: "deal", label: "Next step", type: "text" });
    await fails(createField(ctx, { entity: "deal", label: "next STEP", type: "text" }), "validation_failed");
    await fails(createField(ctx, { entity: "deal", label: "Kind", type: "select" }), "validation_failed");
    await fails(
      createField(ctx, { entity: "deal", label: "Size", type: "number", options: [{ label: "A" }] }),
      "validation_failed",
    );
    await fails(
      createField(ctx, {
        entity: "deal",
        label: "Kind",
        type: "select",
        options: [{ label: "A" }, { label: "a" }],
      }),
      "validation_failed",
    );
    // The same label on another kind of record is a different field.
    await createField(ctx, { entity: "company", label: "Next step", type: "text" });
  });

  it("renames, changes options, archives and deletes", async () => {
    const ctx = await testCtx();
    const field = await createField(ctx, {
      entity: "company",
      label: "Tier",
      type: "select",
      options: [{ label: "Gold" }, { label: "Silver" }],
    });
    const [gold, silver] = field.options ?? [];
    const company = await createCompany(ctx, { name: "Acme", custom: { [field.id]: silver?.id } });

    const changed = await updateField(ctx, {
      id: field.id,
      label: "Level",
      options: [{ id: gold?.id, label: "Gold" }, { label: "Bronze" }],
    });
    expect(changed.label).toBe("Level");
    expect(changed.options?.map((o) => o.label)).toEqual(["Gold", "Bronze"]);
    expect(changed.options?.[0]?.id).toBe(gold?.id);
    // The record keeps the value of the removed option. No record is written.
    expect((await getCompany(ctx, { id: company.id })).custom[field.id]).toBe(silver?.id);
    await fails(
      updateField(ctx, { id: field.id, options: [{ id: "unknown", label: "X" }] }),
      "validation_failed",
    );

    await updateField(ctx, { id: field.id, archived: true });
    expect((await bootstrap(ctx, {})).fields).toEqual([]);
    expect((await listFields(ctx, { entity: "company" })).items[0]?.archivedAt).not.toBeNull();
    await updateField(ctx, { id: field.id, archived: false });
    expect((await bootstrap(ctx, {})).fields.map((f) => f.label)).toEqual(["Level"]);

    await deleteField(ctx, { id: field.id });
    expect((await listFields(ctx, {})).items).toEqual([]);
    const audit = await ctx.db.all(
      sql`SELECT kind FROM activity WHERE kind LIKE 'audit.field_%' ORDER BY pk`,
    );
    expect(audit.map((row) => row.kind)).toEqual([
      "audit.field_created",
      "audit.field_updated",
      "audit.field_updated",
      "audit.field_updated",
      "audit.field_deleted",
    ]);
  });

  it("only an admin changes fields", async () => {
    const ctx = await testCtx();
    const member = asUser(ctx, await makeUser("member"));
    await fails(createField(member, { entity: "person", label: "X", type: "text" }), "forbidden");
    const field = await createField(ctx, { entity: "person", label: "X", type: "text" });
    await fails(updateField(member, { id: field.id, label: "Y" }), "forbidden");
    await fails(deleteField(member, { id: field.id }), "forbidden");
    expect((await listFields(member, {})).items).toHaveLength(1);
  });
});

describe("tags", () => {
  it("a member creates a tag; names are unique", async () => {
    const ctx = await testCtx();
    const member = asUser(ctx, await makeUser("member"));
    const vip = await createTag(member, { name: "VIP", color: "amber" });
    expect(vip).toMatchObject({ name: "VIP", color: "amber" });
    const error = await fails(createTag(member, { name: "vip" }), "conflict");
    expect(error.details).toMatchObject({ existingId: vip.id });
    await fails(updateTag(member, { id: vip.id, name: "Key" }), "forbidden");
    await fails(deleteTag(member, { id: vip.id }), "forbidden");
    expect((await updateTag(ctx, { id: vip.id, name: "Key account", color: "blue" })).name).toBe(
      "Key account",
    );
    expect((await listTags(ctx, {})).items).toEqual([{ id: vip.id, name: "Key account", color: "blue" }]);
  });

  it("delete removes the tag from its records", async () => {
    const ctx = await testCtx();
    const vip = await createTag(ctx, { name: "VIP" });
    const news = await createTag(ctx, { name: "Newsletter" });
    const ada = await createPerson(ctx, { firstName: "Ada", tagIds: [vip.id, news.id] });
    const bob = await createPerson(ctx, { firstName: "Bob", tagIds: [vip.id] });
    const acme = await createCompany(ctx, { name: "Acme", tagIds: [vip.id] });
    const tagged = await listPeople(ctx, { filter: { field: "tag", op: "has", value: vip.id } });
    expect(tagged.items.map((p) => p.name)).toEqual(["Ada", "Bob"]);

    const used = await cost(ctx, () => deleteTag(ctx, { id: vip.id }));
    // 3 records, 3 links, 1 tag, 1 audit row.
    expect(used.written).toBeLessThanOrEqual(8);
    expect((await getPerson(ctx, { id: ada.id })).tagIds).toEqual([news.id]);
    expect((await getPerson(ctx, { id: bob.id })).tagIds).toEqual([]);
    expect((await getCompany(ctx, { id: acme.id })).tagIds).toEqual([]);
    const empty = await listPeople(ctx, { filter: { field: "tag", op: "empty" } });
    expect(empty.items.map((p) => p.name)).toEqual(["Bob"]);
    expect(await ctx.db.all(sql`SELECT tagId FROM record_tags`)).toEqual([{ tagId: news.id }]);
    await fails(deleteTag(ctx, { id: vip.id }), "not_found");
  });
});

describe("saved views", () => {
  it("a view is private until the owner shares it", async () => {
    const ctx = await testCtx();
    const ann = asUser(ctx, await makeUser("member", "ann@example.com"));
    const ben = asUser(ctx, await makeUser("member", "ben@example.com"));
    const view = await createView(ann, {
      entity: "person",
      name: "My leads",
      config: {
        filter: { and: [{ field: "title", op: "contains", value: "lead" }] },
        sort: "createdAt",
        dir: "desc",
        columns: ["name", "email"],
      },
    });
    expect(view.shared).toBe(false);
    expect((await listViews(ann, {})).items.map((v) => v.name)).toEqual(["My leads"]);
    expect((await bootstrap(ann, {})).views.map((v) => v.name)).toEqual(["My leads"]);
    expect((await listViews(ben, {})).items).toEqual([]);
    await fails(updateView(ben, { id: view.id, name: "Stolen" }), "not_found");
    await fails(deleteView(ben, { id: view.id }), "not_found");

    await updateView(ann, { id: view.id, shared: true });
    expect((await listViews(ben, {})).items.map((v) => v.name)).toEqual(["My leads"]);
    // A shared view is still the view of its owner. An admin can change it too.
    await fails(updateView(ben, { id: view.id, name: "Stolen" }), "forbidden");
    expect((await updateView(ctx, { id: view.id, name: "Leads" })).name).toBe("Leads");
    const changed = await updateView(ann, { id: view.id, config: { columns: ["name"] } });
    expect(changed.config).toEqual({ columns: ["name"] });
    await deleteView(ann, { id: view.id });
    expect((await listViews(ann, {})).items).toEqual([]);
  });

  it("refuses a bad config and a read-only caller", async () => {
    const ctx = await testCtx();
    await fails(
      createView(ctx, {
        entity: "deal",
        name: "Bad",
        config: { filter: { field: "x", op: "like", value: 1 } },
      }),
      "validation_failed",
    );
    await fails(
      createView(ctx, { entity: "deal", name: "Bad", config: { extra: true } }),
      "validation_failed",
    );
    const user = await makeUser("member");
    const reader = asUser(ctx, user, "read");
    await fails(createView(reader, { entity: "deal", name: "Mine", config: {} }), "forbidden");
    expect((await listViews(reader, {})).items).toEqual([]);
  });
});
