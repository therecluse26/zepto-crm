import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Check, Plus, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, type ReactNode } from "react";
import type { Entity } from "../../shared/config";
import type { AnyRecord, Page, SearchHit, TagColor } from "../../shared/types";
import { apiGet } from "../lib/api";
import { cn } from "../lib/cn";
import { useDebounced } from "../lib/hooks";
import { ENTITY_PATH, ENTITY_WORDS, useCreateRecord } from "../lib/records";
import { errorText, toast } from "./Toast";

const itemClass =
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none select-none " +
  "data-[selected=true]:bg-fill data-[disabled=true]:opacity-50 max-md:min-h-10";
const inputClass =
  "h-9 w-full border-b border-line bg-transparent px-3 text-sm outline-none placeholder:text-subtle max-md:h-11";

/** A small panel that opens at `anchor`. Pickers and multi-value editors use it. */
export function PickerPopover({
  open,
  onOpenChange,
  anchor,
  children,
  width = 260,
  align = "start",
  trigger,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: ReactNode;
  children: ReactNode;
  width?: number;
  align?: "start" | "end";
  /** True when a click on the anchor opens and closes the panel. */
  trigger?: boolean;
}) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? (
        <Popover.Trigger asChild>{anchor}</Popover.Trigger>
      ) : (
        <Popover.Anchor asChild>{anchor}</Popover.Anchor>
      )}
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={4}
          collisionPadding={8}
          style={{ width }}
          className="z-50 max-w-[calc(100vw-16px)] overflow-hidden rounded-lg border border-line bg-surface shadow-pop animate-pop outline-none"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface Picked {
  id: string;
  name: string;
}

/** Finds one record by name. With no text it lists the first records. */
export function RecordPickerList({
  entity,
  selectedId,
  onPick,
  allowCreate,
  exclude,
  initialText = "",
}: {
  entity: Entity;
  selectedId?: string | null;
  /** `null` removes the current value. */
  onPick: (picked: Picked | null) => void;
  /** Offers to create a record with the typed name. Companies only. */
  allowCreate?: boolean;
  exclude?: string[];
  /** The text in the search box when the list opens. */
  initialText?: string;
}) {
  const words = ENTITY_WORDS[entity];
  const [text, setText] = useState(initialText);
  const q = useDebounced(text.trim(), 150);
  const create = useCreateRecord(entity);
  const query = useQuery({
    queryKey: ["picker", entity, q],
    queryFn: async ({ signal }): Promise<(Picked & { subtitle: string | null })[]> => {
      if (q === "") {
        const page = await apiGet<Page<AnyRecord>>(`/${ENTITY_PATH[entity]}`, { limit: 8 }, signal);
        return page.items.map((record) => ({ id: record.id, name: record.name, subtitle: null }));
      }
      const result = await apiGet<{ hits: SearchHit[] }>("/search", { q, types: entity, limit: 8 }, signal);
      return result.hits.map((hit) => ({ id: hit.id, name: hit.title, subtitle: hit.subtitle }));
    },
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const items = (query.data ?? []).filter((item) => !exclude?.includes(item.id));
  const typed = text.trim();
  const exact = items.some((item) => item.name.toLowerCase() === typed.toLowerCase());

  return (
    <Command shouldFilter={false} label={`Select a ${words.one}`}>
      <Command.Input
        autoFocus
        value={text}
        onValueChange={setText}
        placeholder={`Find a ${words.one}…`}
        className={inputClass}
      />
      <Command.List className="max-h-64 overflow-y-auto p-1 scroll-thin">
        {query.isPending && (
          <Command.Loading>
            <div className="px-2 py-2 text-sm text-subtle">Loading…</div>
          </Command.Loading>
        )}
        {!query.isPending && items.length === 0 && !(allowCreate && typed !== "") && (
          <div className="px-2 py-2 text-sm text-subtle">
            {typed === "" ? `No ${words.many} yet.` : `No ${words.one} has this name.`}
          </div>
        )}
        {items.map((item) => (
          <Command.Item key={item.id} value={item.id} onSelect={() => onPick(item)} className={itemClass}>
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {item.subtitle && (
              <span className="max-w-28 shrink-0 truncate text-xs text-subtle">{item.subtitle}</span>
            )}
            {item.id === selectedId && (
              <Check aria-label="Selected" className="size-3.5 shrink-0 text-accent-text" />
            )}
          </Command.Item>
        ))}
        {allowCreate && typed !== "" && !exact && (
          <Command.Item
            value="__create"
            disabled={create.isPending}
            onSelect={() => {
              create.mutate(
                { name: typed },
                {
                  onSuccess: (record) => onPick({ id: record.id, name: record.name }),
                  onError: (error) => toast.error(errorText(error)),
                },
              );
            }}
            className={itemClass}
          >
            <Plus aria-hidden className="size-3.5 shrink-0 text-muted" />
            <span className="min-w-0 truncate">
              Create {words.one} “{typed}”
            </span>
          </Command.Item>
        )}
        {selectedId && (
          <Command.Item value="__clear" onSelect={() => onPick(null)} className={cn(itemClass, "text-muted")}>
            <X aria-hidden className="size-3.5 shrink-0" />
            Remove the {words.one}
          </Command.Item>
        )}
      </Command.List>
    </Command>
  );
}

export interface PickOption {
  id: string;
  label: string;
  color?: TagColor;
}

/** A list with check marks. The parent gets each change at once. */
export function MultiPickList({
  options,
  selected,
  onChange,
  placeholder,
  empty,
  onCreate,
  createWord = "option",
}: {
  options: PickOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
  placeholder: string;
  empty: string;
  /** Offers to create an option with the typed text. The parent adds the new option to `options`. */
  onCreate?: (label: string) => void;
  createWord?: string;
}) {
  const [text, setText] = useState("");
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id]);
  const typed = text.trim();
  const canCreate =
    onCreate !== undefined &&
    typed !== "" &&
    !options.some((option) => option.label.toLowerCase() === typed.toLowerCase());
  const showInput = options.length > 6 || onCreate !== undefined;
  return (
    <Command label={placeholder}>
      {showInput && (
        <Command.Input
          autoFocus
          value={text}
          onValueChange={setText}
          placeholder={placeholder}
          className={inputClass}
        />
      )}
      <Command.List className="max-h-64 overflow-y-auto p-1 scroll-thin" autoFocus={!showInput}>
        {options.length === 0
          ? !canCreate && <div className="px-2 py-2 text-sm text-subtle">{empty}</div>
          : !canCreate && <Command.Empty className="px-2 py-2 text-sm text-subtle">No match.</Command.Empty>}
        {options.map((option) => {
          const on = selected.includes(option.id);
          return (
            <Command.Item
              key={option.id}
              value={option.label}
              onSelect={() => toggle(option.id)}
              className={itemClass}
            >
              <span
                aria-hidden
                className={cn(
                  "flex size-3.5 shrink-0 items-center justify-center rounded-sm border",
                  on ? "border-accent bg-accent text-accent-fg" : "border-line-strong",
                )}
              >
                {on && <Check className="size-3" strokeWidth={3} />}
              </span>
              {option.color && (
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: `var(--tag-${option.color})` }}
                />
              )}
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              <span className="sr-only">{on ? "selected" : "not selected"}</span>
            </Command.Item>
          );
        })}
        {canCreate && (
          <Command.Item
            forceMount
            value={`create ${typed}`}
            onSelect={() => {
              onCreate(typed);
              setText("");
            }}
            className={itemClass}
          >
            <Plus aria-hidden className="size-3.5 shrink-0 text-muted" />
            <span className="min-w-0 truncate">
              Create the {createWord} “{typed}”
            </span>
          </Command.Item>
        )}
      </Command.List>
    </Command>
  );
}

/** A form control that selects one record. */
export function RecordSelect({
  id,
  entity,
  value,
  onChange,
  allowCreate,
}: {
  id?: string;
  entity: Entity;
  value: Picked | null;
  onChange: (value: Picked | null) => void;
  allowCreate?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PickerPopover
      open={open}
      onOpenChange={setOpen}
      width={300}
      anchor={
        <button
          id={id}
          type="button"
          aria-haspopup="listbox"
          onClick={() => setOpen(true)}
          className="flex h-8 w-full items-center rounded-md border border-line-strong bg-surface px-2.5 text-left text-sm hover:border-subtle max-md:h-10"
        >
          <span className={cn("truncate", !value && "text-subtle")}>
            {value?.name ?? `Select a ${ENTITY_WORDS[entity].one}`}
          </span>
        </button>
      }
    >
      <RecordPickerList
        entity={entity}
        selectedId={value?.id}
        allowCreate={allowCreate}
        onPick={(picked) => {
          onChange(picked);
          setOpen(false);
        }}
      />
    </PickerPopover>
  );
}
