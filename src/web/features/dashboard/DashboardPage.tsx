import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import type { Dashboard } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { PageHeader, Segmented, Skeleton } from "../../components/Bits";
import { NativeSelect } from "../../components/Form";
import { EmptyState } from "../../components/States";
import { apiGet } from "../../lib/api";
import { cn } from "../../lib/cn";
import { formatMoney, formatNumber } from "../../lib/format";

type Period = "30" | "90" | "365";
type Measure = "value" | "count";
type Unit = "day" | "week" | "month";

interface Bucket {
  key: string;
  /** The short text below the chart. */
  label: string;
  /** The full text for the tooltip and the table. */
  title: string;
  won: number;
  wonValue: number;
  lost: number;
  lostValue: number;
}

const DAY = 86_400_000;
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const text = (ms: number, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(ms);

/**
 * Puts the days of the period into the columns of the chart. A short period has one column for each day,
 * a longer period one for each week, a year one for each month. A column without a deal stays in the list.
 */
function toBuckets(data: Dashboard): { unit: Unit; buckets: Bucket[] } {
  const unit: Unit = data.days <= 31 ? "day" : data.days <= 92 ? "week" : "month";
  const from = utc(data.from);
  const to = utc(data.to);
  const keyOf = (ms: number): string => {
    if (unit === "day") return dayOf(ms);
    if (unit === "month") return dayOf(ms).slice(0, 7);
    // A week starts on Monday.
    return dayOf(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY);
  };
  const map = new Map<string, Bucket>();
  for (let ms = from; ms <= to; ms += DAY) {
    const key = keyOf(ms);
    if (map.has(key)) continue;
    const short = text(ms, unit === "month" ? { month: "short" } : { month: "short", day: "numeric" });
    const title =
      unit === "day"
        ? text(ms, { weekday: "short", month: "short", day: "numeric" })
        : unit === "week"
          ? `Week of ${short}`
          : text(ms, { month: "long", year: "numeric" });
    map.set(key, { key, label: short, title, won: 0, wonValue: 0, lost: 0, lostValue: 0 });
  }
  for (const day of data.closed) {
    const bucket = map.get(keyOf(utc(day.day)));
    if (!bucket) continue;
    bucket.won += day.won;
    bucket.wonValue += day.wonValue;
    bucket.lost += day.lost;
    bucket.lostValue += day.lostValue;
  }
  return { unit, buckets: [...map.values()] };
}

/** A round distance between the lines of the value axis: 1, 2 or 5 times a power of ten. */
function niceStep(range: number, lines = 4): number {
  const raw = Math.max(range / lines, 1);
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((n) => n * power).find((step) => step >= raw) ?? 10 * power;
}

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface">
      <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <div className="ml-auto flex items-center gap-3">{action}</div>
      </div>
      <div className="px-4 pb-4">{children}</div>
    </section>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="bg-surface px-4 py-3">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tracking-tight tabular">{value}</dd>
      <dd className="mt-0.5 text-xs text-muted tabular">{note}</dd>
    </div>
  );
}

function Key({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted">
      <span aria-hidden className={cn("size-2.5 rounded-[2px]", className)} />
      {children}
    </span>
  );
}

/** One bar for each stage. The stages have an order, so all bars have the same colour. */
function StageBars({ stages, currency }: { stages: Dashboard["stages"]; currency: string }) {
  const max = Math.max(...stages.map((stage) => stage.value), 0);
  if (stages.every((stage) => stage.count === 0)) {
    return <p className="py-6 text-center text-sm text-muted">This pipeline has no open deals.</p>;
  }
  return (
    <ul className="space-y-px">
      {stages.map((stage) => (
        <li
          key={stage.stageId}
          className="-mx-2 grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 hover:bg-fill sm:grid-cols-[minmax(5rem,9rem)_1fr_auto]"
        >
          <span className="min-w-0 truncate text-sm">{stage.name}</span>
          <span
            aria-hidden
            className="flex h-3 items-center border-l border-line-strong max-sm:order-last max-sm:col-span-2"
          >
            <span
              className="h-full rounded-r-[4px] bg-accent"
              style={{
                width: max > 0 ? `${(stage.value / max) * 100}%` : 0,
                minWidth: stage.value > 0 ? 2 : 0,
              }}
            />
          </span>
          <span className="text-right text-sm tabular">
            <span className="font-medium">{formatMoney(stage.value, currency)}</span>
            <span className="ml-2 inline-block min-w-14 text-muted">
              {formatNumber(stage.count)} {stage.count === 1 ? "deal" : "deals"}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Deals won go up from the line, deals lost go down. The two directions have one scale. */
function ClosedChart({
  buckets,
  measure,
  currency,
}: {
  buckets: Bucket[];
  measure: Measure;
  currency: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const won = (b: Bucket) => (measure === "value" ? b.wonValue : b.won);
  const lost = (b: Bucket) => (measure === "value" ? b.lostValue : b.lost);
  const show = (n: number, compact = false) =>
    measure === "value" ? formatMoney(n, currency, compact) : formatNumber(n);
  const maxWon = Math.max(0, ...buckets.map(won));
  const maxLost = Math.max(0, ...buckets.map(lost));
  const step = niceStep(maxWon + maxLost);
  const top = Math.max(Math.ceil(maxWon / step) * step, step);
  const bottom = Math.ceil(maxLost / step) * step;
  const range = top + bottom;
  const ticks: number[] = [];
  for (let value = top; value >= -bottom; value -= step) ticks.push(value);
  const y = (value: number) => `${((top - value) / range) * 100}%`;
  const n = buckets.length;
  // One label for each column does not fit. A phone shows 5 labels at most, a wide screen 13.
  const every = (most: number) => Math.max(1, Math.ceil(n / most));
  const current = active === null ? undefined : buckets[active];

  return (
    <div className="flex gap-2">
      <div aria-hidden className="relative h-48 w-11 shrink-0 text-right text-[11px] text-muted tabular">
        {ticks.map((value) => (
          <span key={value} className="absolute right-0 -translate-y-1/2" style={{ top: y(value) }}>
            {show(Math.abs(value), true)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative h-48" onPointerLeave={() => setActive(null)}>
          {ticks.map((value) => (
            <span
              key={value}
              aria-hidden
              className={cn("absolute inset-x-0 h-px", value === 0 ? "z-10 bg-line-strong" : "bg-line")}
              style={{ top: y(value) }}
            />
          ))}
          <ul className="absolute inset-0 flex">
            {buckets.map((bucket, index) => {
              const up = won(bucket);
              const down = lost(bucket);
              const empty = bucket.won === 0 && bucket.lost === 0;
              return (
                <li key={bucket.key} className="relative min-w-0 flex-1">
                  <button
                    type="button"
                    tabIndex={empty ? -1 : 0}
                    aria-label={`${bucket.title}: ${bucket.won} won, ${formatMoney(bucket.wonValue, currency)}. ${bucket.lost} lost, ${formatMoney(bucket.lostValue, currency)}.`}
                    onPointerEnter={() => setActive(index)}
                    onFocus={() => setActive(index)}
                    onBlur={() => setActive(null)}
                    className={cn(
                      "absolute inset-0 flex cursor-default justify-center rounded-sm outline-offset-0",
                      active === index && "bg-fill",
                    )}
                  >
                    {up > 0 && (
                      <span
                        className="absolute w-[calc(100%-2px)] max-w-6 rounded-t-[4px] bg-accent"
                        style={{
                          bottom: `calc(${(bottom / range) * 100}% + 1px)`,
                          height: `max(2px, calc(${(up / range) * 100}% - 1px))`,
                        }}
                      />
                    )}
                    {down > 0 && (
                      <span
                        className="absolute w-[calc(100%-2px)] max-w-6 rounded-b-[4px] bg-chart-quiet"
                        style={{
                          top: `calc(${(top / range) * 100}% + 1px)`,
                          height: `max(2px, calc(${(down / range) * 100}% - 1px))`,
                        }}
                      />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {current && active !== null && (
            <div
              role="status"
              className={cn(
                "pointer-events-none absolute bottom-full z-20 mb-1 min-w-40 rounded-md border border-line-strong bg-surface px-2.5 py-2 text-xs shadow-pop",
                active < n / 3 ? "" : active > (2 * n) / 3 ? "-translate-x-full" : "-translate-x-1/2",
              )}
              style={{
                left: `${((active + (active < n / 3 ? 0 : active > (2 * n) / 3 ? 1 : 0.5)) / n) * 100}%`,
              }}
            >
              <p className="mb-1 font-medium text-muted">{current.title}</p>
              {(
                [
                  ["Won", "bg-accent", current.won, current.wonValue],
                  ["Lost", "bg-chart-quiet", current.lost, current.lostValue],
                ] as const
              ).map(([name, color, count, value]) => (
                <p key={name} className="flex items-center gap-2 tabular">
                  <span aria-hidden className={cn("h-0.5 w-3 rounded-full", color)} />
                  <span className="font-semibold text-fg">{formatMoney(value, currency)}</span>
                  <span className="text-muted">
                    {name} · {formatNumber(count)} {count === 1 ? "deal" : "deals"}
                  </span>
                </p>
              ))}
            </div>
          )}
        </div>
        <ul aria-hidden className="mt-1.5 flex text-[11px] text-muted">
          {buckets.map((bucket, index) => (
            <li key={bucket.key} className="flex min-w-0 flex-1 justify-center">
              <span
                className={cn(
                  "w-0 justify-center whitespace-nowrap",
                  index % every(5) === 0 ? "flex" : "hidden",
                  index % every(13) === 0 ? "md:flex" : "md:hidden",
                )}
              >
                {bucket.label}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const th = "px-3 py-1.5 font-medium whitespace-nowrap";
const td = "px-3 py-1.5 tabular whitespace-nowrap";

function ClosedTable({ buckets, unit, currency }: { buckets: Bucket[]; unit: Unit; currency: string }) {
  const rows = buckets.filter((bucket) => bucket.won > 0 || bucket.lost > 0);
  return (
    <div
      // A keyboard user scrolls this area with the arrow keys.
      tabIndex={0}
      role="region"
      aria-label="Deals won and lost, as a table"
      className="max-h-64 overflow-auto rounded-md border border-line scroll-thin"
    >
      <table className="w-full text-sm">
        <caption className="sr-only">Deals won and lost in the period</caption>
        <thead className="sticky top-0 bg-surface">
          <tr className="border-b border-line text-left text-xs text-muted">
            <th scope="col" className={th}>
              {unit === "day" ? "Day" : unit === "week" ? "Week" : "Month"}
            </th>
            <th scope="col" className={cn(th, "text-right")}>
              Won
            </th>
            <th scope="col" className={cn(th, "text-right")}>
              Won value
            </th>
            <th scope="col" className={cn(th, "text-right")}>
              Lost
            </th>
            <th scope="col" className={cn(th, "text-right")}>
              Lost value
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((bucket) => (
            <tr key={bucket.key} className="border-b border-line last:border-b-0">
              <th scope="row" className={cn(td, "text-left font-normal")}>
                {bucket.title}
              </th>
              <td className={cn(td, "text-right")}>{formatNumber(bucket.won)}</td>
              <td className={cn(td, "text-right")}>{formatMoney(bucket.wonValue, currency)}</td>
              <td className={cn(td, "text-right")}>{formatNumber(bucket.lost)}</td>
              <td className={cn(td, "text-right")}>{formatMoney(bucket.lostValue, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function UserTable({ users, currency }: { users: Dashboard["users"]; currency: string }) {
  const boot = useBoot();
  const rows = users
    .map((user) => ({ ...user, total: user.note + user.call + user.meeting + user.email }))
    .filter((user) => user.total > 0 || user.won > 0)
    .sort((a, b) => b.total - a.total || b.wonValue - a.wonValue);
  const max = Math.max(...rows.map((row) => row.total), 1);
  if (rows.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted">No member logged an activity in this period.</p>
    );
  }
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label="Activity by member"
      className="-mx-4 overflow-x-auto scroll-thin"
    >
      <table className="w-full min-w-[40rem] text-sm">
        <caption className="sr-only">Timeline entries and deals won, for each member</caption>
        <thead>
          <tr className="border-b border-line text-left text-xs text-muted">
            <th scope="col" className={cn(th, "pl-4")}>
              Member
            </th>
            {["Notes", "Calls", "Meetings", "Emails"].map((label) => (
              <th key={label} scope="col" className={cn(th, "text-right")}>
                {label}
              </th>
            ))}
            <th scope="col" className={th}>
              All activity
            </th>
            <th scope="col" className={cn(th, "text-right")}>
              Deals won
            </th>
            <th scope="col" className={cn(th, "pr-4 text-right")}>
              Won value
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.userId} className="border-b border-line last:border-b-0 hover:bg-fill">
              <th scope="row" className={cn(td, "max-w-48 truncate pl-4 text-left font-medium")}>
                {boot.userById(row.userId)?.name ?? "A former member"}
              </th>
              <td className={cn(td, "text-right")}>{formatNumber(row.note)}</td>
              <td className={cn(td, "text-right")}>{formatNumber(row.call)}</td>
              <td className={cn(td, "text-right")}>{formatNumber(row.meeting)}</td>
              <td className={cn(td, "text-right")}>{formatNumber(row.email)}</td>
              <td className={td}>
                <span className="flex items-center gap-2">
                  <span className="w-8 text-right font-medium">{formatNumber(row.total)}</span>
                  <span aria-hidden className="flex h-2 w-24 border-l border-line-strong">
                    <span
                      className="h-full rounded-r-[3px] bg-accent"
                      style={{ width: `${(row.total / max) * 100}%`, minWidth: row.total > 0 ? 2 : 0 }}
                    />
                  </span>
                </span>
              </td>
              <td className={cn(td, "text-right")}>{formatNumber(row.won)}</td>
              <td className={cn(td, "pr-4 text-right")}>{formatMoney(row.wonValue, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The numbers of one pipeline: open value by stage, deals won and lost, and the activity of each member. */
export function DashboardPage() {
  const boot = useBoot();
  const currency = boot.workspace.currency;
  const [pipelineId, setPipelineId] = useState(boot.activePipelines[0]?.id ?? "");
  const [period, setPeriod] = useState<Period>("90");
  const [measure, setMeasure] = useState<Measure>("value");
  const [table, setTable] = useState(false);
  const tz = -new Date().getTimezoneOffset();
  const query = useQuery({
    queryKey: ["dashboard", pipelineId, period, tz],
    queryFn: ({ signal }) =>
      apiGet<Dashboard>("/dashboard", { pipelineId, days: Number(period), tz }, signal),
    enabled: pipelineId !== "",
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const data = query.data;
  const series = useMemo(() => (data ? toBuckets(data) : null), [data]);

  let body: ReactNode;
  if (pipelineId === "") {
    body = <EmptyState title="No pipeline">An admin makes the first pipeline in Settings.</EmptyState>;
  } else if (query.isError && !data) {
    body = <EmptyState title="The dashboard did not load">{query.error.message}</EmptyState>;
  } else if (!data || !series) {
    body = (
      <div aria-busy className="space-y-3">
        <Skeleton className="h-20 w-full rounded-lg" />
        <Skeleton className="h-56 w-full rounded-lg" />
        <Skeleton className="h-56 w-full rounded-lg" />
      </div>
    );
  } else {
    const open = data.stages.reduce((sum, stage) => sum + stage.value, 0);
    const openCount = data.stages.reduce((sum, stage) => sum + stage.count, 0);
    const sum = (pick: (bucket: Bucket) => number) => series.buckets.reduce((n, b) => n + pick(b), 0);
    const won = sum((b) => b.won);
    const lost = sum((b) => b.lost);
    const span = period === "365" ? "the last 12 months" : `the last ${period} days`;
    const deals = (n: number) => `${formatNumber(n)} ${n === 1 ? "deal" : "deals"}`;
    const closedEmpty = won === 0 && lost === 0;
    body = (
      <div className={cn("space-y-4 transition-opacity", query.isPlaceholderData && "opacity-60")}>
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-4">
          <Tile
            label="Open pipeline"
            value={formatMoney(open, currency, open >= 1e9)}
            note={`${deals(openCount)} open now`}
          />
          <Tile
            label="Won"
            value={formatMoney(
              sum((b) => b.wonValue),
              currency,
              true,
            )}
            note={`${deals(won)} in ${span}`}
          />
          <Tile
            label="Lost"
            value={formatMoney(
              sum((b) => b.lostValue),
              currency,
              true,
            )}
            note={`${deals(lost)} in ${span}`}
          />
          <Tile
            label="Win rate"
            value={won + lost === 0 ? "—" : `${Math.round((won / (won + lost)) * 100)}%`}
            note={won + lost === 0 ? "No deal closed" : `${formatNumber(won)} of ${deals(won + lost)} closed`}
          />
        </dl>

        <Card title="Open pipeline by stage">
          <StageBars stages={data.stages} currency={currency} />
        </Card>

        <Card
          title="Deals won and lost"
          action={
            !closedEmpty && (
              <>
                {!table && (
                  <span className="flex gap-3 max-sm:hidden">
                    <Key className="bg-accent">Won</Key>
                    <Key className="bg-chart-quiet">Lost</Key>
                  </span>
                )}
                {!table && (
                  <Segmented
                    label="Measure"
                    value={measure}
                    options={[
                      { value: "value", label: "Value" },
                      { value: "count", label: "Deals" },
                    ]}
                    onChange={setMeasure}
                  />
                )}
                <Segmented
                  label="Show as"
                  value={table ? "table" : "chart"}
                  options={[
                    { value: "chart", label: "Chart" },
                    { value: "table", label: "Table" },
                  ]}
                  onChange={(next) => setTable(next === "table")}
                />
              </>
            )
          }
        >
          {closedEmpty ? (
            <p className="py-6 text-center text-sm text-muted">No deal closed in {span}.</p>
          ) : table ? (
            <ClosedTable buckets={series.buckets} unit={series.unit} currency={currency} />
          ) : (
            <>
              <span className="mb-3 flex gap-3 sm:hidden">
                <Key className="bg-accent">Won</Key>
                <Key className="bg-chart-quiet">Lost</Key>
              </span>
              <div className="pt-2">
                <ClosedChart buckets={series.buckets} measure={measure} currency={currency} />
              </div>
            </>
          )}
        </Card>

        <Card title="Activity by member">
          <UserTable users={data.users} currency={currency} />
        </Card>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Dashboard" />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-5xl space-y-4 px-4 py-5 md:px-6">
          {pipelineId !== "" && (
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Period"
                value={period}
                options={[
                  { value: "30", label: "30 days" },
                  { value: "90", label: "90 days" },
                  { value: "365", label: "12 months" },
                ]}
                onChange={setPeriod}
              />
              {boot.activePipelines.length > 1 && (
                <NativeSelect
                  aria-label="Pipeline"
                  className="w-auto"
                  value={pipelineId}
                  onChange={(event) => setPipelineId(event.target.value)}
                >
                  {boot.activePipelines.map((pipeline) => (
                    <option key={pipeline.id} value={pipeline.id}>
                      {pipeline.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </div>
          )}
          {body}
        </div>
      </div>
    </div>
  );
}
