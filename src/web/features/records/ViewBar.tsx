import { Columns3, MoreHorizontal, RotateCcw, Save, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Entity } from "../../../shared/config";
import type { SavedView, ViewConfig } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Button, IconButton } from "../../components/Button";
import { Field, Input } from "../../components/Form";
import { Confirm, Dialog, DialogActions, Menu } from "../../components/Overlay";
import { MultiPickList, PickerPopover } from "../../components/Pickers";
import { errorText, toast } from "../../components/Toast";
import { cn } from "../../lib/cn";
import { ENTITY_WORDS } from "../../lib/records";
import { useCreateView, useDeleteView, useUpdateView } from "../../lib/workspace";
import { columnChoices } from "./fields";

/** The button that opens the column list. The name column always shows. */
export function ColumnsButton({
  entity,
  columns,
  onChange,
}: {
  entity: Entity;
  columns: string[];
  onChange: (keys: string[]) => void;
}) {
  const boot = useBoot();
  const [open, setOpen] = useState(false);
  const choices = columnChoices(entity, boot);
  return (
    <PickerPopover
      open={open}
      onOpenChange={setOpen}
      width={240}
      align="end"
      trigger
      anchor={
        <Button variant="ghost" size="sm" icon={<Columns3 className="size-3.5" />} className="max-md:hidden">
          Columns
        </Button>
      }
    >
      <MultiPickList
        options={choices.map((field) => ({ id: field.key, label: field.label }))}
        selected={columns}
        // The columns keep the order of the fields, not the order of the clicks.
        onChange={(keys) => {
          // The list keeps one column at least.
          if (keys.length > 0)
            onChange(choices.map((field) => field.key).filter((key) => keys.includes(key)));
        }}
        placeholder="Find a column…"
        empty="This list has no more columns."
      />
    </PickerPopover>
  );
}

function ViewDialog({
  entity,
  rename,
  config,
  onClose,
  onCreated,
}: {
  entity: Entity;
  /** The view to rename. Without it, the dialog saves a new view. */
  rename?: SavedView;
  config: ViewConfig;
  onClose: () => void;
  onCreated: (view: SavedView) => void;
}) {
  const [name, setName] = useState(rename?.name ?? "");
  const [shared, setShared] = useState(false);
  const create = useCreateView();
  const update = useUpdateView();
  const busy = create.isPending || update.isPending;
  const error = create.error ?? update.error;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={rename ? "Rename the view" : "Save as a new view"}
      description={
        rename ? undefined : "A view keeps the filter, the order and the columns that the list has now."
      }
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const clean = name.trim();
          if (rename) {
            update.mutate({ id: rename.id, name: clean }, { onSuccess: onClose });
          } else {
            create.mutate(
              { entity, name: clean, shared, config },
              {
                onSuccess: (view) => {
                  toast.info(`Saved the view ${view.name}`);
                  onCreated(view);
                },
              },
            );
          }
        }}
      >
        <Field label="Name">
          {(props) => (
            <Input
              {...props}
              autoFocus
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        {!rename && (
          <label className="flex items-center gap-2 text-sm max-md:min-h-10">
            <input
              type="checkbox"
              checked={shared}
              onChange={(event) => setShared(event.target.checked)}
              className="size-3.5 accent-[var(--accent)]"
            />
            Share with the team
          </label>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            {errorText(error)}
          </p>
        )}
        <DialogActions>
          <Button type="submit" variant="primary" disabled={busy || name.trim() === ""}>
            {rename ? "Rename" : "Save view"}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const tabClass = (active: boolean) =>
  cn(
    "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm font-medium whitespace-nowrap max-md:h-10 max-md:px-2.5",
    active ? "bg-fill-strong text-fg" : "text-muted hover:bg-fill hover:text-fg",
  );

/**
 * The row under the title of a list: the saved views on the left, the controls of the list on the right.
 * A change to the filter, the order or the columns makes the list "changed" until the user saves or resets.
 */
export function ViewBar({
  entity,
  current,
  changed,
  config,
  onPick,
  onReset,
  children,
}: {
  entity: Entity;
  current: SavedView | undefined;
  changed: boolean;
  /** What the list shows now. A new view stores this. */
  config: ViewConfig;
  onPick: (id: string | undefined) => void;
  onReset: () => void;
  children: ReactNode;
}) {
  const boot = useBoot();
  const words = ENTITY_WORDS[entity];
  const views = boot.views.filter((view) => view.entity === entity);
  const [dialog, setDialog] = useState<"new" | "rename" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const update = useUpdateView();
  const remove = useDeleteView();
  const mine = current !== undefined && (current.ownerId === boot.user.id || boot.isAdmin);
  const saveButton = (
    <Button variant="primary" size="sm" icon={<Save className="size-3.5" />}>
      <span className="max-md:sr-only">Save</span>
    </Button>
  );

  return (
    <div className="flex items-center gap-1 px-2 pb-1.5 md:px-3">
      <div
        role="group"
        aria-label="Views"
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scroll-none"
      >
        <button
          type="button"
          aria-pressed={!current}
          onClick={() => onPick(undefined)}
          className={tabClass(!current)}
        >
          All {words.many}
        </button>
        {views.map((view) => {
          const owner = boot.userById(view.ownerId)?.name ?? "a former member";
          return (
            <button
              key={view.id}
              type="button"
              aria-pressed={view.id === current?.id}
              title={view.shared ? `Shared by ${owner}` : "Only you see this view"}
              onClick={() => onPick(view.id)}
              className={tabClass(view.id === current?.id)}
            >
              {view.name}
              {view.shared && (
                <>
                  <Users aria-hidden className="size-3 text-subtle" />
                  <span className="sr-only">, shared</span>
                </>
              )}
            </button>
          );
        })}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {changed && (
          <IconButton label="Reset the list to the view" onClick={onReset}>
            <RotateCcw className="size-3.5" />
          </IconButton>
        )}
        {changed &&
          boot.canWrite &&
          (current && mine ? (
            <Menu
              trigger={saveButton}
              items={[
                {
                  label: `Save changes to “${current.name}”`,
                  onSelect: () =>
                    update.mutate(
                      { id: current.id, config },
                      {
                        onSuccess: (view) => {
                          toast.info(`Saved the view ${view.name}`);
                          onPick(view.id);
                        },
                      },
                    ),
                },
                { label: "Save as a new view…", onSelect: () => setDialog("new") },
              ]}
            />
          ) : (
            <Button
              variant="primary"
              size="sm"
              icon={<Save className="size-3.5" />}
              onClick={() => setDialog("new")}
            >
              <span className="max-md:sr-only">Save view</span>
            </Button>
          ))}
        {children}
        {current && mine && boot.canWrite && (
          <Menu
            trigger={
              <IconButton label={`Actions for the view ${current.name}`}>
                <MoreHorizontal className="size-4" />
              </IconButton>
            }
            items={[
              { label: "Rename…", onSelect: () => setDialog("rename") },
              {
                label: current.shared ? "Stop sharing" : "Share with the team",
                onSelect: () => update.mutate({ id: current.id, shared: !current.shared }),
              },
              "separator",
              { label: "Delete the view", danger: true, onSelect: () => setConfirm(true) },
            ]}
          />
        )}
      </div>

      {dialog && (
        <ViewDialog
          entity={entity}
          rename={dialog === "rename" ? current : undefined}
          config={config}
          onClose={() => setDialog(null)}
          onCreated={(view) => {
            setDialog(null);
            onPick(view.id);
          }}
        />
      )}
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete the view ${current?.name ?? ""}?`}
        confirmLabel="Delete"
        onConfirm={() => {
          if (!current) return;
          remove.mutate(current.id, { onSuccess: () => onPick(undefined) });
        }}
      >
        {current?.shared
          ? "The view goes away for all members. The records stay."
          : "The records stay. You cannot undo this."}
      </Confirm>
    </div>
  );
}
