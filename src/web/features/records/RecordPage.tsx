import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, Merge, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { Entity } from "../../../shared/config";
import type { AnyRecord, Filter } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Skeleton } from "../../components/Bits";
import { Button, IconButton } from "../../components/Button";
import { Confirm, Menu } from "../../components/Overlay";
import { EmptyState } from "../../components/States";
import { toast } from "../../components/Toast";
import { ApiError } from "../../lib/api";
import { useHotkeys } from "../../lib/hooks";
import {
  ENTITY_PATH,
  ENTITY_WORDS,
  recordPath,
  useDeleteRecords,
  useRecord,
  useRecordList,
  useUpdateRecord,
  type RecordOf,
} from "../../lib/records";
import { AddTask, TaskRow, useTasks, type TaskQuery } from "../tasks/tasks";
import { MergeDialog } from "./MergeDialog";
import { EditableField } from "./EditableField";
import { detailFields } from "./fields";
import { Timeline } from "./Timeline";

/** A titled block in the side panel of a record page. */
export function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-b border-line px-4 py-4 last:border-b-0 md:px-5">
      <div className="mb-2 flex h-6 items-center gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted uppercase">{title}</h2>
        {count !== undefined && count > 0 && <span className="text-xs text-subtle tabular">{count}</span>}
        <div className="ml-auto flex items-center">{action}</div>
      </div>
      {children}
    </section>
  );
}

/** All fields of a record. Each value changes in place. */
function Properties({ entity, record }: { entity: Entity; record: AnyRecord }) {
  const boot = useBoot();
  const update = useUpdateRecord(entity);
  const fields = detailFields(entity, boot);
  return (
    <dl data-properties className="-mx-2 grid grid-cols-[124px_minmax(0,1fr)] items-start gap-x-2">
      {fields.map((field) => (
        <div key={`${field.key}:${field.kind}`} className="contents">
          <dt className="py-[3px] pl-2 text-sm break-words text-muted max-md:py-[6px]">{field.label}</dt>
          <dd className="min-w-0 text-sm">
            <EditableField
              field={field}
              record={record}
              variant="row"
              readOnly={!boot.canWrite}
              onCommit={(change) => update.mutate({ id: record.id, ...change })}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The open tasks of one record, with the line that adds a task. */
function RecordTasks({ entity, record }: { entity: Entity; record: AnyRecord }) {
  const boot = useBoot();
  const query: TaskQuery = { status: "open", entity, recordId: record.id };
  const tasks = useTasks(query);
  const items = tasks.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Section title="Tasks" count={items.length}>
      {items.length > 0 && (
        <ul className="-mx-2 mb-2">
          {items.map((task) => (
            <TaskRow key={task.id} task={task} showRecord={false} />
          ))}
        </ul>
      )}
      {boot.canWrite ? (
        <AddTask listQuery={query} entity={entity} recordId={record.id} recordName={record.name} />
      ) : (
        items.length === 0 && <p className="text-sm text-subtle">No open tasks.</p>
      )}
    </Section>
  );
}

/** A short list of the records that link to this record. */
export function RelatedList<E extends Entity>({
  entity,
  title,
  filter,
  line,
  onAdd,
}: {
  entity: E;
  title: string;
  filter: Filter;
  line: (record: RecordOf<E>) => ReactNode;
  onAdd?: () => void;
}) {
  const boot = useBoot();
  const list = useRecordList(entity, { filter, limit: 20 });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const words = ENTITY_WORDS[entity];
  return (
    <Section
      title={title}
      count={items.length}
      action={
        onAdd &&
        boot.canWrite && (
          <IconButton label={`New ${words.one}`} onClick={onAdd} className="size-6 max-md:size-9">
            <Plus className="size-4" />
          </IconButton>
        )
      }
    >
      {list.isPending ? (
        <Skeleton className="w-32" />
      ) : items.length === 0 ? (
        <p className="text-sm text-subtle">No {words.many}.</p>
      ) : (
        <ul className="-mx-2">
          {items.map((record) => (
            <li key={record.id}>
              <Link
                to={recordPath(entity, record.id)}
                className="flex min-h-9 items-center gap-2 rounded-md px-2 text-sm hover:bg-fill max-md:min-h-11"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{record.name}</span>
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted">{line(record)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && <p className="mt-1 text-xs text-subtle">Only the first 20 show here.</p>}
    </Section>
  );
}

export interface RecordPageProps<E extends Entity> {
  entity: E;
  id: string;
  /** The line below the name. */
  subtitle?: (record: RecordOf<E>) => ReactNode;
  /** Controls below the title bar, for example the stages of a deal. */
  banner?: (record: RecordOf<E>) => ReactNode;
  /** Blocks of the side panel after the fields and the tasks. */
  related?: (record: RecordOf<E>) => ReactNode;
}

/**
 * The page of one record: fields and related records in a side panel, the timeline in the main column.
 * At phone width the page is one column: fields first, then the timeline.
 */
export function RecordPage<E extends Entity>({ entity, id, subtitle, banner, related }: RecordPageProps<E>) {
  const boot = useBoot();
  const navigate = useNavigate();
  const words = ENTITY_WORDS[entity];
  const query = useRecord(entity, id);
  const remove = useDeleteRecords(entity);
  const [confirm, setConfirm] = useState(false);
  const [merging, setMerging] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const listPath = `/${ENTITY_PATH[entity]}`;

  useHotkeys([
    {
      keys: "e",
      run: () => panel.current?.querySelector<HTMLButtonElement>("[data-properties] button")?.click(),
    },
  ]);

  const record = query.data;
  if (!record) {
    const missing = query.error instanceof ApiError && query.error.status === 404;
    return query.isError ? (
      <EmptyState
        title={missing ? `This ${words.one} does not exist` : `The ${words.one} did not load`}
        action={<Button onClick={() => void navigate({ to: listPath })}>Go to {words.many}</Button>}
      >
        {missing ? "It was deleted, or the address is wrong." : query.error.message}
      </EmptyState>
    ) : (
      <div aria-busy className="space-y-3 px-5 py-5">
        <Skeleton className="h-5 w-56" />
        <Skeleton className="w-80" />
        <Skeleton className="w-64" />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-line bg-bg">
        <div className="flex min-h-12 items-center gap-1.5 px-4 md:px-5">
          <Link to={listPath} className="shrink-0 text-sm text-muted hover:text-fg">
            {words.Many}
          </Link>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-subtle" />
          <h1 className="min-w-0 truncate text-base font-semibold tracking-tight">{record.name}</h1>
          {subtitle && (
            <span className="ml-2 flex min-w-0 shrink items-center gap-1.5 truncate text-sm text-muted max-md:hidden">
              {subtitle(record)}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {boot.canWrite && (
              <Menu
                trigger={
                  <IconButton label={`Actions for this ${words.one}`}>
                    <MoreHorizontal className="size-4" />
                  </IconButton>
                }
                items={[
                  {
                    label: "Merge with a duplicate",
                    icon: <Merge className="size-3.5" />,
                    onSelect: () => setMerging(true),
                  },
                  "separator",
                  {
                    label: `Delete ${words.one}`,
                    icon: <Trash2 className="size-3.5" />,
                    danger: true,
                    onSelect: () => setConfirm(true),
                  },
                ]}
              />
            )}
          </div>
        </div>
        {banner?.(record)}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin md:grid md:grid-cols-[minmax(0,1fr)_360px] md:overflow-hidden">
        <aside
          ref={panel}
          aria-label="Details"
          className="border-line md:order-2 md:overflow-y-auto md:border-l scroll-thin max-md:border-b"
        >
          <Section title="Details">
            <Properties entity={entity} record={record} />
          </Section>
          <RecordTasks entity={entity} record={record} />
          {related?.(record)}
        </aside>
        <div className="md:order-1 md:overflow-y-auto scroll-thin">
          <div className="mx-auto max-w-3xl px-4 py-5 md:px-6">
            <Timeline entity={entity} id={id} />
          </div>
        </div>
      </div>

      <MergeDialog entity={entity} record={record} open={merging} onOpenChange={setMerging} />
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete ${record.name}?`}
        confirmLabel="Delete"
        onConfirm={() =>
          remove.mutate([id], {
            onSuccess: () => {
              toast.info(`Deleted ${record.name}`);
              void navigate({ to: listPath });
            },
          })
        }
      >
        {entity === "company"
          ? "The timeline of the company goes away too. Its people and deals stay. You cannot undo this."
          : `The timeline and the tasks of this ${words.one} go away too. You cannot undo this.`}
      </Confirm>
    </div>
  );
}
