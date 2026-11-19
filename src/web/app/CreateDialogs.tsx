import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import type { Entity } from "../../shared/config";
import { uuidv7 } from "../../shared/id";
import { Button } from "../components/Button";
import { Field, Input, NativeSelect } from "../components/Form";
import { Dialog, DialogActions } from "../components/Overlay";
import { RecordSelect, type Picked } from "../components/Pickers";
import { errorText, toast } from "../components/Toast";
import { useCreateTask } from "../features/tasks/tasks";
import { ApiError } from "../lib/api";
import { parseMoney } from "../lib/format";
import { ENTITY_WORDS, recordPath, useCreateRecord } from "../lib/records";
import { useBoot } from "./session";
import { closeCreate, useUi, type CreateTarget } from "./ui-store";

type Defaults = Record<string, unknown>;

/** The common part of each create form: error line, buttons, and the message after success. */
function useCreateForm(entity: Entity) {
  const navigate = useNavigate();
  const create = useCreateRecord(entity);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const submit = (input: Record<string, unknown>) => {
    setError(null);
    create.mutate(input, {
      onSuccess: (record) => {
        closeCreate();
        toast.info(`Created ${record.name}`, {
          label: "Open",
          run: () => void navigate({ to: recordPath(entity, record.id) }),
        });
      },
      onError: (failure) => setError(failure),
    });
  };
  return { submit, error, pending: create.isPending, navigate };
}

function FormShell({
  onSubmit,
  error,
  pending,
  label,
  children,
}: {
  onSubmit: () => void;
  error: Error | null;
  pending: boolean;
  label: string;
  children: ReactNode;
}) {
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
      {error && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {errorText(error)}
        </p>
      )}
      <DialogActions>
        <Button type="submit" variant="primary" disabled={pending}>
          {label}
        </Button>
        <Button onClick={closeCreate}>Cancel</Button>
      </DialogActions>
    </form>
  );
}

function PersonForm({ defaults }: { defaults: Defaults }) {
  const form = useCreateForm("person");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState<Picked | null>((defaults.company as Picked | undefined) ?? null);
  const conflict = form.error instanceof ApiError && form.error.code === "conflict" ? form.error : null;
  const existingId = (conflict?.details as { existingId?: string } | undefined)?.existingId;
  const empty = firstName.trim() === "" && lastName.trim() === "" && email.trim() === "";
  return (
    <FormShell
      label="Create person"
      pending={form.pending || empty}
      error={conflict ? null : form.error}
      onSubmit={() =>
        form.submit({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: email.trim() === "" ? null : email.trim(),
          title: title.trim() === "" ? null : title.trim(),
          companyId: company?.id ?? null,
        })
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="First name">
          {(props) => (
            <Input
              {...props}
              autoFocus
              value={firstName}
              maxLength={100}
              onChange={(e) => setFirstName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Last name">
          {(props) => (
            <Input
              {...props}
              value={lastName}
              maxLength={100}
              onChange={(e) => setLastName(e.target.value)}
            />
          )}
        </Field>
      </div>
      <Field label="Email" error={conflict ? "A person with this email exists already." : null}>
        {(props) => (
          <Input
            {...props}
            type="email"
            value={email}
            maxLength={254}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
      </Field>
      {existingId && (
        <button
          type="button"
          className="text-sm font-medium text-accent-text hover:underline"
          onClick={() => {
            closeCreate();
            void form.navigate({ to: recordPath("person", existingId) });
          }}
        >
          Open the existing person
        </button>
      )}
      <Field label="Company">
        {(props) => (
          <RecordSelect id={props.id} entity="company" value={company} onChange={setCompany} allowCreate />
        )}
      </Field>
      <Field label="Job title">
        {(props) => (
          <Input {...props} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />
        )}
      </Field>
    </FormShell>
  );
}

function CompanyForm() {
  const form = useCreateForm("company");
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  return (
    <FormShell
      label="Create company"
      pending={form.pending || name.trim() === ""}
      error={form.error}
      onSubmit={() => form.submit({ name: name.trim(), domain: domain.trim() === "" ? null : domain.trim() })}
    >
      <Field label="Name">
        {(props) => (
          <Input
            {...props}
            autoFocus
            value={name}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="Domain" hint="For example: acme.com">
        {(props) => (
          <Input {...props} value={domain} maxLength={253} onChange={(e) => setDomain(e.target.value)} />
        )}
      </Field>
    </FormShell>
  );
}

function DealForm({ defaults }: { defaults: Defaults }) {
  const boot = useBoot();
  const form = useCreateForm("deal");
  const pipelines = boot.activePipelines;
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [pipelineId, setPipelineId] = useState(
    (defaults.pipelineId as string | undefined) ?? pipelines[0]?.id ?? "",
  );
  const stages = boot.pipelineById(pipelineId)?.stages ?? [];
  const [stageId, setStageId] = useState((defaults.stageId as string | undefined) ?? "");
  const [company, setCompany] = useState<Picked | null>((defaults.company as Picked | undefined) ?? null);
  const [closeDate, setCloseDate] = useState("");
  const people = (defaults.people as Picked[] | undefined) ?? [];
  const amount = parseMoney(value, boot.workspace.currency);
  const stage = stages.find((s) => s.id === stageId) ?? stages[0];
  return (
    <FormShell
      label="Create deal"
      pending={form.pending || name.trim() === "" || amount === null || !stage}
      error={form.error}
      onSubmit={() =>
        form.submit({
          name: name.trim(),
          value: amount ?? 0,
          pipelineId,
          stageId: stage?.id,
          companyId: company?.id ?? null,
          expectedCloseDate: closeDate === "" ? null : closeDate,
          personIds: people.map((p) => p.id),
        })
      }
    >
      <Field label="Name">
        {(props) => (
          <Input
            {...props}
            autoFocus
            value={name}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field
          label={`Value (${boot.workspace.currency})`}
          error={amount === null ? "This is not an amount" : null}
        >
          {(props) => (
            <Input
              {...props}
              inputMode="decimal"
              placeholder="0"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
        <Field label="Expected close date">
          {(props) => (
            <Input {...props} type="date" value={closeDate} onChange={(e) => setCloseDate(e.target.value)} />
          )}
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {pipelines.length > 1 && (
          <Field label="Pipeline">
            {(props) => (
              <NativeSelect
                {...props}
                value={pipelineId}
                onChange={(e) => {
                  setPipelineId(e.target.value);
                  setStageId("");
                }}
              >
                {pipelines.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
        )}
        <Field label="Stage" className={pipelines.length > 1 ? undefined : "col-span-2"}>
          {(props) => (
            <NativeSelect {...props} value={stage?.id ?? ""} onChange={(e) => setStageId(e.target.value)}>
              {stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      </div>
      <Field label="Company">
        {(props) => (
          <RecordSelect id={props.id} entity="company" value={company} onChange={setCompany} allowCreate />
        )}
      </Field>
      {people.length > 0 && (
        <p className="text-sm text-muted">The deal links to {people.map((p) => p.name).join(", ")}.</p>
      )}
    </FormShell>
  );
}

function TaskForm() {
  const boot = useBoot();
  const create = useCreateTask();
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [ownerId, setOwnerId] = useState(boot.user.id);
  return (
    <FormShell
      label="Create task"
      pending={create.isPending || title.trim() === ""}
      error={null}
      onSubmit={() =>
        create.mutate(
          { id: uuidv7(), title: title.trim(), dueDate: dueDate === "" ? null : dueDate, ownerId },
          {
            onSuccess: () => {
              closeCreate();
              toast.info("Created the task");
            },
          },
        )
      }
    >
      <Field label="Title">
        {(props) => (
          <Input
            {...props}
            autoFocus
            value={title}
            maxLength={300}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Due date">
          {(props) => (
            <Input {...props} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          )}
        </Field>
        <Field label="Owner">
          {(props) => (
            <NativeSelect {...props} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              {boot.activeUsers.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      </div>
    </FormShell>
  );
}

const TITLES: Record<CreateTarget["kind"], string> = {
  person: `New ${ENTITY_WORDS.person.one}`,
  company: `New ${ENTITY_WORDS.company.one}`,
  deal: `New ${ENTITY_WORDS.deal.one}`,
  task: "New task",
};

/** The dialogs that create a person, a company, a deal or a task. Any screen can open them. */
export function CreateDialogs() {
  const target = useUi((state) => state.create);
  const [last, setLast] = useState<CreateTarget | null>(null);
  // Keep the form in the dialog while the dialog closes.
  if (target && target !== last) setLast(target);
  const shown = target ?? last;
  const defaults = shown?.defaults ?? {};
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => !open && closeCreate()}
      title={shown ? TITLES[shown.kind] : ""}
    >
      {target?.kind === "person" && <PersonForm defaults={defaults} />}
      {target?.kind === "company" && <CompanyForm />}
      {target?.kind === "deal" && <DealForm defaults={defaults} />}
      {target?.kind === "task" && <TaskForm />}
    </Dialog>
  );
}
