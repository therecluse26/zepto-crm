import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { MAX_STAGES_PER_PIPELINE } from "../../../shared/config";
import type { Pipeline } from "../../../shared/types";
import { BOOT_KEY, useBoot } from "../../app/session";
import { Badge } from "../../components/Bits";
import { Button, IconButton } from "../../components/Button";
import { Field, Input, NativeSelect, Textarea } from "../../components/Form";
import { Dialog, DialogActions, Menu } from "../../components/Overlay";
import { errorText, toast } from "../../components/Toast";
import { ApiError, apiDelete, apiPatch, apiPost } from "../../lib/api";
import { keys } from "../../lib/records";
import { SettingsIntro } from "./SettingsLayout";

interface DraftStage {
  /** The ID of a saved stage. A new stage has none. */
  id?: string;
  /** A stable key for the list. */
  key: string;
  name: string;
}

let nextKey = 1;
const toDraft = (pipeline: Pipeline): DraftStage[] =>
  pipeline.stages.map((stage) => ({ id: stage.id, key: stage.id, name: stage.name }));

function usePipelineMutation<T>(run: (input: T) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: BOOT_KEY });
      void client.invalidateQueries({ queryKey: keys.boards() });
      void client.invalidateQueries({ queryKey: keys.lists("deal") });
    },
  });
}

function PipelineCard({ pipeline, only }: { pipeline: Pipeline; only: boolean }) {
  const boot = useBoot();
  const admin = boot.isAdmin;
  const [name, setName] = useState(pipeline.name);
  const [stages, setStages] = useState(() => toDraft(pipeline));
  const [added, setAdded] = useState("");
  const [moves, setMoves] = useState<Record<string, string>>({});
  /** The removed stage that has deals. The user must choose where the deals go. */
  const [ask, setAsk] = useState<{ stageId: string; target: string } | null>(null);
  const archived = pipeline.archivedAt !== null;

  const saved = toDraft(pipeline);
  const dirty =
    name.trim() !== pipeline.name ||
    stages.length !== saved.length ||
    stages.some((stage, index) => stage.id !== saved[index]?.id || stage.name.trim() !== saved[index]?.name);
  const valid = name.trim() !== "" && stages.length > 0 && stages.every((stage) => stage.name.trim() !== "");
  const kept = stages.filter((stage) => stage.id !== undefined);

  const save = usePipelineMutation((moveDealsTo: Record<string, string>) =>
    apiPatch<Pipeline>(`/pipelines/${pipeline.id}`, {
      name: name.trim(),
      stages: stages.map((stage) => ({ id: stage.id, name: stage.name.trim() })),
      moveDealsTo,
    }),
  );
  const change = usePipelineMutation((patch: { archived: boolean }) =>
    apiPatch(`/pipelines/${pipeline.id}`, patch),
  );
  const remove = usePipelineMutation(() => apiDelete(`/pipelines/${pipeline.id}`));
  const fail = (error: unknown) => toast.error(errorText(error));

  const submit = (moveDealsTo = moves) =>
    save.mutate(moveDealsTo, {
      onSuccess: () => {
        setMoves({});
        toast.info(`Saved the pipeline ${name.trim()}`);
      },
      onError: (error) => {
        const stageId =
          error instanceof ApiError && error.code === "conflict"
            ? (error.details as { stageId?: string } | undefined)?.stageId
            : undefined;
        if (stageId && kept[0]?.id) setAsk({ stageId, target: kept[0].id });
        else fail(error);
      },
    });
  // The server sends the saved pipeline again. Take the new stage IDs from it.
  const [seen, setSeen] = useState(pipeline);
  if (pipeline !== seen) {
    setSeen(pipeline);
    setName(pipeline.name);
    setStages(toDraft(pipeline));
  }

  const move = (index: number, delta: number) =>
    setStages((current) => {
      const next = [...current];
      const [stage] = next.splice(index, 1);
      if (stage) next.splice(index + delta, 0, stage);
      return next;
    });
  const add = () => {
    const text = added.trim();
    if (text === "" || stages.length >= MAX_STAGES_PER_PIPELINE) return;
    setStages((current) => [...current, { key: `new-${nextKey++}`, name: text }]);
    setAdded("");
  };
  const asked = pipeline.stages.find((stage) => stage.id === ask?.stageId);

  return (
    <li className="rounded-lg border border-line bg-surface">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
        <Input
          aria-label="Name of the pipeline"
          value={name}
          maxLength={60}
          disabled={!admin || archived}
          onChange={(event) => setName(event.target.value)}
          className="max-w-64 border-transparent bg-transparent font-semibold hover:border-line-strong"
        />
        {archived && <Badge>Archived</Badge>}
        <div className="ml-auto flex items-center gap-1.5">
          {admin && dirty && !archived && (
            <>
              <Button
                size="sm"
                onClick={() => {
                  setName(pipeline.name);
                  setStages(toDraft(pipeline));
                  setMoves({});
                }}
              >
                Discard
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!valid || save.isPending}
                onClick={() => submit()}
              >
                Save
              </Button>
            </>
          )}
          {admin && (
            <Menu
              trigger={
                <IconButton label={`Actions for the pipeline ${pipeline.name}`}>
                  <MoreHorizontal className="size-4" />
                </IconButton>
              }
              items={[
                archived
                  ? {
                      label: "Restore",
                      onSelect: () => change.mutate({ archived: false }, { onError: fail }),
                    }
                  : {
                      label: "Archive",
                      disabled: only,
                      onSelect: () => change.mutate({ archived: true }, { onError: fail }),
                    },
                {
                  label: "Delete",
                  icon: <Trash2 className="size-3.5" />,
                  danger: true,
                  disabled: only && !archived,
                  onSelect: () => remove.mutate(undefined, { onError: fail }),
                },
              ]}
            />
          )}
        </div>
      </div>

      {!archived && (
        <div className="px-3 py-2.5">
          <ol aria-label={`Stages of ${pipeline.name}`} className="space-y-1.5">
            {stages.map((stage, index) => (
              <li key={stage.key} className="flex items-center gap-1.5">
                <span aria-hidden className="w-5 shrink-0 text-right text-xs text-subtle tabular">
                  {index + 1}
                </span>
                <Input
                  aria-label={`Name of stage ${index + 1}`}
                  value={stage.name}
                  maxLength={60}
                  disabled={!admin}
                  onChange={(event) =>
                    setStages((current) =>
                      current.map((other) =>
                        other.key === stage.key ? { ...other, name: event.target.value } : other,
                      ),
                    )
                  }
                  className="min-w-0 flex-1"
                />
                {admin && (
                  <>
                    <IconButton
                      label={`Move ${stage.name} up`}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </IconButton>
                    <IconButton
                      label={`Move ${stage.name} down`}
                      disabled={index === stages.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </IconButton>
                    <IconButton
                      label={`Remove ${stage.name}`}
                      disabled={stages.length === 1}
                      onClick={() =>
                        setStages((current) => current.filter((other) => other.key !== stage.key))
                      }
                    >
                      <Trash2 className="size-4" />
                    </IconButton>
                  </>
                )}
              </li>
            ))}
          </ol>
          {admin && stages.length < MAX_STAGES_PER_PIPELINE && (
            <form
              className="mt-1.5 flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                add();
              }}
            >
              {/* The room of the stage number, so that this input starts where the stage names start. */}
              <span aria-hidden className="w-5 shrink-0" />
              <Input
                aria-label="Name of a new stage"
                placeholder="Add a stage…"
                value={added}
                maxLength={60}
                onChange={(event) => setAdded(event.target.value)}
                className="min-w-0 flex-1"
              />
              <Button type="submit" disabled={added.trim() === ""}>
                Add
              </Button>
            </form>
          )}
        </div>
      )}

      <Dialog
        open={ask !== null}
        onOpenChange={(open) => !open && setAsk(null)}
        title={`The stage “${asked?.name ?? ""}” has deals`}
        description="Choose the stage that gets these deals. Then the stage is removed."
      >
        <Field label="Move the deals to">
          {(props) => (
            <NativeSelect
              {...props}
              value={ask?.target ?? ""}
              onChange={(event) =>
                setAsk((current) => (current ? { ...current, target: event.target.value } : current))
              }
            >
              {kept.map((stage) => (
                <option key={stage.key} value={stage.id}>
                  {stage.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <DialogActions>
          <Button
            variant="primary"
            onClick={() => {
              if (!ask) return;
              const next = { ...moves, [ask.stageId]: ask.target };
              setMoves(next);
              setAsk(null);
              submit(next);
            }}
          >
            Move the deals and save
          </Button>
          <Button onClick={() => setAsk(null)}>Cancel</Button>
        </DialogActions>
      </Dialog>
    </li>
  );
}

function NewPipeline({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [name, setName] = useState("");
  const [stages, setStages] = useState("Lead\nQualified\nProposal\nNegotiation");
  const names = stages.split("\n").map((line) => line.trim()).filter(Boolean); // prettier-ignore
  const create = usePipelineMutation(() =>
    apiPost<Pipeline>("/pipelines", { name: name.trim(), stages: names.map((stage) => ({ name: stage })) }),
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New pipeline">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate(undefined, {
            onSuccess: () => {
              onOpenChange(false);
              setName("");
              toast.info(`Created the pipeline ${name.trim()}`);
            },
          });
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
        <Field label="Stages" hint="One stage on each line, in the order of the sales process.">
          {(props) => (
            <Textarea {...props} rows={5} value={stages} onChange={(e) => setStages(e.target.value)} />
          )}
        </Field>
        {create.isError && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            {errorText(create.error)}
          </p>
        )}
        <DialogActions>
          <Button
            type="submit"
            variant="primary"
            disabled={
              create.isPending ||
              name.trim() === "" ||
              names.length === 0 ||
              names.length > MAX_STAGES_PER_PIPELINE
            }
          >
            Create pipeline
          </Button>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function PipelinesSettings() {
  const boot = useBoot();
  const [creating, setCreating] = useState(false);
  const active = boot.activePipelines.length;
  return (
    <>
      <SettingsIntro
        title="Pipelines"
        action={
          boot.isAdmin && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              New pipeline
            </Button>
          )
        }
      >
        A pipeline is one sales process. Its stages are the columns of the deal board. Won and lost are
        outcomes of a deal, not stages.{!boot.isAdmin && " Only an admin can change pipelines."}
      </SettingsIntro>
      {boot.pipelines.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-sm text-muted">
          No pipeline yet.{" "}
          {boot.isAdmin ? "Add a pipeline to start with deals." : "Ask an admin to add a pipeline."}
        </p>
      ) : (
        <ul className="space-y-4">
          {boot.pipelines.map((pipeline) => (
            <PipelineCard
              key={pipeline.id}
              pipeline={pipeline}
              only={active <= 1 && pipeline.archivedAt === null}
            />
          ))}
        </ul>
      )}
      <NewPipeline open={creating} onOpenChange={setCreating} />
    </>
  );
}
