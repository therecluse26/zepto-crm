import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ScrollText } from "lucide-react";
import type { Page, TimelineItem } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { EmptyState, Spinner } from "../../components/States";
import { apiGet } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useInView } from "../../lib/hooks";
import { recordPath } from "../../lib/records";
import { entrySummary } from "../records/Timeline";
import { AdminOnly, ListState } from "./IntegrationParts";
import { SettingsIntro } from "./SettingsLayout";

function AuditList() {
  const boot = useBoot();
  const query = useInfiniteQuery({
    queryKey: ["audit"],
    queryFn: ({ pageParam, signal }) =>
      apiGet<Page<TimelineItem>>("/audit", { cursor: pageParam, limit: 50 }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const more = useInView(() => void query.fetchNextPage(), query.hasNextPage && !query.isFetchingNextPage);
  return (
    <ListState pending={query.isPending} error={query.error}>
      {items.length === 0 ? (
        <EmptyState
          className="rounded-lg border border-dashed border-line py-8"
          icon={<ScrollText className="size-5" />}
          title="No changes yet"
        >
          Each change in the workspace shows here.
        </EmptyState>
      ) : (
        <ul aria-label="Audit log" className="divide-y divide-line rounded-lg border border-line bg-surface">
          {items.map((item) => {
            const { actor, text, about } = entrySummary(item, boot);
            return (
              <li key={item.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
                <time
                  dateTime={new Date(item.createdAt).toISOString()}
                  className="w-44 shrink-0 text-xs whitespace-nowrap text-muted tabular-nums max-md:w-full"
                >
                  {formatDateTime(item.createdAt)}
                </time>
                <p className="min-w-0 flex-1 basis-64 break-words text-muted">
                  <span className="font-medium text-fg">{actor}</span> <span>{text}</span>
                  {about && (
                    <>
                      {" · "}
                      <Link
                        to={recordPath(about.entity, about.id)}
                        className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg"
                      >
                        {about.name}
                      </Link>
                    </>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      <div ref={more} />
      {query.isFetchingNextPage && (
        <div className="flex justify-center py-4">
          <Spinner />
        </div>
      )}
    </ListState>
  );
}

/** Every change in the workspace, newest first. Only an admin can read it. */
export function AuditSettings() {
  return (
    <AdminOnly>
      <SettingsIntro title="Audit log">
        Each change of a record, each timeline entry and each change of the settings, with the user who made
        it. The newest change is first. The log does not show the text of notes and emails.
      </SettingsIntro>
      <AuditList />
    </AdminOnly>
  );
}
