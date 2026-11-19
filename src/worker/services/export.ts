import { z } from "zod";
import { PAGE_SIZE_EXPORT } from "../../shared/config";
import { auditInsert } from "./activity-log";
import { companyDef } from "./companies";
import { dealDef } from "./deals";
import { personDef } from "./people";
import { ENTITY_LABEL } from "./records/common";
import { filterInput } from "../db/filter";
import { listRecords, type EntityDef } from "./records/list";
import { defineService } from "./service";
import { zCursor } from "./zod";

/**
 * Export of the records of a view. The browser asks for page after page and builds the CSV file.
 * A page has 500 records at most, so an export of 50,000 records is 100 requests or more.
 *
 * The order is the order of creation. That order has an index, so a large export never fails on a sort.
 * The first page writes one entry to the audit log.
 */
const exportInput = z.object({
  filter: filterInput,
  cursor: zCursor,
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_EXPORT).default(PAGE_SIZE_EXPORT),
});

function exportService<T>(def: EntityDef<T>, name: string, many: string) {
  return defineService({
    name,
    summary: `Returns ${many} for an export, ${PAGE_SIZE_EXPORT} at most for each request, oldest first. Supports a filter and a cursor. A page can have \`partial: true\` and fewer records: continue with its cursor.`,
    permission: "records.export",
    input: exportInput,
    run: async (ctx, input) => {
      if (input.cursor === undefined) {
        await ctx.db.run(
          auditInsert(ctx, "records_exported", `${ENTITY_LABEL[def.entity]} export started`, {
            entity: def.entity,
            filter: input.filter ?? null,
          }),
        );
      }
      return listRecords(ctx, def, { ...input, sort: "createdAt", dir: "asc" });
    },
  });
}

export const exportPeople = exportService(personDef, "people.export", "people");
export const exportCompanies = exportService(companyDef, "companies.export", "companies");
export const exportDeals = exportService(dealDef, "deals.export", "deals");
