import { Link } from "@tanstack/react-router";
import { EMAIL_MAX_BYTES, EMAIL_MAX_PEOPLE } from "../../../shared/config";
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

/** How to connect inbound email. The connection is in the Cloudflare dashboard, so this page has no controls. */
export function EmailSettings() {
  const boot = useBoot();
  const unmatched: string = "/emails/unmatched";
  return (
    <>
      <SettingsIntro title="Email">
        A member sends a copy of an email to the address of the CRM. The CRM puts the email on the timeline of
        the person with the same email address.
      </SettingsIntro>
      <h3 className="mb-2 text-sm font-semibold">Setup</h3>
      <ol className="divide-y divide-line rounded-lg border border-line bg-surface">
        {steps.map((step, index) => (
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
      <h3 className="mt-8 mb-2 text-sm font-semibold">Rules</h3>
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
        <li>
          The CRM accepts email only from the address of an active member. Your address is{" "}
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
    </>
  );
}
