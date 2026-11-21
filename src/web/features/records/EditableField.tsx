import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AnyRecord, Deal } from "../../../shared/types";
import { useBoot, type Boot } from "../../app/session";
import { Avatar, Badge, TagChip } from "../../components/Bits";
import { MultiPickList, PickerPopover, RecordPickerList, type PickOption } from "../../components/Pickers";
import { toast } from "../../components/Toast";
import { cn } from "../../lib/cn";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  moneyInputText,
  parseMoney,
  relativeTime,
  shortUrl,
} from "../../lib/format";
import { recordPath } from "../../lib/records";
import { useCreateTag } from "../../lib/workspace";
import type { Change, FieldModel, RecordLink } from "./fields";

type Variant = "cell" | "row";

function isEmpty(value: unknown): boolean {
  return (
    value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)
  );
}

const STATUS = { open: ["neutral", "Open"], won: ["success", "Won"], lost: ["danger", "Lost"] } as const;

/** The read-only view of one field value. */
export function FieldValue({
  field,
  record,
  variant,
}: {
  field: FieldModel;
  record: AnyRecord;
  variant: Variant;
}) {
  const boot = useBoot();
  const value = field.get(record);
  if (isEmpty(value)) return variant === "row" ? <span className="text-subtle">—</span> : null;
  return <>{renderValue(field, value, boot)}</>;
}

function renderValue(field: FieldModel, value: unknown, boot: Boot): ReactNode {
  switch (field.kind) {
    case "money":
      return <span className="tabular">{formatMoney(value as number, boot.workspace.currency)}</span>;
    case "number":
      return <span className="tabular">{formatNumber(value as number)}</span>;
    case "date":
      return <span className="truncate tabular">{formatDate(value as string)}</span>;
    case "time":
      return (
        <span className="truncate text-muted" title={formatDateTime(value as number)}>
          {relativeTime(value as number)}
        </span>
      );
    case "url":
      return <span className="truncate">{shortUrl(value as string)}</span>;
    case "user": {
      const user = boot.userById(value as string);
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <Avatar name={user?.name ?? "?"} />
          <span className="truncate">{user?.name ?? "Unknown user"}</span>
        </span>
      );
    }
    case "company":
      return <span className="truncate">{(value as RecordLink).name}</span>;
    case "select":
      return (
        <span className="truncate">
          {field.options?.find((option) => option.id === value)?.label ?? "Unknown option"}
        </span>
      );
    case "multiselect":
      return (
        <span className="flex min-w-0 gap-1 overflow-hidden">
          {(value as string[]).map((id) => (
            <Badge key={id}>{field.options?.find((option) => option.id === id)?.label ?? "?"}</Badge>
          ))}
        </span>
      );
    case "tags":
      return (
        <span className="flex min-w-0 gap-1 overflow-hidden">
          {(value as string[]).flatMap((id) => {
            const tag = boot.tagById(id);
            return tag ? [<TagChip key={id} tag={tag} />] : [];
          })}
        </span>
      );
    case "stage":
      return <span className="truncate">{boot.stageById(value as string)?.name ?? "Unknown stage"}</span>;
    case "status": {
      const [tone, label] = STATUS[value as keyof typeof STATUS];
      return <Badge tone={tone}>{label}</Badge>;
    }
    default:
      return <span className="truncate">{String(value)}</span>;
  }
}

type Parsed = { ok: true; value: unknown } | { ok: false; message: string };

function parseText(field: FieldModel, raw: string, currency: string): Parsed {
  const text = raw.trim();
  if (text === "") {
    if (field.required) return { ok: false, message: `${field.label} cannot be empty` };
    return {
      ok: true,
      value: field.kind === "money" ? 0 : field.key === "firstName" || field.key === "lastName" ? "" : null,
    };
  }
  switch (field.kind) {
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)
        ? { ok: true, value: text.toLowerCase() }
        : { ok: false, message: "This is not an email address" };
    case "url": {
      const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
      return URL.canParse(url)
        ? { ok: true, value: url }
        : { ok: false, message: "This is not a web address" };
    }
    case "number": {
      const number = Number(text.replace(/,/g, ""));
      return Number.isFinite(number)
        ? { ok: true, value: number }
        : { ok: false, message: "This is not a number" };
    }
    case "money": {
      const amount = parseMoney(text, currency);
      return amount === null ? { ok: false, message: "This is not an amount" } : { ok: true, value: amount };
    }
    default:
      return { ok: true, value: text };
  }
}

function inputText(field: FieldModel, value: unknown, currency: string): string {
  if (isEmpty(value)) return "";
  if (field.kind === "money") return value === 0 ? "" : moneyInputText(value as number, currency);
  return String(value);
}

const INPUT_TYPE: Partial<Record<FieldModel["kind"], string>> = {
  date: "date",
  email: "email",
  phone: "tel",
};

const editorClass: Record<Variant, string> = {
  cell: "h-9 w-full bg-surface px-3 text-sm text-fg outline-none ring-2 ring-inset ring-accent focus-visible:outline-none",
  row: "h-8 w-full rounded-md bg-surface px-2 text-sm text-fg outline-none ring-2 ring-inset ring-accent focus-visible:outline-none max-md:h-10",
};

function TextEditor({
  field,
  initial,
  variant,
  onCommit,
  onCancel,
  onTab,
}: {
  field: FieldModel;
  initial: unknown;
  variant: Variant;
  onCommit: (value: unknown) => void;
  onCancel: () => void;
  onTab?: (back: boolean) => void;
}) {
  const { workspace } = useBoot();
  const [text, setText] = useState(() => inputText(field, initial, workspace.currency));
  const done = useRef(false);
  const finish = (strict: boolean): boolean => {
    if (done.current) return true;
    const parsed = parseText(field, text, workspace.currency);
    if (!parsed.ok) {
      toast.error(parsed.message);
      if (strict) return false;
      done.current = true;
      onCancel();
      return false;
    }
    done.current = true;
    onCommit(parsed.value);
    return true;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      done.current = true;
      onCancel();
    } else if (event.key === "Tab" && onTab) {
      event.preventDefault();
      if (finish(true)) onTab(event.shiftKey);
    }
  };
  return (
    <input
      autoFocus
      aria-label={field.label}
      type={INPUT_TYPE[field.kind] ?? "text"}
      inputMode={field.kind === "number" || field.kind === "money" ? "decimal" : undefined}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onFocus={(event) => {
        if (event.target.type !== "date") event.target.select();
      }}
      onBlur={() => finish(false)}
      onKeyDown={onKeyDown}
      className={cn(
        editorClass[variant],
        (field.kind === "money" || field.kind === "number") && variant === "cell" && "text-right tabular",
      )}
    />
  );
}

function SelectEditor({
  label,
  options,
  value,
  required,
  variant,
  onCommit,
  onCancel,
}: {
  label: string;
  options: PickOption[];
  value: string | null;
  required?: boolean;
  variant: Variant;
  onCommit: (value: string | null) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    const select = ref.current;
    if (!select) return;
    select.focus();
    try {
      select.showPicker();
    } catch {
      // The browser opens the list only after a user action. The focused control is then enough.
    }
  }, []);
  const known = value === null || options.some((option) => option.id === value);
  return (
    <select
      ref={ref}
      aria-label={label}
      value={value ?? ""}
      onChange={(event) => onCommit(event.target.value === "" ? null : event.target.value)}
      onBlur={onCancel}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
      className={cn(editorClass[variant], "pr-8")}
    >
      {(!required || value === null) && <option value="">None</option>}
      {!known && <option value={value}>Unknown</option>}
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function MultiEditor({
  field,
  initial,
  options,
  onClose,
  anchor,
}: {
  field: FieldModel;
  initial: string[];
  options: PickOption[];
  onClose: (value: string[]) => void;
  anchor: ReactNode;
}) {
  const [draft, setDraft] = useState(initial);
  const createTag = useCreateTag();
  const tags = field.kind === "tags";
  return (
    <PickerPopover open onOpenChange={(open) => !open && onClose(draft)} anchor={anchor}>
      <MultiPickList
        options={options}
        selected={draft}
        onChange={setDraft}
        placeholder={tags ? "Find or create a tag…" : `Find in ${field.label.toLowerCase()}…`}
        empty={
          tags ? "The workspace has no tags yet. Type a name to create one." : "This field has no options."
        }
        createWord="tag"
        onCreate={
          tags
            ? (name) =>
                createTag.mutate({ name }, { onSuccess: (tag) => setDraft((ids) => [...ids, tag.id]) })
            : undefined
        }
      />
    </PickerPopover>
  );
}

function selectOptions(field: FieldModel, record: AnyRecord, boot: Boot): PickOption[] {
  if (field.kind === "user") return boot.activeUsers.map((user) => ({ id: user.id, label: user.name }));
  if (field.kind === "stage") {
    const stages = boot.pipelineById((record as Deal).pipelineId)?.stages ?? [];
    return stages.map((stage) => ({ id: stage.id, label: stage.name }));
  }
  return (field.options ?? []).map((option) => ({ id: option.id, label: option.label }));
}

/** A link that goes with a value on the record page: open the company, send an email, open the site. */
function valueLink(
  field: FieldModel,
  value: unknown,
): { href: string; label: string; internal?: boolean } | null {
  if (isEmpty(value)) return null;
  switch (field.kind) {
    case "company":
      return {
        href: recordPath("company", (value as RecordLink).id),
        label: "Open the company",
        internal: true,
      };
    case "email":
      return { href: `mailto:${value as string}`, label: "Send an email" };
    case "phone":
      return { href: `tel:${(value as string).replace(/[^\d+]/g, "")}`, label: "Call" };
    case "url":
      return /^https?:\/\//i.test(value as string) ? { href: value as string, label: "Open the link" } : null;
    case "domain":
      return { href: `https://${value as string}`, label: "Open the website" };
    default:
      return null;
  }
}

export interface EditableFieldProps {
  field: FieldModel;
  record: AnyRecord;
  variant: Variant;
  readOnly?: boolean;
  /** Set by a table, which decides which cell is in edit mode. Without it the field keeps its own state. */
  editing?: boolean;
  onEditing?: (editing: boolean) => void;
  onCommit: (change: Change) => void;
  /** Tab in a text editor: save, then go to the next (or previous) field. */
  onTab?: (back: boolean) => void;
}

/** Shows a field value. A click changes it to an editor in the same place. */
export function EditableField(props: EditableFieldProps) {
  const { field, record, variant, onCommit, onTab } = props;
  const boot = useBoot();
  const [own, setOwn] = useState(false);
  const editing = props.editing ?? own;
  const trigger = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const setEditing = (on: boolean) => {
    setOwn(on);
    props.onEditing?.(on);
  };
  useEffect(() => {
    // Give the focus back to the value when an editor closes, so the keyboard user keeps the place.
    if (wasEditing.current && !editing && variant === "row") trigger.current?.focus();
    wasEditing.current = editing;
  }, [editing, variant]);

  const value = field.get(record);
  const editable = field.set !== undefined && !props.readOnly;
  const commit = (next: unknown) => {
    setEditing(false);
    if (field.set && JSON.stringify(next ?? null) !== JSON.stringify(value ?? null))
      onCommit(field.set(next, record));
  };
  const cancel = () => setEditing(false);

  const numeric = (field.kind === "money" || field.kind === "number") && variant === "cell";
  const shell =
    variant === "cell"
      ? cn("flex h-9 w-full min-w-0 items-center px-3 text-left", numeric && "justify-end")
      : "flex min-h-8 w-full min-w-0 items-center rounded-md px-2 py-1 text-left max-md:min-h-10";
  const display = <FieldValue field={field} record={record} variant={variant} />;

  if (!editable) {
    return <div className={cn(shell, "text-fg")}>{display}</div>;
  }
  const button = (
    <button
      ref={trigger}
      type="button"
      title={`Edit ${field.label}`}
      onClick={() => setEditing(true)}
      className={cn(
        shell,
        "cursor-text focus-visible:outline-offset-[-2px]",
        variant === "row" ? "hover:bg-fill" : "hover:bg-fill-strong/60",
      )}
    >
      <span className="sr-only">{field.label}: </span>
      {display}
    </button>
  );

  let body: ReactNode = button;
  const popover = field.kind === "company" || field.kind === "tags" || field.kind === "multiselect";
  if (editing && field.kind === "company") {
    body = (
      <PickerPopover open onOpenChange={(open) => !open && cancel()} anchor={button}>
        <RecordPickerList
          entity="company"
          allowCreate
          selectedId={(value as RecordLink | null)?.id}
          onPick={commit}
        />
      </PickerPopover>
    );
  } else if (editing && popover) {
    const options: PickOption[] =
      field.kind === "tags"
        ? boot.tags.map((tag) => ({ id: tag.id, label: tag.name, color: tag.color }))
        : selectOptions(field, record, boot);
    body = (
      <MultiEditor
        field={field}
        initial={(value as string[] | null) ?? []}
        options={options}
        onClose={commit}
        anchor={button}
      />
    );
  } else if (editing && (field.kind === "user" || field.kind === "select" || field.kind === "stage")) {
    body = (
      <SelectEditor
        label={field.label}
        options={selectOptions(field, record, boot)}
        value={(value as string | null) ?? null}
        required={field.required}
        variant={variant}
        onCommit={commit}
        onCancel={cancel}
      />
    );
  } else if (editing) {
    body = (
      <TextEditor
        field={field}
        initial={value}
        variant={variant}
        onCommit={commit}
        onCancel={cancel}
        onTab={onTab}
      />
    );
  }

  if (variant === "cell") return body;
  const link = valueLink(field, value);
  const linkClass =
    "flex size-7 shrink-0 items-center justify-center rounded-md text-subtle hover:bg-fill hover:text-fg max-md:size-10";
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <div className="min-w-0 flex-1">{body}</div>
      {link &&
        !editing &&
        (link.internal ? (
          <Link to={link.href} aria-label={link.label} title={link.label} className={linkClass}>
            <ArrowUpRight className="size-3.5" />
          </Link>
        ) : (
          <a
            href={link.href}
            aria-label={link.label}
            title={link.label}
            target={link.href.startsWith("http") ? "_blank" : undefined}
            rel="noopener noreferrer"
            className={linkClass}
          >
            <ArrowUpRight className="size-3.5" />
          </a>
        ))}
    </div>
  );
}
