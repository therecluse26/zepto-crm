import { useInfiniteQuery } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Inbox } from "lucide-react";
import type { Conversation, Page } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Avatar, PageHeader, Segmented } from "../../components/Bits";
import { Button } from "../../components/Button";
import { EmptyState, Spinner } from "../../components/States";
import { apiGet } from "../../lib/api";
import { cn } from "../../lib/cn";
import { formatDateTime, relativeTime } from "../../lib/format";
import { useInView, useIsPhone } from "../../lib/hooks";

export interface InboxSearch {
  status?: "closed";
  who?: "mine" | "none";
}

const route = getRouteApi("/inbox");

/** The query keys of the inbox. A change of a conversation invalidates `["inbox"]`. */
export const inboxKeys = {
  all: ["inbox"] as const,
  list: (status: string, who: string) => ["inbox", "list", status, who] as const,
  one: (id: string) => ["inbox", "conversation", id] as const,
};

function ConversationRow({ conversation }: { conversation: Conversation }) {
  const boot = useBoot();
  const assignee = boot.userById(conversation.assigneeId);
  const name = conversation.personName ?? (conversation.contactName || conversation.contactEmail);
  return (
    <li>
      <Link
        to="/inbox/$id"
        params={{ id: conversation.id }}
        className="flex items-start gap-3 rounded-lg px-3 py-2.5 hover:bg-fill focus-visible:bg-fill"
      >
        <span
          aria-hidden
          className={cn(
            "mt-1.5 size-2 shrink-0 rounded-full",
            conversation.unread ? "bg-accent" : "bg-transparent",
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <p
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                conversation.unread ? "font-semibold" : "font-medium",
              )}
            >
              {name}
              {conversation.unread && <span className="sr-only"> (unread)</span>}
            </p>
            <time
              dateTime={new Date(conversation.lastMessageAt).toISOString()}
              title={formatDateTime(conversation.lastMessageAt)}
              className="shrink-0 text-xs whitespace-nowrap text-subtle"
            >
              {relativeTime(conversation.lastMessageAt)}
            </time>
          </div>
          <p className="truncate text-sm text-fg">{conversation.subject}</p>
          <p className="truncate text-sm text-muted">
            {conversation.lastDirection === "out" && "Sent: "}
            {conversation.preview}
          </p>
        </div>
        {assignee && <Avatar name={assignee.name} className="mt-0.5" />}
      </Link>
    </li>
  );
}

/** The shared inbox: the conversations with customers, newest message first. */
export function InboxPage() {
  const boot = useBoot();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const go = useNavigate();
  const phone = useIsPhone();
  const status = search.status ?? "open";
  const who = search.who ?? "all";
  const assigneeId = who === "mine" ? boot.user.id : who === "none" ? "none" : undefined;
  const query = useInfiniteQuery({
    queryKey: inboxKeys.list(status, who),
    queryFn: ({ pageParam, signal }) =>
      apiGet<Page<Conversation>>(
        "/conversations",
        { status, assigneeId, cursor: pageParam, limit: 30 },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: boot.inbox.address !== null,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const more = useInView(() => void query.fetchNextPage(), query.hasNextPage && !query.isFetchingNextPage);

  if (boot.inbox.address === null) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title="Inbox" />
        <EmptyState
          icon={<Inbox className="size-5" />}
          title="The inbox is not set up"
          action={
            boot.isAdmin ? (
              <Button onClick={() => void go({ to: "/settings/email" })}>Email settings</Button>
            ) : undefined
          }
        >
          {boot.isAdmin
            ? "Set an inbox address, and customers can write to your team here."
            : "An admin sets an inbox address. Customers can then write to your team here."}
        </EmptyState>
      </div>
    );
  }

  const filters = (
    <>
      <Segmented
        label="Assigned to"
        value={who}
        options={[
          { value: "all", label: "Everyone" },
          { value: "mine", label: "Mine" },
          { value: "none", label: "Unassigned" },
        ]}
        onChange={(next) =>
          void navigate({
            search: (prev) => ({ ...prev, who: next === "all" ? undefined : next }),
            replace: true,
          })
        }
      />
      <Segmented
        label="Status"
        value={status}
        options={[
          { value: "open", label: "Open" },
          { value: "closed", label: "Closed" },
        ]}
        onChange={(next) =>
          void navigate({
            search: (prev) => ({ ...prev, status: next === "closed" ? "closed" : undefined }),
            replace: true,
          })
        }
      />
    </>
  );

  return (
    <div className="flex h-full flex-col">
      {/* On a phone the filters take a second row, so the title keeps its room. */}
      <PageHeader
        title="Inbox"
        below={
          phone ? (
            <div className="flex flex-wrap gap-2 border-t border-line px-4 py-2">{filters}</div>
          ) : undefined
        }
      >
        {!phone && filters}
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-3xl px-2 py-4 md:px-6">
          <p className="mb-3 px-3 text-sm text-muted">
            Customers write to{" "}
            {boot.inbox.addresses.map((address, index) => (
              <span key={address}>
                {index > 0 && (index === boot.inbox.addresses.length - 1 ? " or " : ", ")}
                <span className="font-medium text-fg">{address}</span>
              </span>
            ))}
            .
          </p>
          {query.isPending ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : query.isError ? (
            <EmptyState
              title="The inbox did not load"
              action={<Button onClick={() => void query.refetch()}>Try again</Button>}
            >
              {query.error.message}
            </EmptyState>
          ) : items.length === 0 ? (
            <EmptyState
              icon={<Inbox className="size-5" />}
              title={status === "closed" ? "No closed conversations" : "No open conversations"}
            >
              {status === "closed"
                ? "A conversation shows here after a member closes it."
                : "A new email from a customer shows here."}
            </EmptyState>
          ) : (
            <ul aria-label="Conversations">
              {items.map((conversation) => (
                <ConversationRow key={conversation.id} conversation={conversation} />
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
