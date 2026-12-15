import { z } from "zod";
import { ENTITIES } from "../../shared/config";
import { personName } from "../../shared/normalize";
import type { SearchHit } from "../../shared/types";
import { sql, type Sql } from "../platform/sql";
import { defineService } from "./service";

/**
 * Turns the text of a user into an FTS5 query: every word must match, and the last letters of a word
 * may be missing. Only letters and digits pass, so the text cannot use FTS5 query syntax.
 */
export function ftsQuery(text: string): string | null {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return null;
  return words
    .slice(0, 8)
    .map((word) => `"${word}"*`)
    .join(" ");
}

/** A search ranks the first matches only. So one search reads a bounded number of rows. */
const RANK_WINDOW = 200;

const TYPES = [...ENTITIES, "note"] as const;

function best(table: Sql, query: string): Sql {
  return sql`(SELECT rowid, rank FROM ${table} WHERE ${table} MATCH ${query} LIMIT ${RANK_WINDOW}) AS f`;
}

export const search = defineService({
  name: "search.query",
  summary:
    "Searches people, companies, deals and notes by words. Every word must match; a word may be a prefix.",
  permission: "search",
  input: z.object({
    q: z.string().max(100),
    /** Comma-separated: person, company, deal, note. Default: all. */
    types: z
      .string()
      .max(60)
      .optional()
      .transform((v) => (v ? v.split(",").map((s) => s.trim()) : [...TYPES]))
      .pipe(z.array(z.enum(TYPES))),
    limit: z.coerce.number().int().min(1).max(20).default(6),
  }),
  run: async (ctx, { q, types, limit }): Promise<{ hits: SearchHit[] }> => {
    const query = ftsQuery(q);
    if (!query) return { hits: [] };
    const statements: { type: (typeof TYPES)[number]; sql: Sql }[] = [];
    if (types.includes("person")) {
      statements.push({
        type: "person",
        sql: sql`SELECT p.id, p.firstName, p.lastName, p.email, p.title,
                   (SELECT c.name FROM companies c WHERE c.id = p.companyId) AS companyName
                 FROM ${best(sql`people_fts`, query)} JOIN people p ON p.pk = f.rowid ORDER BY f.rank LIMIT ${limit}`,
      });
    }
    if (types.includes("company")) {
      statements.push({
        type: "company",
        sql: sql`SELECT c.id, c.name, c.domain FROM ${best(sql`companies_fts`, query)}
                 JOIN companies c ON c.pk = f.rowid ORDER BY f.rank LIMIT ${limit}`,
      });
    }
    if (types.includes("deal")) {
      statements.push({
        type: "deal",
        sql: sql`SELECT d.id, d.name, d.status, (SELECT c.name FROM companies c WHERE c.id = d.companyId) AS companyName
                 FROM ${best(sql`deals_fts`, query)} JOIN deals d ON d.pk = f.rowid ORDER BY f.rank LIMIT ${limit}`,
      });
    }
    if (types.includes("note")) {
      // Newest first. FTS5 walks its index backwards for this order, so the read stops at the limit.
      statements.push({
        type: "note",
        sql: sql`SELECT a.id, a.kind, a.personId, a.companyId, a.dealId, a.title,
                   snippet(activity_fts, 1, '', '', '…', 14) AS snippet,
                   (SELECT p.firstName || ' ' || p.lastName FROM people p WHERE p.id = a.personId) AS personName,
                   (SELECT c.name FROM companies c WHERE c.id = a.companyId) AS companyName,
                   (SELECT d.name FROM deals d WHERE d.id = a.dealId) AS dealName
                 FROM activity_fts JOIN activity a ON a.pk = activity_fts.rowid
                 WHERE activity_fts MATCH ${query}
                   -- A hit needs a record to open. An inbox email of an unknown sender has none yet.
                   AND (a.personId IS NOT NULL OR a.companyId IS NOT NULL OR a.dealId IS NOT NULL)
                 ORDER BY activity_fts.rowid DESC LIMIT ${limit}`,
      });
    }
    if (statements.length === 0) return { hits: [] };
    const results = await ctx.db.batch(statements.map((s) => s.sql));

    const hits: SearchHit[] = [];
    statements.forEach((statement, index) => {
      for (const row of results[index]?.rows ?? []) {
        const id = row.id as string;
        if (statement.type === "person") {
          const subtitle =
            [row.title, row.companyName].filter(Boolean).join(" · ") || (row.email as string | null);
          hits.push({
            type: "person",
            entity: "person",
            id,
            title: personName(row as { firstName: string; lastName: string; email: string | null }),
            subtitle: subtitle || null,
          });
        } else if (statement.type === "company") {
          hits.push({ type: "company", entity: "company", id, title: row.name as string, subtitle: (row.domain as string | null) ?? null }); // prettier-ignore
        } else if (statement.type === "deal") {
          hits.push({ type: "deal", entity: "deal", id, title: row.name as string, subtitle: (row.companyName as string | null) ?? null }); // prettier-ignore
        } else {
          const target = row.personId
            ? {
                entity: "person" as const,
                id: row.personId as string,
                name: (row.personName as string | null)?.trim(),
              }
            : row.dealId
              ? { entity: "deal" as const, id: row.dealId as string, name: row.dealName as string | null }
              : row.companyId
                ? {
                    entity: "company" as const,
                    id: row.companyId as string,
                    name: row.companyName as string | null,
                  }
                : null;
          if (!target) continue;
          hits.push({
            type: "note",
            entity: target.entity,
            id: target.id,
            title: ((row.snippet as string | null) ?? (row.title as string | null) ?? "")
              .replace(/\s+/g, " ")
              .trim(),
            subtitle: target.name || null,
          });
        }
      }
    });
    return { hits };
  },
});
