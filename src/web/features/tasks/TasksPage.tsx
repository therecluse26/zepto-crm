import { getRouteApi } from "@tanstack/react-router";
import { ListTodo } from "lucide-react";
import type { Task } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { PageHeader, Segmented } from "../../components/Bits";
import { Button } from "../../components/Button";
import { EmptyState, Spinner } from "../../components/States";
import { cn } from "../../lib/cn";
import { dueState, type DueState } from "../../lib/format";
import { useInView } from "../../lib/hooks";
import { AddTask, TaskRow, useTasks, type TaskQuery } from "./tasks";

const route = getRouteApi("/tasks");

const GROUPS: { state: DueState; label: string; tone?: string }[] = [
  { state: "overdue", label: "Overdue", tone: "text-danger" },
  { state: "today", label: "Today", tone: "text-accent-text" },
  { state: "upcoming", label: "Upcoming" },
  { state: "none", label: "No due date" },
];

/** Open tasks in groups by due date. */
export function TaskGroups({ tasks }: { tasks: Task[] }) {
  return (
    <>
      {GROUPS.map((group) => {
        const items = tasks.filter((task) => dueState(task.dueDate) === group.state);
        if (items.length === 0) return null;
        return (
          <section key={group.state} aria-label={group.label} className="mb-5">
            <h2
              className={cn(
                "mb-1 flex items-baseline gap-2 px-2 text-xs font-semibold tracking-wide uppercase",
                group.tone ?? "text-muted",
              )}
            >
              {group.label}
              <span className="font-normal text-subtle tabular">{items.length}</span>
            </h2>
            <ul>
              {items.map((task) => (
                <TaskRow key={task.id} task={task} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

export function TasksPage() {
  const boot = useBoot();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const who = search.who === "all" ? "all" : "me";
  const status = search.status === "done" ? "done" : "open";
  const query: TaskQuery = { status, ...(who === "me" ? { ownerId: boot.user.id } : {}) };
  const tasks = useTasks(query);
  const items = tasks.data?.pages.flatMap((page) => page.items) ?? [];
  const more = useInView(() => void tasks.fetchNextPage(), tasks.hasNextPage && !tasks.isFetching);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Tasks">
        <Segmented
          label="Owner"
          value={who}
          options={[
            { value: "me", label: "Mine" },
            { value: "all", label: "Everyone" },
          ]}
          onChange={(next) =>
            void navigate({
              search: (prev) => ({ ...prev, who: next === "all" ? "all" : undefined }),
              replace: true,
            })
          }
        />
        <Segmented
          label="Status"
          value={status}
          options={[
            { value: "open", label: "Open" },
            { value: "done", label: "Done" },
          ]}
          onChange={(next) =>
            void navigate({
              search: (prev) => ({ ...prev, status: next === "done" ? "done" : undefined }),
              replace: true,
            })
          }
        />
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-3xl px-2 py-5 md:px-6">
          {boot.canWrite && status === "open" && (
            <div className="mb-6 px-2">
              <AddTask listQuery={query} />
            </div>
          )}
          {tasks.isPending ? (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          ) : tasks.isError ? (
            <EmptyState
              title="The tasks did not load"
              action={<Button onClick={() => void tasks.refetch()}>Try again</Button>}
            >
              {tasks.error.message}
            </EmptyState>
          ) : items.length === 0 ? (
            <EmptyState
              icon={<ListTodo className="size-5" />}
              title={status === "done" ? "No finished tasks" : "No open tasks"}
            >
              {status === "done"
                ? "A task shows here after you check it off."
                : who === "me"
                  ? "You have nothing to do. Add a task above, or add one on a person, a company or a deal."
                  : "Nobody has an open task."}
            </EmptyState>
          ) : status === "open" ? (
            <TaskGroups tasks={items} />
          ) : (
            <ul>
              {items.map((task) => (
                <TaskRow key={task.id} task={task} />
              ))}
            </ul>
          )}
          <div ref={more} className="flex h-10 items-center justify-center">
            {tasks.isFetchingNextPage && <Spinner />}
          </div>
        </div>
      </div>
    </div>
  );
}
