import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, MoreHorizontal, Plus, TextCursorInput, X } from "lucide-react";
import { useState } from "react";
import { MAX_FIELDS_PER_ENTITY, type Entity } from "../../../shared/config";
import { FIELD_TYPES, type FieldDef } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Badge, Segmented } from "../../components/Bits";
import { Button, IconButton } from "../../components/Button";
import { Field, Input, NativeSelect } from "../../components/Form";
import { Confirm, Dialog, DialogActions, Menu } from "../../components/Overlay";
import { EmptyState } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { apiGet } from "../../lib/api";
import { ENTITY_WORDS } from "../../lib/records";
import { FIELDS_KEY, useCreateField, useDeleteField, useUpdateField } from "../../lib/workspace";
import { SettingsIntro } from "./SettingsLayout";

const TYPE_NAMES: Record<FieldDef["type"], string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  select: "Single select",
  multiselect: "Multi select",
  url: "URL",
};
const hasOptions = (type: FieldDef["type"]) => type === "select" || type === "multiselect";

interface OptionDraft {
  id?: string;
  label: string;
}

function OptionsEditor({
  options,
  onChange,
}: {
  options: OptionDraft[];
  onChange: (next: OptionDraft[]) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-xs font-medium text-muted">Options</legend>
      <ul className="space-y-1.5">
        {options.map((option, index) => (
          <li key={index} className="flex items-center gap-1.5">
            <Input
              aria-label={`Option ${index + 1}`}
              value={option.label}
              maxLength={60}
              autoFocus={index === options.length - 1 && option.label === "" && index > 0}
              onChange={(event) =>
                onChange(
                  options.map((other, i) => (i === index ? { ...other, label: event.target.value } : other)),
                )
              }
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (option.label.trim() !== "" && index === options.length - 1)
                  onChange([...options, { label: "" }]);
              }}
            />
            <IconButton
              label={`Remove option ${index + 1}`}
              disabled={options.length === 1}
              onClick={() => onChange(options.filter((_, i) => i !== index))}
            >
              <X className="size-4" />
            </IconButton>
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        variant="ghost"
        className="mt-1.5"
        icon={<Plus className="size-3.5" />}
        disabled={options.length >= 50}
        onClick={() => onChange([...options, { label: "" }])}
      >
        Add an option
      </Button>
    </fieldset>
  );
}

function FieldDialog({
  entity,
  field,
  onClose,
}: {
  entity: Entity;
  field: FieldDef | null;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(field?.label ?? "");
  const [type, setType] = useState<FieldDef["type"]>(field?.type ?? "text");
  const [options, setOptions] = useState<OptionDraft[]>(field?.options ?? [{ label: "" }]);
  const create = useCreateField();
  const update = useUpdateField();
  const error = create.error ?? update.error;
  const clean = label.trim();
  const filled = options.map((o) => ({ ...o, label: o.label.trim() })).filter((o) => o.label !== "");
  const removed = (field?.options ?? []).filter((old) => !filled.some((o) => o.id === old.id)).length;
  const ready = clean !== "" && (!hasOptions(type) || filled.length > 0);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={field ? "Edit the field" : `New field for ${ENTITY_WORDS[entity].many}`}
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (field) {
            update.mutate(
              { id: field.id, label: clean, ...(hasOptions(type) ? { options: filled } : {}) },
              { onSuccess: onClose },
            );
          } else {
            create.mutate(
              { entity, label: clean, type, ...(hasOptions(type) ? { options: filled } : {}) },
              {
                onSuccess: () => {
                  toast.info(`Created the field ${clean}`);
                  onClose();
                },
              },
            );
          }
        }}
      >
        <Field label="Label">
          {(props) => (
            <Input
              {...props}
              autoFocus
              value={label}
              maxLength={60}
              onChange={(e) => setLabel(e.target.value)}
            />
          )}
        </Field>
        <Field label="Type" hint={field ? "The type of a field cannot change." : undefined}>
          {(props) => (
            <NativeSelect
              {...props}
              value={type}
              disabled={field !== null}
              onChange={(event) => setType(event.target.value as FieldDef["type"])}
            >
              {FIELD_TYPES.map((option) => (
                <option key={option} value={option}>
                  {TYPE_NAMES[option]}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        {hasOptions(type) && <OptionsEditor options={options} onChange={setOptions} />}
        {removed > 0 && (
          <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
            {removed === 1 ? "1 option is removed." : `${removed} options are removed.`} Records that have a
            removed option show an empty value.
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            {errorText(error)}
          </p>
        )}
        <DialogActions>
          <Button type="submit" variant="primary" disabled={!ready || create.isPending || update.isPending}>
            {field ? "Save" : "Create field"}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function describe(field: FieldDef): string {
  const count = field.options?.length ?? 0;
  return hasOptions(field.type)
    ? `${TYPE_NAMES[field.type]} · ${count} ${count === 1 ? "option" : "options"}`
    : TYPE_NAMES[field.type];
}

export function FieldsSettings() {
  const boot = useBoot();
  const [entity, setEntity] = useState<Entity>("person");
  const [dialog, setDialog] = useState<FieldDef | "new" | null>(null);
  const [removing, setRemoving] = useState<FieldDef | null>(null);
  // The session has the active fields only. This list has the archived fields too.
  const all = useQuery({
    queryKey: FIELDS_KEY,
    queryFn: ({ signal }) => apiGet<{ items: FieldDef[] }>("/fields", undefined, signal),
  });
  const update = useUpdateField();
  const remove = useDeleteField();
  const fields = (all.data?.items ?? boot.fields).filter((field) => field.entity === entity);
  const active = fields.filter((field) => field.archivedAt === null).sort((a, b) => a.position - b.position);
  const archived = fields.filter((field) => field.archivedAt !== null);
  const admin = boot.isAdmin && boot.canWrite;
  const words = ENTITY_WORDS[entity];

  /** Puts the field between its two new neighbours. One row is written. */
  const move = (index: number, step: -1 | 1) => {
    const field = active[index];
    const near = active[index + step];
    const far = active[index + 2 * step];
    if (!field || !near) return;
    update.mutate({
      id: field.id,
      position: far ? (near.position + far.position) / 2 : near.position + step,
    });
  };

  return (
    <>
      <SettingsIntro
        title="Custom fields"
        action={
          admin && (
            <Button
              variant="primary"
              icon={<Plus className="size-4" />}
              disabled={active.length >= MAX_FIELDS_PER_ENTITY}
              onClick={() => setDialog("new")}
            >
              New field
            </Button>
          )
        }
      >
        A custom field adds a property to all {words.many}. It shows on the record page, as a table column and
        in filters.{!boot.isAdmin && " Only an admin can change fields."}
      </SettingsIntro>
      <div className="mb-3 flex">
        <Segmented
          label="Record type"
          value={entity}
          onChange={setEntity}
          options={[
            { value: "person", label: "People" },
            { value: "company", label: "Companies" },
            { value: "deal", label: "Deals" },
          ]}
        />
      </div>
      {fields.length === 0 ? (
        <EmptyState
          icon={<TextCursorInput className="size-5" />}
          title={`No custom fields for ${words.many}`}
        >
          {admin
            ? "Add a field for the data that your team tracks, for example a lead source or a contract date."
            : "An admin can add fields for the data that your team tracks."}
        </EmptyState>
      ) : (
        <ul
          aria-label={`Custom fields for ${words.many}`}
          className="divide-y divide-line rounded-lg border border-line bg-surface"
        >
          {[...active, ...archived].map((field, index) => {
            const off = field.archivedAt !== null;
            return (
              <li key={field.id} className="flex min-h-12 items-center gap-2 px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span className={off ? "truncate text-muted" : "truncate"}>{field.label}</span>
                    {off && <Badge>Archived</Badge>}
                  </div>
                  <div className="truncate text-sm text-muted">{describe(field)}</div>
                </div>
                {admin && !off && (
                  <>
                    <IconButton
                      label={`Move ${field.label} up`}
                      disabled={index === 0 || update.isPending}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </IconButton>
                    <IconButton
                      label={`Move ${field.label} down`}
                      disabled={index === active.length - 1 || update.isPending}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </IconButton>
                  </>
                )}
                {admin && (
                  <Menu
                    trigger={
                      <IconButton label={`Actions for ${field.label}`}>
                        <MoreHorizontal className="size-4" />
                      </IconButton>
                    }
                    items={[
                      ...(off ? [] : [{ label: "Edit…", onSelect: () => setDialog(field) }]),
                      {
                        label: off ? "Restore" : "Archive",
                        onSelect: () => update.mutate({ id: field.id, archived: !off }),
                      },
                      "separator" as const,
                      { label: "Delete…", danger: true, onSelect: () => setRemoving(field) },
                    ]}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {dialog && (
        <FieldDialog
          entity={entity}
          field={dialog === "new" ? null : dialog}
          onClose={() => setDialog(null)}
        />
      )}
      <Confirm
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Delete the field ${removing?.label ?? ""}?`}
        confirmLabel="Delete"
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
          setRemoving(null);
        }}
      >
        The values of this field do not show again. You cannot undo this. To hide the field and keep its
        values, archive it.
      </Confirm>
    </>
  );
}
