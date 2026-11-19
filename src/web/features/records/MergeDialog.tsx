import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MERGE_FIELDS, type Entity } from "../../../shared/config";
import type { AnyRecord } from "../../../shared/types";
import { useBoot, type Boot } from "../../app/session";
import { Button } from "../../components/Button";
import { Dialog, DialogActions } from "../../components/Overlay";
import { RecordPickerList } from "../../components/Pickers";
import { Spinner } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { apiPost } from "../../lib/api";
import { cn } from "../../lib/cn";
import { cellText } from "../../lib/csv";
import { formatMoney } from "../../lib/format";
import { ENTITY_WORDS, keys, useRecord } from "../../lib/records";
import { fieldsFor, type FieldModel } from "./fields";

function valueText(field: FieldModel, record: AnyRecord, boot: Boot): string {
  const value = field.get(record);
  if (field.kind === "user") return boot.userById(value as string | null)?.name ?? "";
  if (field.kind === "money" && typeof value === "number") return formatMoney(value, boot.workspace.currency);
  return cellText(field, record, boot);
}

/**
 * Merges a duplicate into the open record. The open record stays. The user selects the duplicate and,
 * for each field where the two records disagree, the value to keep.
 */
export function MergeDialog({
  entity,
  record,
  open,
  onOpenChange,
}: {
  entity: Entity;
  record: AnyRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [otherId, setOtherId] = useState<string | null>(null);
  const close = (next: boolean) => {
    if (!next) setOtherId(null);
    onOpenChange(next);
  };
  const words = ENTITY_WORDS[entity];
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      wide={otherId !== null}
      title={`Merge ${record.name} with a duplicate`}
      description={
        otherId === null
          ? `Find the other ${words.one}. ${record.name} stays. The other ${words.one} goes into it.`
          : undefined
      }
    >
      {otherId === null ? (
        <div className="-mx-2 mt-1 rounded-md border border-line">
          <RecordPickerList
            entity={entity}
            exclude={[record.id]}
            // A duplicate has the same name most of the time.
            initialText={record.name}
            onPick={(picked) => setOtherId(picked?.id ?? null)}
          />
        </div>
      ) : (
        <MergeForm
          entity={entity}
          keep={record}
          otherId={otherId}
          onBack={() => setOtherId(null)}
          onDone={() => close(false)}
        />
      )}
    </Dialog>
  );
}

function MergeForm({
  entity,
  keep,
  otherId,
  onBack,
  onDone,
}: {
  entity: Entity;
  keep: AnyRecord;
  otherId: string;
  onBack: () => void;
  onDone: () => void;
}) {
  const boot = useBoot();
  const client = useQueryClient();
  const words = ENTITY_WORDS[entity];
  const other = useRecord(entity, otherId);
  const [take, setTake] = useState<ReadonlySet<string>>(new Set());
  const merge = useMutation({
    mutationFn: () =>
      apiPost<{ name: string; removed: { name: string } }>("/merge", {
        entity,
        keepId: keep.id,
        removeId: otherId,
        take: [...take],
      }),
    onSuccess: (result) => {
      toast.info(`Merged ${result.removed.name} into ${result.name}`);
      client.removeQueries({ queryKey: keys.record(entity, otherId) });
      void client.invalidateQueries({ queryKey: keys.record(entity, keep.id) });
      void client.invalidateQueries({ queryKey: keys.timeline(entity, keep.id) });
      void client.invalidateQueries({ queryKey: ["list"] });
      void client.invalidateQueries({ queryKey: ["record"] });
      void client.invalidateQueries({ queryKey: keys.boards() });
      void client.invalidateQueries({ queryKey: keys.tasks() });
      // The search results and the pickers can still hold the removed record.
      void client.invalidateQueries({ queryKey: ["search"] });
      void client.invalidateQueries({ queryKey: ["picker"] });
      onDone();
    },
  });

  const removed = other.data;
  if (!removed || removed.id !== otherId) {
    return other.isError ? (
      <p role="alert" className="py-4 text-sm text-danger">
        {errorText(other.error)}
      </p>
    ) : (
      <p className="flex items-center gap-2 py-4 text-sm text-muted">
        <Spinner className="size-3.5" /> Loading…
      </p>
    );
  }

  const fields = fieldsFor(entity, boot).filter(
    (field) =>
      field.show !== "detail" &&
      (MERGE_FIELDS[entity].includes(field.key) || field.key.startsWith("custom.")),
  );
  const rows = fields.flatMap((field) => {
    const mine = valueText(field, keep, boot);
    const theirs = valueText(field, removed, boot);
    if (theirs === "" || mine === theirs) return [];
    return [{ field, mine, theirs }];
  });
  const conflicts = rows.filter((row) => row.mine !== "");
  const added = rows.filter((row) => row.mine === "");
  const choice =
    "flex min-w-0 cursor-pointer items-start gap-2 rounded-md border px-2.5 py-1.5 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent";

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        merge.mutate();
      }}
      className="space-y-4"
    >
      {conflicts.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm text-muted">
            The two records have different values. Select the value to keep.
          </p>
          {conflicts.map(({ field, mine, theirs }) => (
            <fieldset key={field.key} className="min-w-0">
              <legend className="mb-1 text-xs font-medium text-muted">{field.label}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    [false, mine],
                    [true, theirs],
                  ] as const
                ).map(([fromOther, value]) => {
                  const on = take.has(field.key) === fromOther;
                  return (
                    <label
                      key={String(fromOther)}
                      className={cn(choice, on ? "border-accent bg-accent-soft" : "border-line-strong")}
                    >
                      <input
                        type="radio"
                        name={`merge-${field.key}`}
                        className="mt-0.5 accent-(--accent)"
                        checked={on}
                        onChange={() => {
                          const next = new Set(take);
                          if (fromOther) next.add(field.key);
                          else next.delete(field.key);
                          setTake(next);
                        }}
                      />
                      <span className="min-w-0">
                        <span className="block break-words">{value}</span>
                        <span className="block text-xs text-muted">
                          {fromOther ? "From the duplicate" : `From this ${words.one}`}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </div>
      )}
      {added.length > 0 && (
        <div>
          <p className="text-sm text-muted">
            {keep.name} gets {added.length === 1 ? "this value" : "these values"} from the duplicate:
          </p>
          <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {added.map(({ field, theirs }) => (
              <div key={field.key} className="contents">
                <dt className="text-muted">{field.label}</dt>
                <dd className="min-w-0 break-words">{theirs}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <p className="rounded-md bg-fill px-3 py-2 text-sm text-muted">
        The timeline, the tasks, the tags and the links of{" "}
        <span className="font-medium text-fg">{removed.name}</span> move to{" "}
        <span className="font-medium text-fg">{keep.name}</span>. Then the app deletes {removed.name}.{" "}
        {entity === "person" && "Its email address stays known, so later mail finds the merged person. "}
        You cannot undo a merge.
      </p>
      {merge.isError && (
        <p role="alert" className="text-sm text-danger">
          {errorText(merge.error)}
        </p>
      )}
      <DialogActions>
        <Button type="submit" variant="danger" disabled={merge.isPending}>
          Merge the two {words.many}
        </Button>
        <Button onClick={onBack} disabled={merge.isPending}>
          Select another {words.one}
        </Button>
      </DialogActions>
    </form>
  );
}
