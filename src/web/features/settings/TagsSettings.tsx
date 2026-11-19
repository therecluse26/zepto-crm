import { Plus, Tags } from "lucide-react";
import { useState } from "react";
import { MAX_TAGS } from "../../../shared/config";
import { TAG_COLORS, type Tag, type TagColor } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { TagChip } from "../../components/Bits";
import { Button } from "../../components/Button";
import { Field, Input } from "../../components/Form";
import { Confirm, Dialog, DialogActions } from "../../components/Overlay";
import { EmptyState } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { cn } from "../../lib/cn";
import { useCreateTag, useDeleteTag, useUpdateTag } from "../../lib/workspace";
import { SettingsIntro } from "./SettingsLayout";

const COLOR_NAMES: Record<TagColor, string> = {
  gray: "Gray",
  red: "Red",
  amber: "Amber",
  green: "Green",
  blue: "Blue",
  violet: "Violet",
  pink: "Pink",
};

function TagDialog({ tag, onClose }: { tag: Tag | null; onClose: () => void }) {
  const [name, setName] = useState(tag?.name ?? "");
  const [color, setColor] = useState<TagColor>(tag?.color ?? "gray");
  const create = useCreateTag();
  const update = useUpdateTag();
  const error = create.error ?? update.error;
  const clean = name.trim();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={tag ? "Edit the tag" : "New tag"}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (tag) update.mutate({ id: tag.id, name: clean, color }, { onSuccess: onClose });
          else {
            create.mutate(
              { name: clean, color },
              {
                onSuccess: () => {
                  toast.info(`Created the tag ${clean}`);
                  onClose();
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
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-muted">Colour</legend>
          <div className="flex flex-wrap gap-2">
            {TAG_COLORS.map((option) => (
              <label
                key={option}
                title={COLOR_NAMES[option]}
                className={cn(
                  "flex size-7 cursor-pointer items-center justify-center rounded-full border-2 max-md:size-10",
                  "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
                  color === option ? "border-fg" : "border-transparent",
                )}
              >
                <input
                  type="radio"
                  name="tag-color"
                  value={option}
                  checked={color === option}
                  onChange={() => setColor(option)}
                  className="sr-only"
                />
                <span
                  aria-hidden
                  className="size-4 rounded-full max-md:size-6"
                  style={{ background: `var(--tag-${option})` }}
                />
                <span className="sr-only">{COLOR_NAMES[option]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <div className="mb-1.5 text-xs font-medium text-muted">Preview</div>
          <TagChip tag={{ name: clean || "Tag", color }} />
        </div>
        {error && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            {errorText(error)}
          </p>
        )}
        <DialogActions>
          <Button
            type="submit"
            variant="primary"
            disabled={create.isPending || update.isPending || clean === ""}
          >
            {tag ? "Save" : "Create tag"}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function TagsSettings() {
  const boot = useBoot();
  const [dialog, setDialog] = useState<Tag | "new" | null>(null);
  const [removing, setRemoving] = useState<Tag | null>(null);
  const remove = useDeleteTag();
  return (
    <>
      <SettingsIntro
        title="Tags"
        action={
          boot.canWrite && (
            <Button
              variant="primary"
              icon={<Plus className="size-4" />}
              disabled={boot.tags.length >= MAX_TAGS}
              onClick={() => setDialog("new")}
            >
              New tag
            </Button>
          )
        }
      >
        A tag is a label for people, companies and deals. Any member can create a tag.
        {boot.isAdmin
          ? " An admin can rename and delete tags."
          : " Only an admin can rename and delete tags."}
      </SettingsIntro>
      {boot.tags.length === 0 ? (
        <EmptyState icon={<Tags className="size-5" />} title="No tags yet">
          Create a tag here, or type a new name in the Tags field of a record.
        </EmptyState>
      ) : (
        <ul aria-label="Tags" className="divide-y divide-line rounded-lg border border-line bg-surface">
          {boot.tags.map((tag) => (
            <li key={tag.id} className="flex min-h-11 items-center gap-2 px-3 py-1.5">
              <div className="min-w-0 flex-1">
                <TagChip tag={tag} />
              </div>
              {boot.isAdmin && boot.canWrite && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Edit the tag ${tag.name}`}
                    onClick={() => setDialog(tag)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete the tag ${tag.name}`}
                    onClick={() => setRemoving(tag)}
                  >
                    Delete
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog && <TagDialog tag={dialog === "new" ? null : dialog} onClose={() => setDialog(null)} />}
      <Confirm
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Delete the tag ${removing?.name ?? ""}?`}
        confirmLabel="Delete"
        onConfirm={() => {
          if (!removing) return;
          const name = removing.name;
          remove.mutate(removing.id, {
            onSuccess: (result) =>
              toast.info(
                result.records === 1
                  ? `Deleted the tag ${name}. 1 record had it.`
                  : `Deleted the tag ${name}. ${result.records} records had it.`,
              ),
          });
          setRemoving(null);
        }}
      >
        The tag goes away from all records that have it. The records stay. You cannot undo this.
      </Confirm>
    </>
  );
}
