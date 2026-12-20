import { getRouteApi } from "@tanstack/react-router";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, ListTodo } from "lucide-react";
import { useState } from "react";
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

const COLLAPSED_KEY = "tasks.collapsedGroups";

type GroupControls = {
  toggle: (state: DueState) => void;
  /** Close every group in the list, or open them all. */
  setAll: (states: DueState[], closed: boolean) => void;
};

/** The groups that the user closed. The choice stays in this browser. */
function useCollapsedGroups(): [Set<DueState>, GroupControls] {
  const [collapsed, setCollapsed] = useState<Set<DueState>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      return new Set(Array.isArray(saved) ? (saved as DueState[]) : []);
    } catch {
      return new Set();
    }
  });
  const update = (change: (next: Set<DueState>) => void) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      change(next);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        // Private mode. The choice lasts until the page closes.
      }
      return next;
    });
  const toggle = (state: DueState) =>
    update((next) => {
      if (!next.delete(state)) next.add(state);
    });
  const setAll = (states: DueState[], closed: boolean) =>
    update((next) => {
      for (const state of states) {
        if (closed) next.add(state);
        else next.delete(state);
      }
    });
  return [collapsed, { toggle, setAll }];
}

/**
 * Open tasks in groups by due date. A click on the title of a group closes or opens it.
 * With two or more groups, one button closes them all, or opens them all again.
 */
export function TaskGroups({ tasks }: { tasks: Task[] }) {
  const [collapsed, { toggle, setAll }] = useCollapsedGroups();
  const shown = GROUPS.map((group) => ({
    ...group,
    items: tasks.filter((task) => dueState(task.dueDate) === group.state),
  })).filter((group) => group.items.length > 0);
  const states = shown.map((group) => group.state);
  const allClosed = states.every((state) => collapsed.has(state));
  return (
    <>
      {shown.length > 1 && (
        <div className="mb-2 flex justify-end px-2">
          <button
            type="button"
            onClick={() => setAll(states, !allClosed)}
            className="flex items-center gap-1 rounded px-2 py-0.5 text-xs text-muted hover:bg-fill hover:text-fg"
          >
            {allClosed ? (
              <ChevronsUpDown aria-hidden className="size-3.5" />
            ) : (
              <ChevronsDownUp aria-hidden className="size-3.5" />
            )}
            {allClosed ? "Open all groups" : "Close all groups"}
          </button>
        </div>
      )}
      {shown.map(({ items, ...group }) => {
        const open = !collapsed.has(group.state);
        const listId = `task-group-${group.state}`;
        return (
          <section key={group.state} aria-label={group.label} className="mb-5">
            <h2>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => toggle(group.state)}
                className={cn(
                  "mb-1 flex w-full items-center gap-2 rounded px-2 py-0.5 text-left text-xs font-semibold tracking-wide uppercase hover:bg-fill",
                  group.tone ?? "text-muted",
                )}
              >
                <ChevronDown
                  aria-hidden
                  className={cn("size-3.5 shrink-0 transition-transform", !open && "-rotate-90")}
                />
                {group.label}
                <span className="font-normal text-subtle tabular">{items.length}</span>
              </button>
            </h2>
            {open && (
              <ul id={listId}>
                {items.map((task) => (
                  <TaskRow key={task.id} task={task} />
                ))}
              </ul>
            )}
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
