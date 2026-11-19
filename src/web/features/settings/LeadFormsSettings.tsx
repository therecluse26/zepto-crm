import { ClipboardList, Plus } from "lucide-react";
import { useState } from "react";
import { LEAD_DAILY_CAP, MAX_LEAD_FORMS } from "../../../shared/config";
import type { LeadForm } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Badge, TagChip } from "../../components/Bits";
import { Button } from "../../components/Button";
import { Field, Input, NativeSelect } from "../../components/Form";
import { Confirm, Dialog, DialogActions } from "../../components/Overlay";
import { EmptyState } from "../../components/States";
import {
  AdminOnly,
  CopyField,
  FormError,
  ListState,
  listClass,
  SecretDialog,
  useIntegration,
} from "./IntegrationParts";
import { SettingsIntro } from "./SettingsLayout";

type Created = LeadForm & { key: string };
type Api = ReturnType<typeof useIntegration<LeadForm, Created>>;

const formUrl = (form: LeadForm) => `${window.location.origin}/ext/lead/${form.id}`;

/** The HTML that the owner of a website pastes into a page. The field `website` is a trap for robots. */
function snippet(form: LeadForm, key: string): string {
  return `<form action="${formUrl(form)}" method="post">
  <input type="hidden" name="key" value="${key}">
  <label>Name <input name="name" autocomplete="name"></label>
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Company <input name="company" autocomplete="organization"></label>
  <label>Message <textarea name="message"></textarea></label>
  <input name="website" tabindex="-1" autocomplete="off" aria-hidden="true"
         style="position:absolute;left:-9999px">
  <button type="submit">Send</button>
</form>`;
}

function FormDialog({
  form,
  api,
  onClose,
  onCreated,
}: {
  form: LeadForm | null;
  api: Api;
  onClose: () => void;
  onCreated: (created: Created) => void;
}) {
  const boot = useBoot();
  const [name, setName] = useState(form?.name ?? "");
  const [ownerId, setOwnerId] = useState(form?.ownerId ?? "");
  const [tagIds, setTagIds] = useState<string[]>(form?.tagIds ?? []);
  const [cap, setCap] = useState(String(form?.dailyCap ?? LEAD_DAILY_CAP));
  const dailyCap = Number(cap);
  const capValid = Number.isInteger(dailyCap) && dailyCap >= 1 && dailyCap <= 10_000;
  const pending = api.create.isPending || api.update.isPending;
  const error = api.create.error ?? (form ? api.update.error : null);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={form ? "Edit the lead form" : "New lead form"}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const input = { name: name.trim(), ownerId: ownerId === "" ? null : ownerId, tagIds, dailyCap };
          if (form) api.update.mutate({ id: form.id, ...input }, { onSuccess: onClose });
          else api.create.mutate(input, { onSuccess: onCreated });
        }}
      >
        <Field label="Name" hint="The name shows on the timeline of each lead.">
          {(props) => (
            <Input
              {...props}
              required
              maxLength={80}
              placeholder="Contact page"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Owner of new people">
          {(props) => (
            <NativeSelect {...props} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">No owner</option>
              {boot.activeUsers.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        {boot.tags.length > 0 && (
          <fieldset>
            <legend className="mb-1.5 text-xs font-medium text-muted">Tags of new people</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {boot.tags.map((tag) => (
                <label key={tag.id} className="flex min-h-6 items-center gap-1.5 max-md:min-h-9">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-[var(--accent)]"
                    checked={tagIds.includes(tag.id)}
                    onChange={(e) =>
                      setTagIds(e.target.checked ? [...tagIds, tag.id] : tagIds.filter((id) => id !== tag.id))
                    }
                  />
                  <TagChip tag={tag} />
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <Field
          label="Leads per day, at most"
          error={capValid ? null : "Type a whole number from 1 to 10,000."}
          hint="The form refuses more leads until the next day (UTC). This protects the free plan from a flood."
        >
          {(props) => (
            <Input
              {...props}
              inputMode="numeric"
              className="w-28"
              value={cap}
              onChange={(e) => setCap(e.target.value)}
            />
          )}
        </Field>
        <FormError error={error} />
        <DialogActions>
          <Button type="submit" variant="primary" disabled={pending || name.trim() === "" || !capValid}>
            {form ? "Save" : "Create form"}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function LeadFormsSettings() {
  return (
    <AdminOnly>
      <LeadForms />
    </AdminOnly>
  );
}

function LeadForms() {
  const boot = useBoot();
  const api: Api = useIntegration("/lead-forms");
  const [dialog, setDialog] = useState<LeadForm | "new" | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [code, setCode] = useState<LeadForm | null>(null);
  const [removing, setRemoving] = useState<LeadForm | null>(null);
  const items = api.list.data ?? [];
  return (
    <>
      <SettingsIntro
        title="Lead forms"
        action={
          <Button
            variant="primary"
            icon={<Plus className="size-4" />}
            disabled={items.length >= MAX_LEAD_FORMS}
            onClick={() => setDialog("new")}
          >
            New lead form
          </Button>
        }
      >
        A lead form is a public address for the contact form of your website. Each lead becomes a person with
        a note. A person with the same email address is not changed: the person gets a new note.
      </SettingsIntro>
      <ListState pending={api.list.isPending} error={api.list.error}>
        {items.length === 0 ? (
          <EmptyState icon={<ClipboardList className="size-5" />} title="No lead forms yet">
            Create a form, then paste its HTML into your website.
          </EmptyState>
        ) : (
          <ul aria-label="Lead forms" className={listClass}>
            {items.map((form) => (
              <li key={form.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2.5">
                <div className="min-w-0 flex-1 basis-56 max-md:basis-full">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate">{form.name}</span>
                    {!form.active && <Badge tone="warning">Off</Badge>}
                    {form.today >= form.dailyCap && <Badge tone="danger">Limit reached</Badge>}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                    <span className="tabular">
                      {form.today} of {form.dailyCap} today
                    </span>
                    <span>
                      {form.ownerId
                        ? `Owner: ${boot.userById(form.ownerId)?.name ?? "a removed user"}`
                        : "No owner"}
                    </span>
                    {form.tagIds.map((id) => {
                      const tag = boot.tagById(id);
                      return tag ? <TagChip key={id} tag={tag} /> : null;
                    })}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Show the HTML of ${form.name}`}
                  onClick={() => setCode(form)}
                >
                  HTML
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`${form.active ? "Turn off" : "Turn on"} ${form.name}`}
                  onClick={() => api.update.mutate({ id: form.id, active: !form.active })}
                >
                  {form.active ? "Turn off" : "Turn on"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Edit ${form.name}`}
                  onClick={() => setDialog(form)}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Delete ${form.name}`}
                  onClick={() => setRemoving(form)}
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </ListState>
      {dialog && (
        <FormDialog
          form={dialog === "new" ? null : dialog}
          api={api}
          onClose={() => setDialog(null)}
          onCreated={(result) => {
            setDialog(null);
            setCreated(result);
          }}
        />
      )}
      {created && (
        <SecretDialog title="The lead form is ready" onClose={() => setCreated(null)}>
          <CopyField label="Form key" value={created.key} />
          <CopyField label="HTML for your website" value={snippet(created, created.key)} block />
          <p className="text-sm text-muted">
            Keep the field <code className="font-mono text-xs">website</code> hidden and empty. A robot fills
            it, and the CRM then drops the lead. A script can also send JSON to the same address.
          </p>
        </SecretDialog>
      )}
      {code && (
        <Dialog
          open
          wide
          onOpenChange={(open) => !open && setCode(null)}
          title={`HTML of ${code.name}`}
          description="Replace YOUR_FORM_KEY with the key of the form. If you lost the key, create a new form."
        >
          <div className="space-y-4">
            <CopyField label="Address" value={formUrl(code)} />
            <CopyField label="HTML for your website" value={snippet(code, "YOUR_FORM_KEY")} block />
          </div>
        </Dialog>
      )}
      <Confirm
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Delete ${removing?.name ?? ""}?`}
        confirmLabel="Delete"
        onConfirm={() => {
          if (removing) api.remove.mutate(removing.id);
          setRemoving(null);
        }}
      >
        The address of the form stops at once. The people and the notes that it made stay.
      </Confirm>
    </>
  );
}
