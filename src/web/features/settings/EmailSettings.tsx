import { Link } from "@tanstack/react-router";
import { EMAIL_MAX_BYTES, EMAIL_MAX_PEOPLE, INBOX_DAILY_CAP } from "../../../shared/config";
import { useBoot } from "../../app/session";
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
    title: "Add the secret INBOX_ADDRESS",
    text: "Add it in the Worker settings as a Secret, not as Text, or with: npx wrangler secret put INBOX_ADDRESS.",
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

/** The state of the shared inbox, and how to set it up. The values are secrets of the Worker. */
function InboxSection() {
  const boot = useBoot();
  const { address, sending } = boot.inbox;
  return (
    <>
      <h3 className="mt-8 mb-2 text-sm font-semibold">Inbox</h3>
      <p className="mb-3 text-sm text-muted">
        Customers write to one shared address. Each email starts or continues a conversation in the{" "}
        <Link to="/inbox" className="font-medium text-accent-text hover:underline">
          Inbox
        </Link>
        .
      </p>
      <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-line bg-surface px-3 py-3 text-sm">
        <dt className="text-muted">Inbox address</dt>
        <dd className="min-w-0 break-words font-medium">{address ?? "Not set"}</dd>
        <dt className="text-muted">Replies</dt>
        <dd>
          {sending ? "The CRM sends them through the email provider" : "Each member uses a mail program"}
        </dd>
      </dl>
      {address === null && <StepList items={inboxSteps} />}
      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-muted">
        <li>The inbox accepts email from any sender, {INBOX_DAILY_CAP} emails in one UTC day by default.</li>
        <li>
          The inbox never sends an automatic reply. It drops out-of-office replies and delivery reports.
        </li>
        <li>A reply comes from the inbox address, with the name of the member.</li>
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
