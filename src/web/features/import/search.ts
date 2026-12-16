import { ENTITIES, type Entity } from "../../../shared/config";

/** The search part of the URL of the import page. The router reads it before the page loads. */
export interface ImportSearch {
  entity?: Entity;
}

export function parseImportSearch(search: Record<string, unknown>): ImportSearch {
  const entity = ENTITIES.find((e) => e === search.entity);
  return entity ? { entity } : {};
}
