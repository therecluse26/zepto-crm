import { z } from "zod";
import { ENTITIES, MERGE_FIELDS, type Entity } from "../../shared/config";
import { normName, personName, sortName } from "../../shared/normalize";
import type { CustomValues } from "../../shared/types";
import { notFound } from "../errors";
import { ident, sql, type Sql } from "../platform/sql";
import { activityInsert, auditInsert } from "./activity-log";
import { ENTITY_LABEL, ENTITY_LINK, ENTITY_TABLE, invalidField, updateStatement } from "./records/common";
import { parseJson, tagStatements } from "./records/custom";
import { emit } from "./events";
import { defineService } from "./service";
import { zId } from "./zod";

/**
 * Merge of two duplicate records. One record stays ("keep"), the other goes ("remove").
 *
 * All that belongs to the removed record moves to the kept record: timeline entries, tasks, tags and
 * links. One `batch` does all the work, so a merge is complete or it did not happen. The timeline of the
 * kept record gets an entry with a copy of the removed record.
 */

const COLUMNS: Record<Entity, readonly string[]> = {
  person: ["firstName", "lastName", "email", "phone", "title", "companyId", "ownerId"],
  company: ["name", "domain", "phone", "address", "ownerId"],
  deal: ["name", "value", "ownerId", "companyId", "expectedCloseDate"],
};

type Row = Record<string, unknown>;

const isEmpty = (value: unknown) => value === null || value === undefined || value === "" || value === 0;

function nameOf(entity: Entity, row: Row): string {
  if (entity !== "person") return row.name as string;
  return personName({
    firstName: row.firstName as string,
    lastName: row.lastName as string,
    email: (row.email as string | null) ?? null,
  });
}

/** Moves what hangs on the removed record to the kept record. */
function moveStatements(entity: Entity, keepId: string, removeId: string, removedTags: string[]): Sql[] {
  const link = ident(ENTITY_LINK[entity]);
  const out: Sql[] = [
    sql`UPDATE activity SET ${link} = ${keepId} WHERE ${link} = ${removeId}`,
    sql`UPDATE tasks SET recordId = ${keepId} WHERE recordId = ${removeId} AND entity = ${entity}`,
    sql`DELETE FROM record_tags WHERE tagId IN (SELECT value FROM json_each(${JSON.stringify(removedTags)}))
        AND entity = ${entity} AND recordId = ${removeId}`,
  ];
  if (entity === "person") {
    out.push(
      sql`UPDATE person_emails SET personId = ${keepId} WHERE personId = ${removeId}`,
      sql`UPDATE conversations SET personId = ${keepId} WHERE personId = ${removeId}`,
      sql`INSERT OR IGNORE INTO deal_people (dealId, personId)
          SELECT dealId, ${keepId} FROM deal_people WHERE personId = ${removeId}`,
      sql`DELETE FROM deal_people WHERE personId = ${removeId}`,
    );
  } else if (entity === "company") {
    out.push(
      sql`UPDATE people SET companyId = ${keepId} WHERE companyId = ${removeId}`,
      sql`UPDATE deals SET companyId = ${keepId} WHERE companyId = ${removeId}`,
    );
  } else {
    out.push(
      sql`INSERT OR IGNORE INTO deal_people (dealId, personId)
          SELECT ${keepId}, personId FROM deal_people WHERE dealId = ${removeId}`,
      sql`DELETE FROM deal_people WHERE dealId = ${removeId}`,
    );
  }
  return out;
}

export const mergeRecords = defineService({
  name: "records.merge",
  summary:
    "Merges two duplicate records. The record `keepId` stays and gets the timeline, tasks, tags and links of `removeId`. An empty field of the kept record gets the value of the removed record. `take` lists the fields where the removed record wins.",
  permission: "records.merge",
  input: z.object({
    entity: z.enum(ENTITIES),
    keepId: zId,
    removeId: zId,
    take: z.array(z.string().max(60)).max(80).default([]),
  }),
  run: async (ctx, input) => {
    const { entity, keepId, removeId } = input;
    if (keepId === removeId) throw invalidField("removeId", "Select two different records");
    for (const key of input.take) {
      if (!MERGE_FIELDS[entity].includes(key) && !key.startsWith("custom.")) {
        throw invalidField("take", `“${key}” is not a field of the merge`);
      }
    }
    const table = ENTITY_TABLE[entity];
    const rows = await ctx.db.all(sql`SELECT * FROM ${ident(table)} WHERE id IN (${keepId}, ${removeId})`);
    const keep = rows.find((row) => row.id === keepId);
    const remove = rows.find((row) => row.id === removeId);
    if (!keep || !remove) throw notFound(`The ${ENTITY_LABEL[entity].toLowerCase()}`);

    const takes = (key: string) => input.take.includes(key);
    const set: Row = {};
    for (const column of COLUMNS[entity]) {
      const key = column === "firstName" || column === "lastName" ? "name" : column;
      const kept = keep[column];
      // The two parts of a name stay together: a first name of one person never joins a last name of the other.
      const empty =
        key === "name" && entity === "person"
          ? isEmpty(keep.firstName) && isEmpty(keep.lastName)
          : isEmpty(kept);
      const value = takes(key) || empty ? remove[column] : kept;
      if (value !== kept && (takes(key) || !isEmpty(value))) set[column] = value;
    }
    const next = { ...keep, ...set };

    const keptCustom = parseJson<CustomValues>(keep.custom, {});
    const removedCustom = parseJson<CustomValues>(remove.custom, {});
    const custom = new Map(Object.entries({ ...removedCustom, ...keptCustom }));
    for (const key of input.take.filter((k) => k.startsWith("custom."))) {
      const id = key.slice(7);
      const value = removedCustom[id];
      if (value === undefined || value === null) custom.delete(id);
      else custom.set(id, value);
    }
    const customText = JSON.stringify(Object.fromEntries(custom));
    if (customText !== JSON.stringify(keptCustom)) set.custom = customText;

    const keptTags = parseJson<string[]>(keep.tagIds, []);
    const removedTags = parseJson<string[]>(remove.tagIds, []);
    const tagIds = [...keptTags, ...removedTags.filter((id) => !keptTags.includes(id))];
    if (tagIds.length !== keptTags.length) set.tagIds = JSON.stringify(tagIds);

    if (entity === "person") {
      set.sortName = sortName(next.firstName as string, next.lastName as string, next.email as string | null);
    } else if (entity === "company") {
      set.nameNorm = normName(next.name as string);
    }
    const now = ctx.clock.now();
    set.updatedAt = now;

    const removedName = nameOf(entity, remove);
    const keptName = nameOf(entity, next);
    // `pk` is internal. The copy of the removed record holds the public fields only.
    const { pk: _pk, ...snapshot } = remove;
    const link = { [ENTITY_LINK[entity]]: keepId };

    const statements: Sql[] = [
      ...moveStatements(entity, keepId, removeId, removedTags),
      // The removed record goes before the kept record changes. An email address is then free to move.
      sql`DELETE FROM ${ident(table)} WHERE id = ${removeId}`,
      updateStatement(table, keepId, set),
    ];
    if (tagIds.length !== keptTags.length) statements.push(...tagStatements(entity, keepId, tagIds));
    if (entity === "person") {
      // An address that is not the primary address of the kept person stays as an extra address.
      // Mail from that address and an import with that address then find the kept person.
      for (const email of new Set([keep.email, remove.email])) {
        if (typeof email !== "string" || email === next.email) continue;
        statements.push(
          sql`INSERT OR IGNORE INTO person_emails (email, personId) VALUES (${email}, ${keepId})`,
        );
      }
    }
    statements.push(
      activityInsert(ctx, {
        kind: "merged",
        ...link,
        title: `Merged with ${removedName}`,
        data: { entity, removedId: removeId, removedName, removed: snapshot },
      }),
      auditInsert(ctx, "record_merged", `${ENTITY_LABEL[entity]} merged: ${removedName} into ${keptName}`, {
        entity,
        keepId,
        removeId,
      }),
    );
    await ctx.db.batch(statements);
    emit(ctx, "record.merged", { entity, keptId: keepId, removedId: removeId });
    return { entity, id: keepId, name: keptName, removed: { id: removeId, name: removedName } };
  },
});
