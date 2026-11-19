import { ListFilter, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Condition, Filter, FilterOp } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Button, IconButton } from "../../components/Button";
import { Input, NativeSelect } from "../../components/Form";
import { PickerPopover, RecordSelect } from "../../components/Pickers";
import { useDebounced } from "../../lib/hooks";
import { moneyInputText, parseMoney } from "../../lib/format";
import { useRecord } from "../../lib/records";
import {
  countConditions,
  dayOf,
  fromDraft,
  needsValue,
  opLabel,
  startOfDay,
  toDraft,
  type FilterDraft,
  type FilterField,
} from "./filters";

interface ValueProps {
  field: FilterField;
  value: Condition["value"];
  onChange: (value: Condition["value"]) => void;
  autoFocus: boolean;
}

function CompanyValue({ value, onChange }: ValueProps) {
  const id = typeof value === "string" ? value : "";
  const record = useRecord("company", id);
  return (
    <RecordSelect
      entity="company"
      value={id ? { id, name: record.data?.name ?? "…" } : null}
      onChange={(picked) => onChange(picked?.id)}
    />
  );
}

function MoneyValue({ value, onChange, autoFocus }: ValueProps) {
  const currency = useBoot().workspace.currency;
  const [text, setText] = useState(typeof value === "number" ? moneyInputText(value, currency) : "");
  return (
    <Input
      aria-label="Value"
      inputMode="decimal"
      autoFocus={autoFocus}
      value={text}
      placeholder="Amount"
      onChange={(event) => {
        setText(event.target.value);
        const amount = event.target.value.trim() === "" ? null : parseMoney(event.target.value, currency);
        onChange(amount ?? undefined);
      }}
    />
  );
}

function ValueControl(props: ValueProps) {
  const { field, value, onChange, autoFocus } = props;
  switch (field.shape) {
    case "company":
      return <CompanyValue {...props} />;
    case "money":
      return <MoneyValue {...props} />;
    case "number":
      return (
        <Input
          aria-label="Value"
          type="number"
          step="any"
          autoFocus={autoFocus}
          value={typeof value === "number" ? value : ""}
          onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))}
        />
      );
    case "date":
      return (
        <Input
          aria-label="Value"
          type="date"
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
    case "time":
      return (
        <Input
          aria-label="Value"
          type="date"
          value={typeof value === "number" ? dayOf(value) : ""}
          onChange={(event) => onChange(startOfDay(event.target.value))}
        />
      );
    case "choice":
    case "multi":
      return (
        <NativeSelect
          aria-label="Value"
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || undefined)}
        >
          <option value="">Select…</option>
          {field.options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      );
    default:
      return (
        <Input
          aria-label="Value"
          autoFocus={autoFocus}
          maxLength={200}
          value={typeof value === "string" ? value : ""}
          placeholder="Text"
          onChange={(event) => onChange(event.target.value)}
        />
      );
  }
}

function Row({
  row,
  fields,
  isNew,
  onChange,
  onRemove,
}: {
  row: Condition;
  fields: FilterField[];
  isNew: boolean;
  onChange: (row: Condition) => void;
  onRemove: () => void;
}) {
  const field = fields.find((f) => f.key === row.field);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] items-center gap-1.5 md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1.3fr)_auto]">
      {field ? (
        <>
          <NativeSelect
            aria-label="Field"
            value={field.key}
            className="max-md:order-1 max-md:col-span-2"
            onChange={(event) => {
              const next = fields.find((f) => f.key === event.target.value);
              if (next) onChange({ field: next.key, op: next.ops[0] ?? "eq" });
            }}
          >
            {fields.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label="Condition"
            value={row.op}
            className="max-md:order-3"
            onChange={(event) => {
              const op = event.target.value as FilterOp;
              onChange(needsValue(op) ? { ...row, op } : { field: row.field, op });
            }}
          >
            {field.ops.map((op) => (
              <option key={op} value={op}>
                {opLabel(field, op)}
              </option>
            ))}
          </NativeSelect>
          <div className="min-w-0 max-md:order-4 max-md:col-span-2">
            {needsValue(row.op) && (
              <ValueControl
                key={field.key}
                field={field}
                value={row.value}
                autoFocus={isNew}
                onChange={(value) => onChange({ ...row, value })}
              />
            )}
          </div>
        </>
      ) : (
        <p className="col-span-2 min-w-0 text-sm text-muted md:col-span-3">
          A field that the workspace no longer has.
        </p>
      )}
      <IconButton label="Remove the condition" onClick={onRemove} className="max-md:order-2">
        <X className="size-4" />
      </IconButton>
    </li>
  );
}

function Panel({
  applied,
  fields,
  onApply,
}: {
  applied: Filter | undefined;
  fields: FilterField[];
  onApply: (filter: Filter) => void;
}) {
  const [draft, setDraft] = useState<FilterDraft | null>(() => toDraft(applied));
  const [fresh, setFresh] = useState(-1);
  const debounced = useDebounced(draft, 250);
  const sent = useRef(draft ? JSON.stringify(fromDraft(draft)) : "");
  const latest = useRef(draft);
  latest.current = draft;
  const apply = useRef(onApply);
  apply.current = onApply;

  const send = (value: FilterDraft | null) => {
    if (!value) return;
    const next = fromDraft(value);
    const text = JSON.stringify(next);
    if (text === sent.current) return;
    sent.current = text;
    apply.current(next);
  };
  useEffect(() => send(debounced), [debounced]);
  // The panel can close before the wait ends. The last change still counts.
  useEffect(() => () => send(latest.current), []);

  if (!draft) {
    return (
      <div className="space-y-3 p-3">
        <p className="text-sm text-muted">
          This filter has nested groups. Such a filter comes from the API. You can use it, or clear it and
          build a new filter here.
        </p>
        <Button onClick={() => setDraft({ mode: "and", rows: [] })}>Clear the filter</Button>
      </div>
    );
  }
  const first = fields[0];
  const setRows = (rows: Condition[]) => setDraft({ ...draft, rows });
  return (
    <div className="space-y-3 p-3">
      {draft.rows.length === 0 ? (
        <p className="text-sm text-muted">No conditions. The list shows all records.</p>
      ) : (
        <ul aria-label="Conditions" className="space-y-1.5 max-md:space-y-3">
          {draft.rows.map((row, index) => (
            <Row
              key={index}
              row={row}
              fields={fields}
              isNew={index === fresh}
              onChange={(next) => setRows(draft.rows.map((other, i) => (i === index ? next : other)))}
              onRemove={() => {
                setFresh(-1);
                setRows(draft.rows.filter((_, i) => i !== index));
              }}
            />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          icon={<Plus className="size-4" />}
          disabled={!first || draft.rows.length >= 20}
          onClick={() => {
            if (!first) return;
            setFresh(draft.rows.length);
            setRows([...draft.rows, { field: first.key, op: first.ops[0] ?? "eq" }]);
          }}
        >
          Add a condition
        </Button>
        {draft.rows.length > 1 && (
          <NativeSelect
            aria-label="Match"
            value={draft.mode}
            className="w-auto"
            onChange={(event) => setDraft({ ...draft, mode: event.target.value === "or" ? "or" : "and" })}
          >
            <option value="and">Match all conditions</option>
            <option value="or">Match any condition</option>
          </NativeSelect>
        )}
        {draft.rows.length > 0 && (
          <Button variant="ghost" className="ml-auto" onClick={() => setRows([])}>
            Clear
          </Button>
        )}
      </div>
    </div>
  );
}

/** The button that opens the filter panel. A change applies after a short wait; there is no "Apply" step. */
export function FilterButton({
  filter,
  fields,
  onApply,
}: {
  filter: Filter | undefined;
  fields: FilterField[];
  onApply: (filter: Filter) => void;
}) {
  const [open, setOpen] = useState(false);
  const count = countConditions(filter);
  return (
    <PickerPopover
      open={open}
      onOpenChange={setOpen}
      width={600}
      align="end"
      trigger
      anchor={
        <Button
          variant={count > 0 ? "secondary" : "ghost"}
          size="sm"
          icon={<ListFilter className="size-3.5" />}
        >
          Filter
          {count > 0 && (
            <span className="rounded-sm bg-accent-soft px-1 text-xs text-accent-text tabular">
              {count}
              <span className="sr-only">{count === 1 ? " condition" : " conditions"}</span>
            </span>
          )}
        </Button>
      }
    >
      <Panel applied={filter} fields={fields} onApply={onApply} />
    </PickerPopover>
  );
}
