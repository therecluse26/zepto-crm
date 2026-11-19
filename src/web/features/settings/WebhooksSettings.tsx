import { useMutation } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowUpFromLine, Plus } from "lucide-react";
import { useState } from "react";
import { MAX_INBOUND_HOOKS, MAX_WEBHOOKS, WEBHOOK_EVENTS } from "../../../shared/config";
import type { InboundAdapter, InboundHook, Webhook } from "../../../shared/types";
import { Badge } from "../../components/Bits";
import { Button } from "../../components/Button";
import { Field, Input, NativeSelect } from "../../components/Form";
import { Confirm, Dialog, DialogActions } from "../../components/Overlay";
import { EmptyState } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { apiPost } from "../../lib/api";
import {
  AdminOnly,
  CopyField,
  FormError,
  ListState,
  listClass,
  rowClass,
  SecretDialog,
  useIntegration,
} from "./IntegrationParts";
import { SettingsIntro } from "./SettingsLayout";

type Outbound = ReturnType<typeof useIntegration<Webhook, Webhook & { secret: string }>>;
type Inbound = ReturnType<typeof useIntegration<InboundHook, InboundHook & { secret: string }>>;

const ADAPTER_NAMES: Record<InboundAdapter, string> = { calcom: "Cal.com", generic: "Generic JSON" };
const hookUrl = (hook: InboundHook) => `${window.location.origin}/ext/hooks/${hook.adapter}/${hook.id}`;

function WebhookDialog({
  webhook,
  api,
  onClose,
  onCreated,
}: {
  webhook: Webhook | null;
  api: Outbound;
  onClose: () => void;
  onCreated: (created: Webhook & { secret: string }) => void;
}) {
  const [url, setUrl] = useState(webhook?.url ?? "");
  const [all, setAll] = useState(webhook ? webhook.events.includes("*") : true);
  const [events, setEvents] = useState<string[]>(webhook?.events.filter((e) => e !== "*") ?? []);
  const save = useMutation({
    mutationFn: async () => {
      const input = { url: url.trim(), events: all ? ["*"] : events };
      if (webhook) {
        await api.update.mutateAsync({ id: webhook.id, ...input });
        return null;
      }
      return api.create.mutateAsync(input);
    },
    onSuccess: (created) => (created ? onCreated(created) : onClose()),
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={webhook ? "Edit the webhook" : "New outbound webhook"}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Address" hint="An HTTPS address on the public internet.">
          {(props) => (
            <Input
              {...props}
              type="url"
              required
              placeholder="https://example.com/hooks/crm"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-muted">Events</legend>
          <div className="space-y-1.5 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="scope"
                className="accent-[var(--accent)]"
                checked={all}
                onChange={() => setAll(true)}
              />{" "}
              All events
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="scope"
                className="accent-[var(--accent)]"
                checked={!all}
                onChange={() => setAll(false)}
              />{" "}
              Only these events
            </label>
          </div>
          {!all && (
            <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 rounded-md border border-line p-2.5 sm:grid-cols-2">
              {WEBHOOK_EVENTS.map((name) => (
                <label
                  key={name}
                  className="flex min-h-6 items-center gap-2 font-mono text-xs max-md:min-h-9"
                >
                  <input
                    type="checkbox"
                    className="size-3.5 accent-[var(--accent)]"
                    checked={events.includes(name)}
                    onChange={(e) =>
                      setEvents(
                        e.target.checked ? [...events, name] : events.filter((other) => other !== name),
                      )
                    }
                  />
                  {name}
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <FormError error={save.error} />
        <DialogActions>
          <Button
            type="submit"
            variant="primary"
            disabled={save.isPending || url.trim() === "" || (!all && events.length === 0)}
          >
            {webhook ? "Save" : "Create webhook"}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function OutboundSection() {
  const api: Outbound = useIntegration("/webhooks");
  const [dialog, setDialog] = useState<Webhook | "new" | null>(null);
  const [created, setCreated] = useState<(Webhook & { secret: string }) | null>(null);
  const [removing, setRemoving] = useState<Webhook | null>(null);
  const test = useMutation({
    mutationFn: (id: string) => apiPost<{ ok: boolean; error: string | null }>(`/webhooks/${id}/test`),
    onSuccess: (result) =>
      result.ok
        ? toast.info("The test delivery arrived")
        : toast.error(`The test delivery failed: ${result.error ?? "no answer"}`),
    onError: (error) => toast.error(errorText(error)),
  });
  const items = api.list.data ?? [];
  return (
    <section aria-labelledby="outbound-title">
      <div className="mb-3 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h3 id="outbound-title" className="text-sm font-semibold">
            Outbound
          </h3>
          <p className="mt-0.5 text-sm text-muted">
            The CRM sends a signed request to your address when a record changes.
          </p>
        </div>
        <Button
          icon={<Plus className="size-4" />}
          disabled={items.length >= MAX_WEBHOOKS}
          title={items.length >= MAX_WEBHOOKS ? `The limit is ${MAX_WEBHOOKS} webhooks` : undefined}
          onClick={() => setDialog("new")}
        >
          New outbound webhook
        </Button>
      </div>
      <ListState pending={api.list.isPending} error={api.list.error}>
        {items.length === 0 ? (
          <EmptyState
            className="rounded-lg border border-dashed border-line py-8"
            icon={<ArrowUpFromLine className="size-5" />}
            title="No outbound webhooks"
          >
            Create one to tell another system about new people, deals and tasks.
          </EmptyState>
        ) : (
          <ul aria-label="Outbound webhooks" className={listClass}>
            {items.map((hook) => (
              <li key={hook.id} className={rowClass}>
                <div className="min-w-0 flex-1 basis-56 max-md:basis-full">
                  <div className="truncate font-mono text-xs text-fg" title={hook.url}>
                    {hook.url}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span>
                      {hook.events.includes("*")
                        ? "All events"
                        : hook.events.length === 1
                          ? hook.events[0]
                          : `${hook.events.length} events`}
                    </span>
                    {!hook.active && <Badge tone="warning">Off</Badge>}
                    {hook.failureCount > 0 && (
                      <Badge tone="danger">
                        {hook.failureCount === 1 ? "1 failure" : `${hook.failureCount} failures`}
                        {hook.lastError ? `: ${hook.lastError}` : ""}
                      </Badge>
                    )}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={test.isPending}
                  onClick={() => test.mutate(hook.id)}
                >
                  Send test
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => api.update.mutate({ id: hook.id, active: !hook.active })}
                >
                  {hook.active ? "Turn off" : "Turn on"}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setDialog(hook)}>
                  Edit
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setRemoving(hook)}>
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </ListState>
      {dialog && (
        <WebhookDialog
          webhook={dialog === "new" ? null : dialog}
          api={api}
          onClose={() => setDialog(null)}
          onCreated={(result) => {
            setDialog(null);
            setCreated(result);
          }}
        />
      )}
      {created && (
        <SecretDialog title="The webhook is ready" onClose={() => setCreated(null)}>
          <CopyField label="Signing secret" value={created.secret} />
          <p className="text-sm text-muted">
            Each request has the header <code className="font-mono text-xs">X-CRM-Signature</code> with the
            value <code className="font-mono text-xs">t=&lt;time&gt;,v1=&lt;signature&gt;</code>. The
            signature is the HMAC-SHA256 of{" "}
            <code className="font-mono text-xs">&lt;time&gt;.&lt;body&gt;</code> with this secret, as
            hexadecimal text. Refuse a request with a wrong signature or a time that is more than 5 minutes
            old.
          </p>
        </SecretDialog>
      )}
      <Confirm
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="Delete the webhook?"
        confirmLabel="Delete"
        onConfirm={() => {
          if (removing) api.remove.mutate(removing.id);
          setRemoving(null);
        }}
      >
        The CRM stops the deliveries to {removing?.url}. Deliveries that wait for a retry are removed.
      </Confirm>
    </section>
  );
}

function HookDialog({
  api,
  onClose,
  onCreated,
}: {
  api: Inbound;
  onClose: () => void;
  onCreated: (created: InboundHook & { secret: string }) => void;
}) {
  const [name, setName] = useState("");
  const [adapter, setAdapter] = useState<InboundAdapter>("calcom");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="New inbound webhook">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          api.create.mutate({ name: name.trim(), adapter }, { onSuccess: onCreated });
        }}
      >
        <Field label="Source">
          {(props) => (
            <NativeSelect
              {...props}
              value={adapter}
              onChange={(e) => setAdapter(e.target.value as InboundAdapter)}
            >
              <option value="calcom">Cal.com: a booking becomes a meeting on the timeline</option>
              <option value="generic">Generic JSON: finds or creates a person, adds a note</option>
            </NativeSelect>
          )}
        </Field>
        <Field label="Name">
          {(props) => (
            <Input
              {...props}
              required
              maxLength={80}
              placeholder={adapter === "calcom" ? "Cal.com bookings" : "Billing system"}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <FormError error={api.create.error} />
        <DialogActions>
          <Button type="submit" variant="primary" disabled={api.create.isPending || name.trim() === ""}>
            Create address
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function InboundSection() {
  const api: Inbound = useIntegration("/inbound-hooks");
  const [dialog, setDialog] = useState(false);
  const [created, setCreated] = useState<(InboundHook & { secret: string }) | null>(null);
  const [removing, setRemoving] = useState<InboundHook | null>(null);
  const items = api.list.data ?? [];
  return (
    <section aria-labelledby="inbound-title">
      <div className="mt-10 mb-3 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h3 id="inbound-title" className="text-sm font-semibold">
            Inbound
          </h3>
          <p className="mt-0.5 text-sm text-muted">
            Another system sends a signed request to an address of the CRM. The CRM refuses a request with a
            wrong signature.
          </p>
        </div>
        <Button
          icon={<Plus className="size-4" />}
          disabled={items.length >= MAX_INBOUND_HOOKS}
          onClick={() => setDialog(true)}
        >
          New inbound webhook
        </Button>
      </div>
      <ListState pending={api.list.isPending} error={api.list.error}>
        {items.length === 0 ? (
          <EmptyState
            className="rounded-lg border border-dashed border-line py-8"
            icon={<ArrowDownToLine className="size-5" />}
            title="No inbound webhooks"
          >
            Create an address for Cal.com to put each booking on the timeline of the guest.
          </EmptyState>
        ) : (
          <ul aria-label="Inbound webhooks" className={listClass}>
            {items.map((hook) => (
              <li key={hook.id} className="px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <div className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-sm font-medium">
                    <span className="truncate">{hook.name}</span>
                    <Badge>{ADAPTER_NAMES[hook.adapter]}</Badge>
                    {!hook.active && <Badge tone="warning">Off</Badge>}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`${hook.active ? "Turn off" : "Turn on"} ${hook.name}`}
                    onClick={() => api.update.mutate({ id: hook.id, active: !hook.active })}
                  >
                    {hook.active ? "Turn off" : "Turn on"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${hook.name}`}
                    onClick={() => setRemoving(hook)}
                  >
                    Delete
                  </Button>
                </div>
                <div className="mt-1.5">
                  <CopyField label="Address" value={hookUrl(hook)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </ListState>
      {dialog && (
        <HookDialog
          api={api}
          onClose={() => setDialog(false)}
          onCreated={(result) => {
            setDialog(false);
            setCreated(result);
          }}
        />
      )}
      {created && (
        <SecretDialog title="The address is ready" onClose={() => setCreated(null)}>
          <CopyField label="Address" value={hookUrl(created)} />
          <CopyField label="Secret" value={created.secret} />
          <p className="text-sm text-muted">
            {created.adapter === "calcom"
              ? "In Cal.com, open Settings, Developer, Webhooks. Create a webhook with this address as the subscriber URL and this secret. Select the events Booking created, Booking rescheduled and Booking cancelled."
              : "Send a POST request with a JSON body to this address. The body needs the field email. The header X-Signature-256 must have the HMAC-SHA256 of the body with this secret, as hexadecimal text."}
          </p>
        </SecretDialog>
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
        The address stops at once. The entries that it made stay on the timelines.
      </Confirm>
    </section>
  );
}

export function WebhooksSettings() {
  return (
    <AdminOnly>
      <SettingsIntro title="Webhooks">
        A webhook connects the CRM to another system. Each direction uses a secret, so that the receiver can
        check the sender.
      </SettingsIntro>
      <OutboundSection />
      <InboundSection />
    </AdminOnly>
  );
}
