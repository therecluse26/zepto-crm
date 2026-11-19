import { Link } from "@tanstack/react-router";
import { Plus, RotateCcw, X } from "lucide-react";
import { useState } from "react";
import type { Deal } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Badge } from "../../components/Bits";
import { Button, IconButton } from "../../components/Button";
import { Field, Input } from "../../components/Form";
import { Dialog, DialogActions } from "../../components/Overlay";
import { PickerPopover, RecordPickerList } from "../../components/Pickers";
import { cn } from "../../lib/cn";
import { recordPath, useUpdateRecord } from "../../lib/records";
import { Section } from "../records/RecordPage";

/** The stages of the pipeline as a row of steps, and the buttons that close the deal. */
export function DealBanner({ deal }: { deal: Deal }) {
  const boot = useBoot();
  const update = useUpdateRecord("deal");
  const [losing, setLosing] = useState(false);
  const [reason, setReason] = useState("");
  const stages = boot.pipelineById(deal.pipelineId)?.stages ?? [];
  const at = stages.findIndex((stage) => stage.id === deal.stageId);
  const open = deal.status === "open";
  const canWrite = boot.canWrite;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-3 md:px-5">
      <ol
        aria-label="Stage"
        className="flex min-w-0 flex-1 gap-1 overflow-x-auto scroll-thin max-md:basis-full"
      >
        {stages.map((stage, index) => {
          const current = index === at;
          return (
            <li key={stage.id} className="min-w-0 flex-1 basis-0 max-md:min-w-fit">
              <button
                type="button"
                disabled={!canWrite || !open || current}
                aria-current={current ? "step" : undefined}
                title={open && !current ? `Move to ${stage.name}` : undefined}
                onClick={() => update.mutate({ id: deal.id, patch: { stageId: stage.id } })}
                className={cn(
                  "h-7 w-full min-w-20 truncate rounded-md px-2.5 text-sm font-medium transition-colors max-md:h-9",
                  "disabled:cursor-default",
                  !open
                    ? "bg-fill text-subtle"
                    : current
                      ? "bg-accent text-accent-fg"
                      : index < at
                        ? "bg-accent-soft text-accent-text hover:bg-fill-strong"
                        : "bg-fill text-muted hover:bg-fill-strong hover:text-fg",
                )}
              >
                {stage.name}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="flex shrink-0 items-center gap-1.5">
        {open ? (
          canWrite && (
            <>
              <Button
                size="sm"
                onClick={() =>
                  update.mutate({
                    id: deal.id,
                    patch: { status: "won" },
                    optimistic: { status: "won", closedAt: Date.now() },
                  })
                }
              >
                <span aria-hidden className="size-2 rounded-full bg-success" />
                Won
              </Button>
              <Button size="sm" onClick={() => setLosing(true)}>
                <span aria-hidden className="size-2 rounded-full bg-danger" />
                Lost
              </Button>
            </>
          )
        ) : (
          <>
            <Badge tone={deal.status === "won" ? "success" : "danger"}>
              {deal.status === "won" ? "Won" : "Lost"}
            </Badge>
            {deal.outcomeReason && (
              <span className="max-w-60 truncate text-sm text-muted">{deal.outcomeReason}</span>
            )}
            {canWrite && (
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="size-3.5" />}
                onClick={() =>
                  update.mutate({
                    id: deal.id,
                    patch: { status: "open" },
                    optimistic: { status: "open", closedAt: null, outcomeReason: null },
                  })
                }
              >
                Open again
              </Button>
            )}
          </>
        )}
      </div>

      <Dialog open={losing} onOpenChange={setLosing} title="Mark the deal as lost">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const text = reason.trim();
            update.mutate({
              id: deal.id,
              patch: { status: "lost", outcomeReason: text === "" ? null : text },
              optimistic: { status: "lost", outcomeReason: text === "" ? null : text, closedAt: Date.now() },
            });
            setLosing(false);
            setReason("");
          }}
        >
          <Field label="Reason (optional)" hint="The reason shows on the deal and in the timeline.">
            {(props) => (
              <Input
                {...props}
                autoFocus
                value={reason}
                maxLength={500}
                placeholder="For example: no budget this year"
                onChange={(event) => setReason(event.target.value)}
              />
            )}
          </Field>
          <DialogActions>
            <Button type="submit" variant="primary">
              Mark as lost
            </Button>
            <Button onClick={() => setLosing(false)}>Cancel</Button>
          </DialogActions>
        </form>
      </Dialog>
    </div>
  );
}

/** The people of a deal. */
export function DealPeople({ deal }: { deal: Deal }) {
  const boot = useBoot();
  const update = useUpdateRecord("deal");
  const [adding, setAdding] = useState(false);
  const people = deal.people ?? [];
  const save = (next: { id: string; name: string }[]) =>
    update.mutate({ id: deal.id, patch: { personIds: next.map((p) => p.id) }, optimistic: { people: next } });
  return (
    <Section
      title="People"
      count={people.length}
      action={
        boot.canWrite && (
          <PickerPopover
            open={adding}
            onOpenChange={setAdding}
            anchor={
              <IconButton
                label="Add a person to the deal"
                onClick={() => setAdding(true)}
                className="size-6 max-md:size-9"
              >
                <Plus className="size-4" />
              </IconButton>
            }
          >
            <RecordPickerList
              entity="person"
              exclude={people.map((p) => p.id)}
              onPick={(picked) => {
                setAdding(false);
                if (picked) save([...people, picked]);
              }}
            />
          </PickerPopover>
        )
      }
    >
      {people.length === 0 ? (
        <p className="text-sm text-subtle">No people on this deal.</p>
      ) : (
        <ul className="-mx-2">
          {people.map((person) => (
            <li
              key={person.id}
              className="group flex min-h-9 items-center rounded-md pr-1 hover:bg-fill max-md:min-h-11"
            >
              <Link
                to={recordPath("person", person.id)}
                className="min-w-0 flex-1 truncate px-2 py-1.5 text-sm font-medium"
              >
                {person.name}
              </Link>
              {boot.canWrite && (
                <IconButton
                  label={`Remove ${person.name} from the deal`}
                  onClick={() => save(people.filter((other) => other.id !== person.id))}
                  className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:size-9 max-md:opacity-100"
                >
                  <X className="size-3.5" />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
