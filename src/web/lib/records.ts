/** Data access for records: query keys, list and record queries, and mutations with optimistic updates. */
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import type { Entity } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import type { AnyRecord, Board, Company, Deal, ListQuery, Page, Person } from "../../shared/types";
import { errorText, toast } from "../components/Toast";
import { apiGet, apiPatch, apiPost } from "./api";

interface RecordMap {
  person: Person;
  company: Company;
  deal: Deal;
}
export type RecordOf<E extends Entity> = RecordMap[E];

export const ENTITY_PATH: Record<Entity, string> = { person: "people", company: "companies", deal: "deals" };

export const ENTITY_WORDS: Record<Entity, { one: string; many: string; One: string; Many: string }> = {
  person: { one: "person", many: "people", One: "Person", Many: "People" },
  company: { one: "company", many: "companies", One: "Company", Many: "Companies" },
  deal: { one: "deal", many: "deals", One: "Deal", Many: "Deals" },
};

export function recordPath(entity: Entity, id: string): string {
  return `/${ENTITY_PATH[entity]}/${id}`;
}

export const keys = {
  lists: (entity: Entity) => ["list", entity] as const,
  list: (entity: Entity, query: ListQuery) => ["list", entity, query] as const,
  record: (entity: Entity, id: string) => ["record", entity, id] as const,
  timeline: (entity: Entity, id: string) => ["timeline", entity, id] as const,
  boards: () => ["board"] as const,
  board: (pipelineId: string) => ["board", pipelineId] as const,
  tasks: () => ["tasks"] as const,
  recent: () => ["recent"] as const,
};

type ListData<T> = InfiniteData<Page<T>, string | undefined>;

export function useRecordList<E extends Entity>(entity: E, query: ListQuery, enabled = true) {
  return useInfiniteQuery({
    queryKey: keys.list(entity, query),
    queryFn: ({ pageParam, signal }) =>
      apiGet<Page<RecordOf<E>>>(`/${ENTITY_PATH[entity]}`, { ...query, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Finds a record in the lists that are already loaded. The record page then shows without a wait. */
function fromLists(client: QueryClient, entity: Entity, id: string): AnyRecord | undefined {
  for (const [, data] of client.getQueriesData<ListData<AnyRecord>>({ queryKey: keys.lists(entity) })) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((item) => item.id === id);
      if (found) return found;
    }
  }
  return undefined;
}

export function useRecord<E extends Entity>(entity: E, id: string) {
  const client = useQueryClient();
  return useQuery<RecordOf<E>>({
    queryKey: keys.record(entity, id),
    queryFn: ({ signal }) => apiGet<RecordOf<E>>(recordPath(entity, id), undefined, signal),
    placeholderData: () => fromLists(client, entity, id) as never,
  });
}

/**
 * Changes one record in every cache: the record itself, all lists and the boards.
 * Returns a function that puts the old data back.
 */
function patchCaches(
  client: QueryClient,
  entity: Entity,
  id: string,
  update: (record: AnyRecord) => AnyRecord,
): () => void {
  const undo: (() => void)[] = [];
  const recordKey = keys.record(entity, id);
  const current = client.getQueryData<AnyRecord>(recordKey);
  if (current) {
    client.setQueryData(recordKey, update(current));
    undo.push(() => client.setQueryData(recordKey, current));
  }
  for (const [key, data] of client.getQueriesData<ListData<AnyRecord>>({ queryKey: keys.lists(entity) })) {
    if (!data?.pages.some((page) => page.items.some((item) => item.id === id))) continue;
    client.setQueryData<ListData<AnyRecord>>(key, {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items.map((item) => (item.id === id ? update(item) : item)),
      })),
    });
    undo.push(() => client.setQueryData(key, data));
  }
  if (entity === "deal") {
    for (const [key, data] of client.getQueriesData<Board>({ queryKey: keys.boards() })) {
      if (!data?.deals.some((deal) => deal.id === id)) continue;
      client.setQueryData<Board>(key, {
        ...data,
        deals: data.deals.map((deal) => (deal.id === id ? (update(deal) as Deal) : deal)),
      });
      undo.push(() => client.setQueryData(key, data));
    }
  }
  return () => undo.forEach((fn) => fn());
}

export interface UpdateInput {
  id: string;
  /** The request body. */
  patch: Record<string, unknown>;
  /** What the UI shows before the server answers. Default: `patch`. */
  optimistic?: Record<string, unknown>;
}

function merge(record: AnyRecord, values: Record<string, unknown>): AnyRecord {
  const next = { ...record, ...values };
  if (values.custom && typeof values.custom === "object") {
    const custom = { ...record.custom };
    for (const [key, value] of Object.entries(values.custom)) {
      if (value === null) Reflect.deleteProperty(custom, key);
      else custom[key] = value as string | number | string[];
    }
    next.custom = custom;
  }
  return next;
}

/** Saves a change of one record. The UI shows the change at once and goes back if the server refuses it. */
export function useUpdateRecord<E extends Entity>(entity: E) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: UpdateInput) => apiPatch<RecordOf<E>>(recordPath(entity, id), patch),
    onMutate: async ({ id, patch, optimistic }) => {
      await client.cancelQueries({ queryKey: keys.record(entity, id) });
      return { undo: patchCaches(client, entity, id, (record) => merge(record, optimistic ?? patch)) };
    },
    onError: (error, _input, context) => {
      context?.undo();
      toast.error(errorText(error));
    },
    onSuccess: (record) => {
      patchCaches(client, entity, record.id, (old) => ({ ...old, ...record }));
      client.setQueryData(keys.record(entity, record.id), (old: AnyRecord | undefined) => ({
        ...old,
        ...record,
      }));
    },
    onSettled: (_data, _error, { id }) => {
      void client.invalidateQueries({ queryKey: keys.timeline(entity, id) });
      // The order of a list can change. The list loads again when the user opens it the next time.
      void client.invalidateQueries({ queryKey: keys.lists(entity), refetchType: "none" });
      void client.invalidateQueries({ queryKey: keys.recent(), refetchType: "none" });
    },
  });
}

/** Creates a record. The browser makes the ID, so a second try of the same request makes no duplicate. */
export function useCreateRecord<E extends Entity>(entity: E) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiPost<RecordOf<E>>(`/${ENTITY_PATH[entity]}`, { id: uuidv7(), ...input }),
    onSuccess: (record) => {
      client.setQueryData(keys.record(entity, record.id), record);
      void client.invalidateQueries({ queryKey: keys.lists(entity) });
      void client.invalidateQueries({ queryKey: keys.recent() });
      if (entity === "deal") void client.invalidateQueries({ queryKey: keys.boards() });
    },
  });
}

export function useDeleteRecords(entity: Entity) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      // One request deletes 100 records at most.
      for (let start = 0; start < ids.length; start += 100) {
        await apiPost<{ deleted: number }>(`/${ENTITY_PATH[entity]}/delete`, {
          ids: ids.slice(start, start + 100),
        });
      }
    },
    onMutate: async (ids) => {
      await client.cancelQueries({ queryKey: keys.lists(entity) });
      const gone = new Set(ids);
      const previous = client.getQueriesData<ListData<AnyRecord>>({ queryKey: keys.lists(entity) });
      for (const [key, data] of previous) {
        if (!data) continue;
        client.setQueryData<ListData<AnyRecord>>(key, {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            items: page.items.filter((item) => !gone.has(item.id)),
          })),
        });
      }
      return { previous };
    },
    onError: (error, _ids, context) => {
      for (const [key, data] of context?.previous ?? []) client.setQueryData(key, data);
      toast.error(errorText(error));
    },
    onSettled: () => {
      // A delete can change other records: a company goes away from its people and deals.
      void client.invalidateQueries({ queryKey: ["list"] });
      void client.invalidateQueries({ queryKey: ["record"], refetchType: "none" });
      void client.invalidateQueries({ queryKey: keys.boards() });
      void client.invalidateQueries({ queryKey: keys.tasks() });
      void client.invalidateQueries({ queryKey: keys.recent() });
      // The search results and the pickers can still hold a deleted record.
      void client.invalidateQueries({ queryKey: ["search"] });
      void client.invalidateQueries({ queryKey: ["picker"] });
    },
  });
}
