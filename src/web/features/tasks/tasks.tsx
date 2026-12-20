import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, MoreHorizontal, Trash2, UserRound } from "lucide-react";
import { useRef, useState } from "react";
import type { Entity } from "../../../shared/config";
import { uuidv7 } from "../../../shared/id";
import type { Page, Task } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Avatar } from "../../components/Bits";
import { Button, IconButton } from "../../components/Button";
import { Input } from "../../components/Form";
import { Menu } from "../../components/Overlay";
import { errorText, toast } from "../../components/Toast";
import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api";
import { cn } from "../../lib/cn";
import { dueState, formatDue } from "../../lib/format";
import { keys, recordPath } from "../../lib/records";

export interface TaskQuery {
  status?: "open" | "done";
  ownerId?: string;
  entity?: Entity;
  recordId?: string;
  limit?: number;
}

type TaskData = InfiniteData<Page<Task>, string | undefined>;

/** Deleted tasks whose "Undo" message still shows. The server still has them; the lists hide them (D-134). */
const pendingDeletes = new Set<string>();

function hidePendingDeletes(data: TaskData): TaskData {
  if (pendingDeletes.size === 0) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.filter((t) => !pendingDeletes.has(t.id)),
    })),
  };
}

export function useTasks(query: TaskQuery) {
  return useInfiniteQuery({
    queryKey: [...keys.tasks(), query],
    queryFn: ({ pageParam, signal }) => apiGet<Page<Task>>("/tasks", { ...query, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // A list that loads again while an "Undo" message shows must not bring the task back.
    select: hidePendingDeletes,
  });
}

/** Changes the tasks in every loaded list. Returns a function that puts the old lists back. */
function useTaskCaches() {
  const client = useQueryClient();
  return {
    client,
    async edit(change: (items: Task[]) => Task[]) {
      await client.cancelQueries({ queryKey: keys.tasks() });
      const previous = client.getQueriesData<TaskData>({ queryKey: keys.tasks() });
      for (const [key, data] of previous) {
        if (!data) continue;
        client.setQueryData<TaskData>(key, {
          ...data,
          pages: data.pages.map((page) => ({ ...page, items: change(page.items) })),
        });
      }
      return () => previous.forEach(([key, data]) => client.setQueryData(key, data));
    },
  };
}

export function useUpdateTask() {
  const caches = useTaskCaches();
  return useMutation({
    mutationFn: ({
      id,
      ...patch
    }: {
      id: string;
      title?: string;
      dueDate?: string | null;
      ownerId?: string | null;
      done?: boolean;
    }) => apiPatch<Task>(`/tasks/${id}`, patch),
    onMutate: async ({ id, done, ...patch }) => ({
      undo: await caches.edit((items) =>
        items.map((task) =>
          task.id === id
            ? { ...task, ...patch, ...(done === undefined ? {} : { doneAt: done ? Date.now() : null }) }
            : task,
        ),
      ),
    }),
    onError: (error, _input, context) => {
      context?.undo();
      toast.error(errorText(error));
    },
    // A finished task stays in sight, with a line through it, until the list loads the next time.
    onSettled: () => void caches.client.invalidateQueries({ queryKey: keys.tasks(), refetchType: "none" }),
  });
}

/**
 * Deletes a task with a chance to undo it (D-134). The task leaves every list at once and a message
 * offers "Undo". The request goes to the server only when the message goes away without "Undo".
 */
export function useDeleteTask() {
  const caches = useTaskCaches();
  const { client } = caches;
  // The row is gone by the time the request is sent, so this uses the client, not a mutation hook.
  const reload = (refetchType: "active" | "none") =>
    void client.invalidateQueries({ queryKey: keys.tasks(), refetchType });
  return async (task: Task) => {
    pendingDeletes.add(task.id);
    await caches.edit((items) => items.filter((t) => t.id !== task.id));
    toast.info(
      `Deleted the task “${task.title}”`,
      {
        label: "Undo",
        run: () => {
          pendingDeletes.delete(task.id);
          reload("active");
        },
      },
      () => {
        apiDelete<unknown>(`/tasks/${task.id}`).then(
          () => {
            pendingDeletes.delete(task.id);
            reload("none");
          },
          (error: unknown) => {
            // The task is still on the server, so it shows again.
            pendingDeletes.delete(task.id);
            reload("active");
            toast.error(errorText(error));
          },
        );
      },
    );
  };
}

export interface NewTask {
  title: string;
  dueDate?: string | null;
  ownerId?: string | null;
  entity?: Entity | null;
  recordId?: string | null;
  recordName?: string | null;
}

/** Creates a task. `listQuery` names the list that shows the new task before the server answers. */
export function useCreateTask(listQuery?: TaskQuery) {
  const boot = useBoot();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ recordName: _name, ...input }: NewTask & { id: string }) => apiPost<Task>("/tasks", input),
    onMutate: async (input) => {
      if (!listQuery) return {};
      const key = [...keys.tasks(), listQuery];
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<TaskData>(key);
      if (previous) {
        const now = Date.now();
        const draft: Task = {
          id: input.id,
          title: input.title,
          notes: null,
          dueDate: input.dueDate ?? null,
          doneAt: null,
          ownerId: input.ownerId === undefined ? boot.user.id : input.ownerId,
          entity: input.entity ?? null,
          recordId: input.recordId ?? null,
          recordName: input.recordName ?? null,
          createdBy: boot.user.id,
          createdAt: now,
          updatedAt: now,
        };
        const [first, ...rest] = previous.pages;
        client.setQueryData<TaskData>(key, {
          ...previous,
          pages: [
            { nextCursor: first?.nextCursor ?? null, items: [draft, ...(first?.items ?? [])] },
            ...rest,
          ],
        });
      }
      return { key, previous };
    },
    onError: (error, _input, context) => {
      if (context?.key && context.previous) client.setQueryData(context.key, context.previous);
      toast.error(errorText(error));
    },
    onSettled: () => void client.invalidateQueries({ queryKey: keys.tasks() }),
  });
}

const DUE_TONE = {
  overdue: "text-danger",
  today: "text-accent-text",
  upcoming: "text-muted",
  none: "text-subtle",
};

/** The due date of a task. A click changes it to a date input. */
function DueDate({
  task,
  readOnly,
  onChange,
}: {
  task: Task;
  readOnly: boolean;
  onChange: (date: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const state = task.doneAt === null ? dueState(task.dueDate) : "none";
  if (editing) {
    return (
      <input
        autoFocus
        type="date"
        aria-label="Due date"
        defaultValue={task.dueDate ?? ""}
        ref={(input) => {
          try {
            input?.showPicker();
          } catch {
            // The browser opens the calendar only after a user action.
          }
        }}
        onBlur={(event) => {
          setEditing(false);
          const next = event.target.value === "" ? null : event.target.value;
          if (next !== task.dueDate) onChange(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            event.currentTarget.value = task.dueDate ?? "";
            event.currentTarget.blur();
          }
        }}
        className="h-7 w-32 shrink-0 rounded-md bg-surface px-1.5 text-sm ring-2 ring-accent outline-none ring-inset max-md:h-10"
      />
    );
  }
  const label = task.dueDate ? formatDue(task.dueDate) : "No date";
  const className = cn(
    "shrink-0 rounded-md px-1.5 text-xs font-medium tabular whitespace-nowrap",
    DUE_TONE[state],
  );
  if (readOnly) return <span className={className}>{label}</span>;
  return (
    <button
      type="button"
      aria-label={`Due date: ${label}. Edit`}
      onClick={() => setEditing(true)}
      className={cn(className, "flex h-7 items-center hover:bg-fill-strong max-md:h-10")}
    >
      {state === "overdue" && <span className="sr-only">Overdue: </span>}
      {label}
    </button>
  );
}

/** One task: check box, title, record, due date, owner. The title changes in place. */
export function TaskRow({ task, showRecord = true }: { task: Task; showRecord?: boolean }) {
  const boot = useBoot();
  const update = useUpdateTask();
  const remove = useDeleteTask();
  const [editing, setEditing] = useState(false);
  const done = task.doneAt !== null;
  const owner = boot.userById(task.ownerId);
  const readOnly = !boot.canWrite;
  const cancelled = useRef(false);
  const withRecord = showRecord && task.entity !== null && task.recordId !== null;

  return (
    <li className="group flex min-h-9 items-center gap-2 rounded-md px-2 hover:bg-fill max-md:min-h-12">
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={`Done: ${task.title}`}
        disabled={readOnly}
        onClick={() => update.mutate({ id: task.id, done: !done })}
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors max-md:size-5",
          "after:absolute after:size-9 after:content-[''] relative",
          done ? "border-accent bg-accent text-accent-fg" : "border-line-strong hover:border-accent",
        )}
      >
        {done && <Check aria-hidden className="size-3" strokeWidth={3} />}
      </button>

      {editing ? (
        <input
          autoFocus
          aria-label="Title of the task"
          defaultValue={task.title}
          maxLength={300}
          onFocus={(event) => event.target.select()}
          onBlur={(event) => {
            setEditing(false);
            const title = event.target.value.trim();
            if (!cancelled.current && title !== "" && title !== task.title)
              update.mutate({ id: task.id, title });
            cancelled.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              cancelled.current = true;
              event.currentTarget.blur();
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-md bg-surface px-1.5 text-sm ring-2 ring-accent outline-none ring-inset max-md:h-10"
        />
      ) : (
        // On a phone, the record name goes under the title, so the title can use the full width.
        <div className="flex min-w-0 flex-1 items-baseline gap-2 max-md:flex-col max-md:items-start max-md:gap-0 max-md:py-1">
          <button
            type="button"
            disabled={readOnly}
            onClick={() => setEditing(true)}
            className={cn(
              "cursor-text truncate rounded-sm py-1 text-left text-sm",
              "max-md:line-clamp-2 max-md:max-w-full max-md:py-0 max-md:whitespace-normal",
              // The title comes first. The record name gets the room that stays, and 35% at least.
              withRecord ? "max-w-[65%] shrink-0" : "min-w-0",
              done && "text-subtle line-through",
            )}
          >
            {task.title}
          </button>
          {showRecord && task.entity && task.recordId && (
            <Link
              to={recordPath(task.entity, task.recordId)}
              className="min-w-0 truncate text-xs text-muted hover:text-fg hover:underline max-md:max-w-full"
            >
              {task.recordName ?? "Record"}
            </Link>
          )}
        </div>
      )}

      <DueDate
        task={task}
        readOnly={readOnly}
        onChange={(dueDate) => update.mutate({ id: task.id, dueDate })}
      />
      {owner ? <Avatar name={owner.name} /> : <span className="size-5 shrink-0" />}
      {!readOnly && (
        <Menu
          trigger={
            <IconButton
              label={`Actions for the task ${task.title}`}
              className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 max-md:size-8 max-md:opacity-100"
            >
              <MoreHorizontal className="size-4" />
            </IconButton>
          }
          items={[
            ...boot.activeUsers
              .filter((user) => user.id !== task.ownerId)
              .map((user) => ({
                label: `Assign to ${user.name}`,
                icon: <UserRound className="size-3.5" />,
                onSelect: () => update.mutate({ id: task.id, ownerId: user.id }),
              })),
            "separator" as const,
            {
              label: "Delete task",
              icon: <Trash2 className="size-3.5" />,
              danger: true,
              onSelect: () => void remove(task),
            },
          ]}
        />
      )}
    </li>
  );
}

/** One line that adds a task: title, optional due date, Enter. */
export function AddTask({
  listQuery,
  entity,
  recordId,
  recordName,
  autoFocus,
}: {
  listQuery: TaskQuery;
  entity?: Entity;
  recordId?: string;
  recordName?: string;
  autoFocus?: boolean;
}) {
  const create = useCreateTask(listQuery);
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const text = title.trim();
        if (text === "") return;
        create.mutate({
          id: uuidv7(),
          title: text,
          dueDate: dueDate === "" ? null : dueDate,
          ...(entity && recordId ? { entity, recordId, recordName } : {}),
        });
        setTitle("");
        input.current?.focus();
      }}
    >
      <Input
        ref={input}
        autoFocus={autoFocus}
        aria-label="New task"
        placeholder="Add a task…"
        value={title}
        maxLength={300}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          // Escape throws away the draft. With nothing to clear, it does what it did before.
          if (event.key !== "Escape" || (title === "" && dueDate === "")) return;
          event.preventDefault();
          event.stopPropagation();
          setTitle("");
          setDueDate("");
        }}
        className="min-w-0 flex-1"
      />
      <Input
        type="date"
        aria-label="Due date of the new task"
        value={dueDate}
        onChange={(event) => setDueDate(event.target.value)}
        className="w-[132px] shrink-0 max-md:w-[160px]"
      />
      <Button type="submit" disabled={title.trim() === ""}>
        Add
      </Button>
    </form>
  );
}
