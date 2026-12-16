import { Link } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import {
  EMAIL_MAX_BYTES,
  EMAIL_MAX_PEOPLE,
  INBOX_ADDRESS_PATTERN,
  INBOX_ADDRESSES_MAX,
  INBOX_DAILY_CAP,
} from "../../../shared/config";
import { useBoot } from "../../app/session";
import { Button, IconButton } from "../../components/Button";
import { Input } from "../../components/Form";
import { errorText, toast } from "../../components/Toast";
import { useUpdateInboxAddresses } from "../../lib/workspace";
import { SettingsIntro } from "./SettingsLayout";

const steps: { title: string; text: string }[] = [
  {
    title: "Put the domain on Cloudflare",
    text: "Email Routing works only for a domain that uses Cloudflare DNS. Email Routing has no cost.",
  },
  {
    title: "Switch on Email Routing",
    text: "In the Cloudflare dashboard, open Compute, then Email Service, then Email Routing. Select the domain and follow the steps that add the DNS records.",
  },
  {
    title: "Send one address to this Worker",
    text: "In Routing Rules, create a routing rule for an address, for example crm@your-domain.com. Select the action Send to a Worker and select the Worker of this CRM.",
  },
  {
    title: "Tell your team the address",
    text: "Each member adds the address to the Bcc line of an email to a customer, or forwards an email from a customer to it.",
  },
];

const inboxSteps: { title: string; text: string }[] = [
  {
    title: "Switch on subaddressing",
    text: "In Email Routing, open Settings and switch on Subaddressing. Replies of customers go to inbox+<token>@your-domain.com.",
  },
  {
    title: "Send the inbox address to this Worker",
    text: "Create a routing rule for a second address, for example inbox@your-domain.com, with the action Send to a Worker.",
  },
  {
    title: "Add the inbox address here",
    text: "An admin adds the address in the list above and saves it. More addresses can follow, each with its own routing rule.",
  },
  {
    title: "Optional: add an email provider",
    text: "Add the secrets MAIL_PROVIDER (resend, brevo or cloudflare) and MAIL_API_KEY. Without a provider, members reply from their own mail program.",
  },
];

function StepList({ items }: { items: { title: string; text: string }[] }) {
  return (
    <ol className="divide-y divide-line rounded-lg border border-line bg-surface">
      {items.map((step, index) => (
        <li key={step.title} className="flex gap-3 px-3 py-3">
          <span
            aria-hidden
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-fill text-xs font-medium text-muted tabular"
          >
            {index + 1}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-medium">{step.title}</div>
            <p className="mt-0.5 text-sm text-muted">{step.text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The inbox addresses. An admin changes them here; a member sees them. See docs/decisions.md D-148. */
function InboxAddresses() {
  const boot = useBoot();
  const { addresses, replyFrom, source } = boot.inbox;
  const [list, setList] = useState(addresses);
  const [from, setFrom] = useState(replyFrom);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useUpdateInboxAddresses();
  const editable = boot.isAdmin && boot.canWrite;
  const changed = list.join() !== addresses.join() || (list.length > 0 && from !== replyFrom);

  const add = () => {
    const address = draft.trim().toLowerCase();
    if (!INBOX_ADDRESS_PATTERN.test(address)) {
      setProblem("Use a plain address, without a + part, for example support@your-domain.com.");
      return;
    }
    if (list.includes(address)) {
      setProblem("This address is in the list already.");
      return;
    }
    const next = [...list, address];
    setList(next);
    if (!from || !list.includes(from)) setFrom(next[0] ?? null);
    setDraft("");
    setProblem(null);
  };
  const remove = (address: string) => {
    const next = list.filter((a) => a !== address);
    setList(next);
    if (from === address) setFrom(next[0] ?? null);
  };

  if (!editable) {
    return (
      <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-line bg-surface px-3 py-3 text-sm">
        <dt className="text-muted">{addresses.length > 1 ? "Inbox addresses" : "Inbox address"}</dt>
        <dd className="min-w-0 break-words font-medium">
          {addresses.length ? addresses.join(", ") : "Not set"}
        </dd>
        <dt className="text-muted">Replies come from</dt>
        <dd className="min-w-0 break-words">{replyFrom ?? "Not set"}</dd>
      </dl>
    );
  }
  return (
    <form
      className="mb-3 space-y-3 rounded-lg border border-line bg-surface px-3 py-3"
      aria-label="Inbox addresses"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(
          { addresses: list, ...(from && list.length > 0 ? { replyFrom: from } : {}) },
          {
            // An empty list goes back to the secret, so the list shows what the server has now.
            onSuccess: (saved) => {
              setList(saved.addresses);
              setFrom(saved.replyFrom);
              toast.info("Saved the inbox addresses");
            },
          },
        );
      }}
    >
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-muted">Inbox addresses</legend>
        {list.length === 0 ? (
          <p className="text-sm text-muted">No address. Without an address, the inbox is off.</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.map((address) => (
              <li key={address} className="flex items-center gap-3 py-1.5">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="inbox-reply-from"
                    value={address}
                    checked={from === address}
                    onChange={() => setFrom(address)}
                    className="accent-accent"
                  />
                  <span className="min-w-0 break-words font-medium">{address}</span>
                  {from === address && (
                    <span className="shrink-0 text-xs text-muted">Replies come from this</span>
                  )}
                </label>
                <IconButton label={`Remove ${address}`} onClick={() => remove(address)}>
                  <X className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      {list.length < INBOX_ADDRESSES_MAX && (
        <div className="flex gap-2">
          <Input
            aria-label="New inbox address"
            type="email"
            placeholder="support@your-domain.com"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            className="min-w-0 flex-1"
          />
          <Button onClick={add} disabled={draft.trim() === ""}>
            <Plus className="size-4" />
            Add
          </Button>
        </div>
      )}
      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      {source === "secret" && !changed && (
        <p className="text-sm text-muted">
          This address comes from the secret INBOX_ADDRESS. A list that you save here replaces it.
        </p>
      )}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={!changed || save.isPending}>
          Save
        </Button>
        {save.error && <span className="text-sm text-danger">{errorText(save.error)}</span>}
      </div>
    </form>
  );
}

/** The state of the shared inbox, and how to set it up. */
function InboxSection() {
  const boot = useBoot();
  const { address, sending } = boot.inbox;
  return (
    <>
      <h3 className="mt-8 mb-2 text-sm font-semibold">Inbox</h3>
      <p className="mb-3 text-sm text-muted">
        Customers write to the inbox addresses. Each email starts or continues a conversation in the{" "}
        <Link to="/inbox" className="font-medium text-accent-text hover:underline">
          Inbox
        </Link>
        .
      </p>
      <InboxAddresses />
      <p className="mb-3 text-sm text-muted">
        Replies:{" "}
        {sending ? "the CRM sends them through the email provider." : "each member uses a mail program."}
      </p>
      {address === null && <StepList items={inboxSteps} />}
      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-muted">
        <li>
          Each inbox address needs its own routing rule in Email Routing, with the action Send to a Worker and
          this Worker.
        </li>
        <li>
          A reply comes from the address that is marked, with the name of the member. The email provider must
          accept that address.
        </li>
        <li>Remove an address only after its routing rule is gone: replies of customers can still use it.</li>
        <li>The inbox accepts email from any sender, {INBOX_DAILY_CAP} emails in one UTC day by default.</li>
        <li>
          The inbox never sends an automatic reply. It drops out-of-office replies and delivery reports.
        </li>
      </ul>
    </>
  );
}

/** How to connect inbound email. The connection is in the Cloudflare dashboard, so this page has no controls. */
export function EmailSettings() {
  const boot = useBoot();
  const unmatched: string = "/emails/unmatched";
  return (
    <>
      <SettingsIntro title="Email">
        Email logging: a member sends a copy of an email to the address of the CRM. The CRM puts the email on
        the timeline of the person with the same email address. The inbox is below.
      </SettingsIntro>
      <h3 className="mb-2 text-sm font-semibold">Setup</h3>
      <StepList items={steps} />
      <h3 className="mt-8 mb-2 text-sm font-semibold">Rules</h3>
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
        <li>
          The logging address accepts email only from the address of an active member. Your address is{" "}
          <span className="font-medium text-fg">{boot.user.email}</span>. All other email is rejected.
        </li>
        <li>
          An email that you send with the CRM address in Bcc goes on the timeline of each recipient who is a
          person in the CRM, for {EMAIL_MAX_PEOPLE} people at most.
        </li>
        <li>An email that you forward goes on the timeline of the first sender.</li>
        <li>
          An email that matches no person waits in{" "}
          <Link to={unmatched} className="font-medium text-accent-text hover:underline">
            Unmatched email
          </Link>
          .
        </li>
        <li>
          The CRM reads the first {EMAIL_MAX_BYTES / 1024} KB of an email. It keeps the text and the names of
          the attachments. It does not keep the attachments.
        </li>
        <li>The CRM never loads pictures from an email and never runs code from an email.</li>
      </ul>
      <InboxSection />
    </>
  );
}
