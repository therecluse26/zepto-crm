import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { TimelineItem } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { PageHeader, Skeleton } from "../../components/Bits";
import { apiGet } from "../../lib/api";
import { keys } from "../../lib/records";
import { TimelineEntry } from "../records/Timeline";
import { AddTask, TaskRow, useTasks, type TaskQuery } from "../tasks/tasks";

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <div className="mb-2 flex h-7 items-center justify-between px-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted uppercase">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** The start page: the open tasks of the user and the newest work of the team. */
export function HomePage() {
  const boot = useBoot();
  const query: TaskQuery = { status: "open", ownerId: boot.user.id, limit: 12 };
  const tasks = useTasks(query);
  const recent = useQuery({
    queryKey: keys.recent(),
    queryFn: ({ signal }) => apiGet<{ items: TimelineItem[] }>("/activity/recent", { limit: 15 }, signal),
  });
  const items = tasks.data?.pages.flatMap((page) => page.items) ?? [];
  const first = boot.user.name.split(/\s+/)[0] ?? boot.user.name;
  const link = "text-sm font-medium text-accent-text hover:underline";

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={`Hello, ${first}`} />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto grid max-w-[1120px] gap-x-10 gap-y-8 px-2 py-6 md:grid-cols-2 md:px-6">
          <Panel
            title="My open tasks"
            action={
              <Link to="/tasks" className={link}>
                All tasks
              </Link>
            }
          >
            {tasks.isPending ? (
              <div className="space-y-3 px-2 py-2">
                <Skeleton className="w-48" />
                <Skeleton className="w-64" />
              </div>
            ) : (
              <>
                {items.length === 0 ? (
                  <p className="px-2 py-1.5 text-sm text-muted">You have no open tasks.</p>
                ) : (
                  <ul>
                    {items.map((task) => (
                      <TaskRow key={task.id} task={task} />
                    ))}
                  </ul>
                )}
                {tasks.hasNextPage && (
                  <p className="px-2 pt-1 text-xs text-subtle">
                    More tasks are on the{" "}
                    <Link to="/tasks" className="underline">
                      tasks page
                    </Link>
                    .
                  </p>
                )}
                {boot.canWrite && (
                  <div className="mt-3 px-2">
                    <AddTask listQuery={query} />
                  </div>
                )}
              </>
            )}
          </Panel>

          <Panel title="Recent activity">
            {recent.isPending ? (
              <div className="space-y-3 px-2 py-2">
                <Skeleton className="w-56" />
                <Skeleton className="w-40" />
              </div>
            ) : recent.isError ? (
              <p className="px-2 text-sm text-danger">{recent.error.message}</p>
            ) : recent.data.items.length === 0 ? (
              <p className="px-2 py-1.5 text-sm text-muted">
                Nothing yet. Notes, calls, meetings and deal changes of the team show here.
              </p>
            ) : (
              <ol className="relative px-2 before:absolute before:top-3 before:bottom-3 before:left-[15.5px] before:w-px before:bg-line">
                {recent.data.items.map((item) => (
                  <TimelineEntry key={item.id} item={item} />
                ))}
              </ol>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
