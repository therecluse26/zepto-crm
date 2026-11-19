import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Link2, MailQuestion, UserPlus } from "lucide-react";
import { useState } from "react";
import { splitName } from "../../../shared/normalize";
import type { EmailAddress, Page, Person, TimelineItem } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { PageHeader } from "../../components/Bits";
import { Button } from "../../components/Button";
import { PickerPopover, RecordPickerList } from "../../components/Pickers";
import { EmptyState, Spinner } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { apiGet, apiPost } from "../../lib/api";
import { useInView } from "../../lib/hooks";
import { keys } from "../../lib/records";
import { TimelineEntry } from "../records/Timeline";

const KEY = ["unmatched"] as const;

/** The addresses of an email that can become a person: the sender of an inbound email, or the recipients. */
function candidates(item: TimelineItem): EmailAddress[] {
  const data = item.data ?? {};
  const list = data.direction === "in" ? [data.from] : [...((data.to as unknown[] | undefined) ?? [])];
  return list
    .filter((a): a is EmailAddress => typeof (a as EmailAddress | null)?.email === "string")
    .slice(0, 3);
}

function Actions({ item }: { item: TimelineItem }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const done = (name: string) => {
    toast.info(`The email is on the timeline of ${name}`);
    void client.invalidateQueries({ queryKey: KEY });
    void client.invalidateQueries({ queryKey: ["timeline"] });
    void client.invalidateQueries({ queryKey: keys.recent() });
  };
  const link = useMutation({
    mutationFn: (person: { id: string; name: string }) =>
      apiPost<TimelineItem>(`/emails/${item.id}/link`, { personId: person.id }),
    onSuccess: (_result, person) => done(person.name),
    onError: (error) => toast.error(errorText(error)),
  });
  const create = useMutation({
    mutationFn: async (address: EmailAddress) => {
      const person = await apiPost<Person>("/people", { ...splitName(address.name), email: address.email });
      await apiPost<TimelineItem>(`/emails/${item.id}/link`, { personId: person.id });
      return person;
    },
    onSuccess: (person) => {
      done(person.name);
      void client.invalidateQueries({ queryKey: keys.lists("person") });
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const busy = link.isPending || create.isPending;
  return (
    <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-2.5">
      <PickerPopover
        open={open}
        onOpenChange={setOpen}
        trigger
        anchor={
          <Button size="sm" disabled={busy} icon={<Link2 className="size-3.5" />}>
            Link to a person
          </Button>
        }
      >
        <RecordPickerList
          entity="person"
          onPick={(picked) => {
            setOpen(false);
            if (picked) link.mutate(picked);
          }}
        />
      </PickerPopover>
      {candidates(item).map((address) => (
        <Button
          key={address.email}
          size="sm"
          disabled={busy}
          icon={<UserPlus className="size-3.5" />}
          onClick={() => create.mutate(address)}
        >
          <span className="max-w-56 truncate">Create {address.name || address.email}</span>
        </Button>
      ))}
    </div>
  );
}

/** Logged emails that match no person. A member links each one to a person or deletes it. */
export function UnmatchedEmailPage() {
  const boot = useBoot();
  const query = useInfiniteQuery({
    queryKey: KEY,
    queryFn: ({ pageParam, signal }) =>
      apiGet<Page<TimelineItem>>("/emails/unmatched", { cursor: pageParam, limit: 30 }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const more = useInView(() => void query.fetchNextPage(), query.hasNextPage && !query.isFetchingNextPage);
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Unmatched email" count={items.length > 0 ? items.length : undefined} />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-3xl px-4 py-5 md:px-6">
          <p className="mb-4 text-sm text-muted">
            An email that you send to the address of the CRM goes on the timeline of the person with the same
            email address. An email that matches no person waits here.
            {boot.isAdmin && (
              <>
                {" "}
                <Link to="/settings/email" className="font-medium text-accent-text hover:underline">
                  Email settings
                </Link>
              </>
            )}
          </p>
          {query.isPending ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : query.isError ? (
            <EmptyState title="The list did not load">{errorText(query.error)}</EmptyState>
          ) : items.length === 0 ? (
            <EmptyState icon={<MailQuestion className="size-5" />} title="No unmatched email">
              Every logged email is on the timeline of a person.
            </EmptyState>
          ) : (
            <ul aria-label="Unmatched email">
              {items.map((item) => (
                <TimelineEntry
                  key={item.id}
                  item={item}
                  footer={boot.canWrite ? <Actions item={item} /> : undefined}
                />
              ))}
            </ul>
          )}
          <div ref={more} />
          {query.isFetchingNextPage && (
            <div className="flex justify-center py-4">
              <Spinner />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
