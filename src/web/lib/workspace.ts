/** Changes to the configuration of the workspace: saved views, tags and custom fields. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  Bootstrap,
  FieldDef,
  InboxSettings,
  SavedView,
  Tag,
  TagColor,
  ViewConfig,
} from "../../shared/types";
import type { Entity } from "../../shared/config";
import { BOOT_KEY } from "../app/session";
import { errorText, toast } from "../components/Toast";
import { apiDelete, apiPatch, apiPost } from "./api";

export const FIELDS_KEY = ["fields"] as const;

/** Runs a change, then puts its result into the loaded configuration. The screen does not wait for a reload. */
function useBootChange<I, O>(
  run: (input: I) => Promise<O>,
  merge: (boot: Bootstrap, output: O, input: I) => Bootstrap,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (output, input) => {
      client.setQueryData<Bootstrap>(BOOT_KEY, (boot) => (boot ? merge(boot, output, input) : boot));
      void client.invalidateQueries({ queryKey: BOOT_KEY });
    },
    onError: (error) => toast.error(errorText(error)),
  });
}

const put = <T extends { id: string }>(items: T[], item: T): T[] =>
  items.some((other) => other.id === item.id)
    ? items.map((other) => (other.id === item.id ? item : other))
    : [...items, item];

export function useCreateView() {
  return useBootChange(
    (input: { entity: Entity; name: string; shared: boolean; config: ViewConfig }) =>
      apiPost<SavedView>("/views", input),
    (boot, view) => ({ ...boot, views: put(boot.views, view) }),
  );
}

export function useUpdateView() {
  return useBootChange(
    ({ id, ...patch }: { id: string; name?: string; shared?: boolean; config?: ViewConfig }) =>
      apiPatch<SavedView>(`/views/${id}`, patch),
    (boot, view) => ({ ...boot, views: put(boot.views, view) }),
  );
}

export function useDeleteView() {
  return useBootChange(
    (id: string) => apiDelete<{ deleted: number }>(`/views/${id}`),
    (boot, _, id) => ({ ...boot, views: boot.views.filter((view) => view.id !== id) }),
  );
}

const byName = (a: Tag, b: Tag) => a.name.localeCompare(b.name);

export function useCreateTag() {
  return useBootChange(
    (input: { name: string; color?: TagColor }) => apiPost<Tag>("/tags", input),
    (boot, tag) => ({ ...boot, tags: put(boot.tags, tag).sort(byName) }),
  );
}

/** Saves the inbox addresses and the reply-from address. An empty list goes back to the secret. */
export function useUpdateInboxAddresses() {
  return useBootChange(
    (input: { addresses: string[]; replyFrom?: string }) =>
      apiPatch<InboxSettings>("/inbox/addresses", input),
    (boot, inbox) => ({ ...boot, inbox: { ...boot.inbox, ...inbox, address: inbox.replyFrom } }),
  );
}

export function useUpdateTag() {
  return useBootChange(
    ({ id, ...patch }: { id: string; name?: string; color?: TagColor }) =>
      apiPatch<Tag>(`/tags/${id}`, patch),
    (boot, tag) => ({ ...boot, tags: put(boot.tags, tag).sort(byName) }),
  );
}

export function useDeleteTag() {
  const client = useQueryClient();
  return useBootChange(
    (id: string) => apiDelete<{ deleted: number; records: number }>(`/tags/${id}`),
    (boot, _, id) => {
      // The records lose the tag. The lists and the record pages load again.
      void client.invalidateQueries({ queryKey: ["list"] });
      void client.invalidateQueries({ queryKey: ["record"] });
      void client.invalidateQueries({ queryKey: ["board"] });
      return { ...boot, tags: boot.tags.filter((tag) => tag.id !== id) };
    },
  );
}

export interface FieldInput {
  entity: Entity;
  label: string;
  type: FieldDef["type"];
  options?: { id?: string; label: string }[];
}

const activeFields = (fields: FieldDef[]) =>
  fields.filter((field) => field.archivedAt === null).sort((a, b) => a.position - b.position);

export function useCreateField() {
  const client = useQueryClient();
  return useBootChange(
    (input: FieldInput) => apiPost<FieldDef>("/fields", input),
    (boot, field) => {
      void client.invalidateQueries({ queryKey: FIELDS_KEY });
      return { ...boot, fields: activeFields(put(boot.fields, field)) };
    },
  );
}

export function useUpdateField() {
  const client = useQueryClient();
  return useBootChange(
    ({
      id,
      ...patch
    }: {
      id: string;
      label?: string;
      options?: { id?: string; label: string }[];
      archived?: boolean;
      position?: number;
    }) => apiPatch<FieldDef>(`/fields/${id}`, patch),
    (boot, field) => {
      void client.invalidateQueries({ queryKey: FIELDS_KEY });
      return { ...boot, fields: activeFields(put(boot.fields, field)) };
    },
  );
}

export function useDeleteField() {
  const client = useQueryClient();
  return useBootChange(
    (id: string) => apiDelete<{ deleted: number }>(`/fields/${id}`),
    (boot, _, id) => {
      void client.invalidateQueries({ queryKey: FIELDS_KEY });
      return { ...boot, fields: boot.fields.filter((field) => field.id !== id) };
    },
  );
}
