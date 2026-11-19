import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { Entity } from "../../../shared/config";
import type { AnyRecord, Filter, ListQuery } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { openCreate } from "../../app/ui-store";
import { PageHeader, Skeleton } from "../../components/Bits";
import { Button, Kbd } from "../../components/Button";
import { Confirm } from "../../components/Overlay";
import { EmptyState, Spinner } from "../../components/States";
import { toast } from "../../components/Toast";
import { ApiError } from "../../lib/api";
import { useInView } from "../../lib/hooks";
import { ENTITY_WORDS, useDeleteRecords, useRecordList, useUpdateRecord } from "../../lib/records";
import { DataTable } from "./DataTable";
import { tableColumns } from "./fields";

export interface ListSearch {
  sort?: string;
  dir?: "asc" | "desc";
}

/** Reads the list state from the query string of the page. */
export function parseListSearch(search: Record<string, unknown>): ListSearch {
  return {
    sort: typeof search.sort === "string" ? search.sort : undefined,
    dir: search.dir === "asc" || search.dir === "desc" ? search.dir : undefined,
  };
}

export interface RecordListProps {
  entity: Entity;
  search: ListSearch;
  onSearch: (next: ListSearch) => void;
  /** A condition that the page always applies. */
  filter?: Filter;
  icon: ReactNode;
  emptyText: string;
  phoneLine: (record: AnyRecord) => ReactNode;
  /** Controls between the title and the "New" button. */
  toolbar?: ReactNode;
  below?: ReactNode;
}

/** A full page with the table of one record type. */
export function RecordListPage(props: RecordListProps) {
  const { entity, search, onSearch } = props;
  const boot = useBoot();
  const words = ENTITY_WORDS[entity];
  const columns = useMemo(() => tableColumns(entity, boot), [entity, boot]);
  const query: ListQuery = { sort: search.sort, dir: search.dir, filter: props.filter };
  const list = useRecordList(entity, query);
  const update = useUpdateRecord(entity);
  const remove = useDeleteRecords(entity);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const rows: AnyRecord[] = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const more = useInView(() => void list.fetchNextPage(), list.hasNextPage && !list.isFetching);

  const onSort = (key: string) => {
    if (search.sort !== key) onSearch({ sort: key, dir: "asc" });
    else if (search.dir !== "desc") onSearch({ sort: key, dir: "desc" });
    else onSearch({});
  };
  const error = list.error instanceof ApiError ? list.error : null;
  const count = selected.size;

  let body: ReactNode;
  if (list.isPending) {
    body = (
      <div aria-busy className="space-y-px">
        {Array.from({ length: 12 }, (_, index) => (
          <div key={index} className="flex h-9 items-center gap-6 border-b border-line px-4">
            <Skeleton className="w-40" />
            <Skeleton className="w-52 max-md:hidden" />
            <Skeleton className="w-28 max-md:hidden" />
          </div>
        ))}
      </div>
    );
  } else if (list.isError && rows.length === 0) {
    body =
      error?.code === "too_many_rows" ? (
        <EmptyState
          title="This order needs a smaller list"
          action={<Button onClick={() => onSearch({})}>Use the default order</Button>}
        >
          {error.message}
        </EmptyState>
      ) : (
        <EmptyState
          title={`The ${words.many} did not load`}
          action={<Button onClick={() => void list.refetch()}>Try again</Button>}
        >
          {list.error.message}
        </EmptyState>
      );
  } else if (rows.length === 0 && !list.hasNextPage) {
    body = (
      <EmptyState
        icon={props.icon}
        title={`No ${words.many} yet`}
        action={
          boot.canWrite && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openCreate(entity)}>
              New {words.one}
            </Button>
          )
        }
      >
        {props.emptyText}
      </EmptyState>
    );
  } else {
    body = (
      <DataTable
        entity={entity}
        columns={columns}
        rows={rows}
        sort={search.sort}
        dir={search.dir}
        onSort={onSort}
        onChange={(record, change) => update.mutate({ id: record.id, ...change })}
        selected={selected}
        onSelected={setSelected}
        canWrite={boot.canWrite}
        phoneLine={props.phoneLine}
        footer={
          <div ref={more} className="flex h-12 items-center justify-center text-sm text-subtle">
            {list.isFetchingNextPage ? (
              <Spinner />
            ) : list.hasNextPage ? null : rows.length > 20 ? (
              "End of the list"
            ) : null}
          </div>
        }
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={words.Many} below={props.below}>
        {props.toolbar}
        {boot.canWrite && (
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openCreate(entity)}>
            <span className="max-md:sr-only">New {words.one}</span>
            <span className="max-md:hidden">
              <Kbd>C</Kbd>
            </span>
          </Button>
        )}
      </PageHeader>
      <div className="relative min-h-0 flex-1 overflow-auto scroll-thin">{body}</div>

      {count > 0 && (
        <div
          role="region"
          aria-label="Selected rows"
          className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-4"
        >
          <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-line-strong bg-surface py-1 pr-1 pl-3 shadow-pop animate-pop">
            <span className="mr-2 text-sm font-medium tabular">{count} selected</span>
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 className="size-3.5" />}
              onClick={() => setConfirm(true)}
            >
              Delete
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </div>
        </div>
      )}
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title={count === 1 ? `Delete 1 ${words.one}?` : `Delete ${count} ${words.many}?`}
        confirmLabel="Delete"
        onConfirm={() => {
          const ids = [...selected];
          setSelected(new Set());
          remove.mutate(ids, {
            onSuccess: () =>
              toast.info(ids.length === 1 ? `Deleted 1 ${words.one}` : `Deleted ${ids.length} ${words.many}`),
          });
        }}
      >
        {entity === "company"
          ? "The timeline of each company goes away too. Its people and deals stay. You cannot undo this."
          : "The timeline and the tasks of each record go away too. You cannot undo this."}
      </Confirm>
    </div>
  );
}
