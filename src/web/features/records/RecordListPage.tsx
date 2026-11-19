import { useNavigate } from "@tanstack/react-router";
import { Download, FileUp, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { Entity } from "../../../shared/config";
import type { AnyRecord, Filter, ListQuery, ViewConfig } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { openCreate } from "../../app/ui-store";
import { PageHeader, Skeleton } from "../../components/Bits";
import { Button, IconButton, Kbd } from "../../components/Button";
import { Confirm, Menu } from "../../components/Overlay";
import { EmptyState, Spinner } from "../../components/States";
import { toast } from "../../components/Toast";
import { ApiError } from "../../lib/api";
import { exportRecords } from "../../lib/csv";
import { formatNumber, today } from "../../lib/format";
import { useInView } from "../../lib/hooks";
import { ENTITY_WORDS, useDeleteRecords, useRecordList, useUpdateRecord } from "../../lib/records";
import { DataTable } from "./DataTable";
import { DEFAULT_COLUMNS, tableColumns } from "./fields";
import { FilterButton } from "./FilterPanel";
import { countConditions, filterFields, joinFilters, sameFilter } from "./filters";
import { ColumnsButton, ViewBar } from "./ViewBar";

/**
 * The list state in the query string of the page. `saved` is the ID of a saved view.
 * The other parts are changes on top of that view. A part that is absent comes from the view.
 */
export interface ListSearch {
  saved?: string;
  sort?: string;
  dir?: "asc" | "desc";
  filter?: Filter;
  cols?: string[];
}

/** Reads the list state from the query string of the page. The server validates the filter. */
export function parseListSearch(search: Record<string, unknown>): ListSearch {
  const cols = Array.isArray(search.cols)
    ? search.cols.filter((key): key is string => typeof key === "string").slice(0, 60)
    : [];
  return {
    saved: typeof search.saved === "string" ? search.saved : undefined,
    sort: typeof search.sort === "string" ? search.sort : undefined,
    dir: search.dir === "asc" || search.dir === "desc" ? search.dir : undefined,
    filter:
      typeof search.filter === "object" && search.filter !== null ? (search.filter as Filter) : undefined,
    cols: cols.length > 0 ? cols : undefined,
  };
}

export interface RecordListProps {
  entity: Entity;
  search: ListSearch;
  onSearch: (next: ListSearch) => void;
  /** A condition that the page always applies. */
  filter?: Filter;
  /** The pipeline of a deal list. The stage filter offers its stages. */
  pipelineId?: string;
  icon: ReactNode;
  emptyText: string;
  phoneLine: (record: AnyRecord) => ReactNode;
  /** Controls between the title and the "New" button. */
  toolbar?: ReactNode;
}

/** A full page with the table of one record type. */
export function RecordListPage(props: RecordListProps) {
  const { entity, search, onSearch } = props;
  const boot = useBoot();
  const words = ENTITY_WORDS[entity];
  const current = boot.views.find((view) => view.id === search.saved && view.entity === entity);
  const base: ViewConfig = current?.config ?? {};
  const sort = search.sort ?? base.sort;
  const dir = search.sort !== undefined ? search.dir : base.dir;
  const userFilter = search.filter ?? base.filter;
  const baseColumns = base.columns ?? DEFAULT_COLUMNS[entity];
  const columnKeys = (search.cols ?? baseColumns).join("|");
  const changed = search.sort !== undefined || search.filter !== undefined || search.cols !== undefined;
  const filtered = countConditions(userFilter) > 0;
  const columns = useMemo(
    () => tableColumns(entity, boot, columnKeys.split("|")),
    [entity, boot, columnKeys],
  );
  const choices = useMemo(
    () => filterFields(entity, boot, props.pipelineId),
    [entity, boot, props.pipelineId],
  );
  const query: ListQuery = { sort, dir, filter: joinFilters(props.filter, userFilter) };
  const config: ViewConfig = {
    ...(filtered ? { filter: userFilter } : {}),
    ...(sort !== undefined ? { sort, dir: dir ?? "asc" } : {}),
    ...(search.cols || base.columns ? { columns: columnKeys.split("|") } : {}),
  };
  const onFilter = (next: Filter) =>
    onSearch({ ...search, filter: sameFilter(next, base.filter) ? undefined : next });
  const list = useRecordList(entity, query);
  const update = useUpdateRecord(entity);
  const remove = useDeleteRecords(entity);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const navigate = useNavigate();
  /** The number of records that a running export has loaded. `null`: no export runs. */
  const [exported, setExported] = useState<number | null>(null);
  const onExport = () => {
    if (exported !== null) return;
    setExported(0);
    exportRecords({
      entity,
      filter: query.filter,
      columns,
      boot,
      fileName: `${words.many}-${today()}.csv`,
      onProgress: setExported,
    })
      .then((total) => toast.info(`Exported ${formatNumber(total)} ${total === 1 ? words.one : words.many}`))
      .catch((error: unknown) => toast.error(error))
      .finally(() => setExported(null));
  };
  const rows: AnyRecord[] = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const more = useInView(() => void list.fetchNextPage(), list.hasNextPage && !list.isFetching);

  const onSort = (key: string) => {
    if (sort !== key) onSearch({ ...search, sort: key, dir: "asc" });
    else if (dir !== "desc") onSearch({ ...search, sort: key, dir: "desc" });
    else onSearch({ ...search, sort: undefined, dir: undefined });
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
          action={<Button onClick={() => onSearch({})}>Show all {words.many}</Button>}
        >
          {error.message}
        </EmptyState>
      ) : error?.status === 422 ? (
        <EmptyState
          title="This view does not work"
          action={<Button onClick={() => onSearch({})}>Show all {words.many}</Button>}
        >
          {error.message}. A field of the filter or the order is possibly gone.
        </EmptyState>
      ) : (
        <EmptyState
          title={`The ${words.many} did not load`}
          action={<Button onClick={() => void list.refetch()}>Try again</Button>}
        >
          {list.error.message}
        </EmptyState>
      );
  } else if (rows.length === 0 && !list.hasNextPage && filtered) {
    body = (
      <EmptyState
        icon={props.icon}
        title={`No ${words.many} match the filter`}
        action={<Button onClick={() => onFilter({ and: [] })}>Clear the filter</Button>}
      >
        Change a condition, or clear the filter to see all {words.many}.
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
        sort={sort}
        dir={dir}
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
      <PageHeader
        title={words.Many}
        below={
          <ViewBar
            entity={entity}
            current={current}
            changed={changed}
            config={config}
            onPick={(id) => onSearch({ saved: id })}
            onReset={() => onSearch({ saved: search.saved })}
          >
            <FilterButton filter={userFilter} fields={choices} onApply={onFilter} />
            <ColumnsButton
              entity={entity}
              columns={columnKeys.split("|")}
              onChange={(keys) =>
                onSearch({ ...search, cols: keys.join("|") === baseColumns.join("|") ? undefined : keys })
              }
            />
          </ViewBar>
        }
      >
        {props.toolbar}
        {exported !== null && (
          <span role="status" className="flex items-center gap-1.5 text-sm text-muted tabular">
            <Spinner className="size-3.5" />
            <span className="max-md:sr-only">Exporting {formatNumber(exported)}…</span>
          </span>
        )}
        <Menu
          trigger={
            <IconButton label="Import and export">
              <MoreHorizontal className="size-4" />
            </IconButton>
          }
          items={[
            ...(boot.canWrite
              ? [
                  {
                    label: `Import ${words.many} from a CSV file`,
                    icon: <FileUp className="size-3.5" />,
                    onSelect: () => void navigate({ to: "/import", search: { entity } }),
                  },
                ]
              : []),
            {
              label: "Export this view to a CSV file",
              icon: <Download className="size-3.5" />,
              disabled: exported !== null,
              onSelect: onExport,
            },
          ]}
        />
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
