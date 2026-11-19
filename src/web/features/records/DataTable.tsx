import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Entity } from "../../../shared/config";
import type { AnyRecord } from "../../../shared/types";
import { cn } from "../../lib/cn";
import { useHotkeys, useIsPhone } from "../../lib/hooks";
import { recordPath } from "../../lib/records";
import { EditableField } from "./EditableField";
import type { Change, FieldModel } from "./fields";

export interface DataTableProps {
  entity: Entity;
  columns: FieldModel[];
  rows: AnyRecord[];
  sort?: string;
  dir?: "asc" | "desc";
  onSort: (key: string) => void;
  onChange: (record: AnyRecord, change: Change) => void;
  selected: ReadonlySet<string>;
  onSelected: (next: Set<string>) => void;
  canWrite: boolean;
  /** The second line of a row at phone width. */
  phoneLine: (record: AnyRecord) => ReactNode;
  /** Shown after the last row: the trigger that loads the next page. */
  footer?: ReactNode;
}

const CHECK_WIDTH = 40;
const checkbox = "size-3.5 cursor-pointer accent-[var(--accent)]";

/**
 * A dense table of records with inline editing.
 * Keys: `j`/`k` move the active row, `Enter` opens it, `x` selects it, `e` edits its first field.
 * In an editor, `Tab` saves and goes to the next field.
 */
export function DataTable(props: DataTableProps) {
  const { entity, columns, rows, selected, onSelected, canWrite } = props;
  const phone = useIsPhone();
  const navigate = useNavigate();
  const [active, setActive] = useState(-1);
  const [editing, setEditing] = useState<{ id: string; key: string } | null>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  const activeRow = active >= 0 && active < rows.length ? rows[active] : undefined;
  const editable = columns.filter((column) => column.set !== undefined && canWrite);

  useEffect(() => {
    if (active >= rows.length) setActive(rows.length - 1);
  }, [active, rows.length]);

  const move = (delta: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, active + delta));
    setActive(next);
    body.current?.children[next]?.scrollIntoView({ block: "nearest" });
  };
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    onSelected(next);
  };

  useHotkeys(
    [
      { keys: "j", run: () => move(1) },
      { keys: "ArrowDown", run: () => move(1) },
      { keys: "k", run: () => move(-1) },
      { keys: "ArrowUp", run: () => move(-1) },
      { keys: "Enter", run: () => activeRow && void navigate({ to: recordPath(entity, activeRow.id) }) },
      { keys: "x", run: () => activeRow && canWrite && toggle(activeRow.id) },
      {
        keys: "e",
        run: () => {
          const first = editable[0];
          if (activeRow && first) setEditing({ id: activeRow.id, key: first.key });
        },
      },
      { keys: "Escape", run: () => (selected.size > 0 ? onSelected(new Set()) : setActive(-1)) },
    ],
    !phone && rows.length > 0,
  );

  if (phone) {
    return (
      <div>
        <ul className="divide-y divide-line">
          {rows.map((record) => (
            <li key={record.id}>
              <Link
                to={recordPath(entity, record.id)}
                className="flex min-h-14 flex-col justify-center px-4 py-2 active:bg-fill"
              >
                <span className="truncate text-base font-medium">{record.name}</span>
                <span className="flex min-h-5 min-w-0 items-center gap-1.5 truncate text-sm text-muted">
                  {props.phoneLine(record)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {props.footer}
      </div>
    );
  }

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const width = CHECK_WIDTH + columns.reduce((sum, column) => sum + column.width, 0);
  const sticky =
    "sticky z-10 bg-bg group-hover:bg-fill group-data-[active=true]:bg-fill group-data-[selected=true]:bg-accent-soft";

  return (
    <div>
      <table
        className="w-full border-separate border-spacing-0 text-sm"
        style={{ minWidth: width, tableLayout: "fixed" }}
      >
        <colgroup>
          <col style={{ width: CHECK_WIDTH }} />
          {columns.map((column) => (
            <col key={column.key} style={{ width: column.width }} />
          ))}
          <col />
        </colgroup>
        <thead>
          <tr>
            <th
              scope="col"
              className="sticky top-0 left-0 z-30 h-8 border-b border-line bg-bg px-3 text-left"
            >
              {canWrite && (
                <input
                  type="checkbox"
                  aria-label="Select all rows"
                  className={checkbox}
                  checked={allSelected}
                  onChange={() => onSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)))}
                />
              )}
            </th>
            {columns.map((column, index) => {
              const sorted = props.sort === column.key;
              const numeric = column.kind === "money" || column.kind === "number";
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={sorted ? (props.dir === "desc" ? "descending" : "ascending") : undefined}
                  className={cn(
                    "sticky top-0 z-20 h-8 border-b border-line bg-bg px-3 text-xs font-medium text-muted",
                    numeric ? "text-right" : "text-left",
                    index === 0 && "z-30",
                  )}
                  style={index === 0 ? { left: CHECK_WIDTH } : undefined}
                >
                  {column.sortable ? (
                    <button
                      type="button"
                      onClick={() => props.onSort(column.key)}
                      className={cn(
                        "inline-flex max-w-full items-center gap-1 hover:text-fg",
                        sorted && "text-fg",
                      )}
                    >
                      <span className="truncate">{column.label}</span>
                      {sorted &&
                        (props.dir === "desc" ? (
                          <ArrowDown aria-hidden className="size-3 shrink-0" />
                        ) : (
                          <ArrowUp aria-hidden className="size-3 shrink-0" />
                        ))}
                    </button>
                  ) : (
                    <span className="block truncate">{column.label}</span>
                  )}
                </th>
              );
            })}
            <th aria-hidden className="sticky top-0 z-20 border-b border-line bg-bg" />
          </tr>
        </thead>
        <tbody ref={body}>
          {rows.map((record, rowIndex) => (
            <tr
              key={record.id}
              data-active={rowIndex === active}
              data-selected={selected.has(record.id)}
              onClick={() => setActive(rowIndex)}
              className="group hover:bg-fill data-[active=true]:bg-fill data-[selected=true]:bg-accent-soft"
            >
              <td className={cn(sticky, "left-0 border-b border-line px-3")}>
                {canWrite && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${record.name}`}
                    className={cn(
                      checkbox,
                      "opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100 checked:opacity-100 focus-visible:opacity-100",
                    )}
                    checked={selected.has(record.id)}
                    onChange={() => toggle(record.id)}
                  />
                )}
              </td>
              {columns.map((column, index) =>
                column.kind === "name" ? (
                  <td
                    key={column.key}
                    className={cn(sticky, "border-b border-line", index === 0 && "border-r")}
                    style={{ left: CHECK_WIDTH }}
                  >
                    <Link
                      to={recordPath(entity, record.id)}
                      className="flex h-9 items-center px-3 font-medium hover:underline focus-visible:outline-offset-[-2px]"
                    >
                      <span className="truncate">{record.name}</span>
                    </Link>
                  </td>
                ) : (
                  <td key={column.key} className="border-b border-line p-0">
                    <EditableField
                      field={column}
                      record={record}
                      variant="cell"
                      readOnly={!canWrite}
                      editing={editing?.id === record.id && editing.key === column.key}
                      onEditing={(on) => {
                        if (on) {
                          setActive(rowIndex);
                          setEditing({ id: record.id, key: column.key });
                        } else {
                          setEditing((current) =>
                            current?.id === record.id && current.key === column.key ? null : current,
                          );
                        }
                      }}
                      onCommit={(change) => props.onChange(record, change)}
                      onTab={(back) => {
                        const at = editable.findIndex((other) => other.key === column.key);
                        const next = editable[at + (back ? -1 : 1)];
                        setEditing(next ? { id: record.id, key: next.key } : null);
                      }}
                    />
                  </td>
                ),
              )}
              <td aria-hidden className="border-b border-line" />
            </tr>
          ))}
        </tbody>
      </table>
      {props.footer}
    </div>
  );
}
