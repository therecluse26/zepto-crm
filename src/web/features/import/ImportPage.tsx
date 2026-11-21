import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, FileUp, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ENTITIES, IMPORT_BATCH_SIZE, type Entity } from "../../../shared/config";
import { uuidv7 } from "../../../shared/id";
import { guessMapping, importTargets, mappingIsComplete, REQUIRED_TARGETS } from "../../../shared/import";
import type {
  DateFormat,
  ImportCounts,
  ImportDuplicates,
  ImportOptions,
  ImportState,
  ImportVerdict,
} from "../../../shared/types";
import { useBoot } from "../../app/session";
import { Badge, PageHeader, Segmented } from "../../components/Bits";
import { Button } from "../../components/Button";
import { Field, NativeSelect } from "../../components/Form";
import { Spinner } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { ApiError, apiGet, apiPost } from "../../lib/api";
import { cn } from "../../lib/cn";
import { csvText, downloadFile } from "../../lib/csv";
import { formatDateTime, formatNumber } from "../../lib/format";
import { ENTITY_PATH, ENTITY_WORDS } from "../../lib/records";
import type { ParsedCsv, ParseFailure } from "./csv.worker";

export interface ImportSearch {
  entity?: Entity;
}

export function parseImportSearch(search: Record<string, unknown>): ImportSearch {
  const entity = ENTITIES.find((e) => e === search.entity);
  return entity ? { entity } : {};
}

interface Sheet {
  fileName: string;
  headers: string[];
  rows: string[][];
}

interface ImportList {
  items: ImportState[];
  writesToday: number;
  dailyCap: number;
}

const IMPORTS_KEY = ["imports"] as const;
const MAX_ROWS = 1_000_000;

function readCsv(file: File): Promise<Sheet> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./csv.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<ParsedCsv | ParseFailure>) => {
      worker.terminate();
      if (event.data.ok) resolve({ fileName: file.name, headers: event.data.headers, rows: event.data.rows });
      else reject(new Error(event.data.message));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("The file cannot be read."));
    };
    worker.postMessage(file);
  });
}

/** The cells of one row, by the key of their import target. */
function toCells(sheet: Sheet, mapping: Record<string, string>, row: string[]): Record<string, string> {
  const cells: Record<string, string> = {};
  sheet.headers.forEach((header, index) => {
    const target = mapping[header];
    const value = (row[index] ?? "").trim();
    if (target && value !== "") cells[target] = value.slice(0, 4000);
  });
  return cells;
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** A numbered part of the page. The last screen has one part and no number. */
function Step({ n, title, children }: { n?: number; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`step-${n ?? 0}`} className="space-y-4">
      <h2 id={`step-${n ?? 0}`} className="flex items-center gap-2 text-base font-semibold">
        {n !== undefined && (
          <span className="flex size-6 items-center justify-center rounded-full bg-fill-strong text-xs tabular text-muted">
            {n}
          </span>
        )}
        {title}
      </h2>
      {children}
    </section>
  );
}

const ACTION: Record<
  ImportVerdict["action"],
  { label: string; tone: "success" | "accent" | "neutral" | "danger" }
> = {
  create: { label: "Create", tone: "success" },
  update: { label: "Update", tone: "accent" },
  skip: { label: "Skip", tone: "neutral" },
  error: { label: "Error", tone: "danger" },
};

function Counts({ counts }: { counts: ImportCounts }) {
  const items: [string, number, string][] = [
    ["Created", counts.created, "text-success"],
    ["Updated", counts.updated, "text-accent-text"],
    ["Skipped", counts.skipped, "text-muted"],
    ["Errors", counts.failed, counts.failed > 0 ? "text-danger" : "text-muted"],
  ];
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
      {items.map(([label, value, color]) => (
        <div key={label} className="bg-surface px-4 py-3">
          <dt className="text-xs font-medium text-muted">{label}</dt>
          <dd className={cn("mt-0.5 text-xl font-semibold tabular", color)}>{formatNumber(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

const STATUS: Record<
  ImportState["status"],
  { label: string; tone: "success" | "accent" | "neutral" | "warning" }
> = {
  running: { label: "Not complete", tone: "accent" },
  paused: { label: "Waits for the next day", tone: "warning" },
  done: { label: "Complete", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export function ImportPage() {
  const boot = useBoot();
  const search = useSearch({ strict: false });
  const navigate = useNavigate();
  const client = useQueryClient();
  const entity: Entity = search.entity ?? "person";
  const words = ENTITY_WORDS[entity];

  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [duplicates, setDuplicates] = useState<ImportDuplicates>("skip");
  const [dateFormat, setDateFormat] = useState<DateFormat>("mdy");
  const [ownerId, setOwnerId] = useState<string>(boot.user.id);
  const [pipelineId, setPipelineId] = useState<string>(boot.activePipelines[0]?.id ?? "");
  /** An import that is not complete and that the user wants to continue with the same file. */
  const [resume, setResume] = useState<ImportState | null>(null);
  const [state, setState] = useState<ImportState | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const stop = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  const recent = useQuery({ queryKey: IMPORTS_KEY, queryFn: () => apiGet<ImportList>("/imports") });
  const targets = useMemo(() => importTargets(entity, boot.fields), [entity, boot.fields]);
  const mapped = Object.values(mapping);
  const complete = mappingIsComplete(entity, mapped);
  const options: ImportOptions = useMemo(
    () => ({
      mapping,
      duplicates: entity === "deal" ? "create" : duplicates,
      dateFormat,
      ownerId: ownerId === "" ? null : ownerId,
      pipelineId: entity === "deal" && pipelineId !== "" ? pipelineId : null,
    }),
    [mapping, duplicates, dateFormat, ownerId, pipelineId, entity],
  );
  const hasDate = mapped.some(
    (key) =>
      key === "expectedCloseDate" ||
      boot.fields.some((field) => `custom.${field.id}` === key && field.type === "date"),
  );

  const reset = (next: Entity = entity) => {
    stop.current = true;
    setSheet(null);
    setFileError(null);
    setMapping({});
    setResume(null);
    setState(null);
    setSendError(null);
    if (next !== entity) void navigate({ to: "/import", search: { entity: next } });
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    setReading(true);
    try {
      const parsed = await readCsv(file);
      if (parsed.rows.length > MAX_ROWS) {
        throw new Error(
          `The file has more than ${formatNumber(MAX_ROWS)} rows. Divide it into smaller files.`,
        );
      }
      if (resume) {
        if (parsed.rows.length !== resume.totalRows) {
          throw new Error(
            `This file has ${formatNumber(parsed.rows.length)} rows. The import started with ${formatNumber(resume.totalRows)} rows. Select the same file.`,
          );
        }
        const missing = Object.keys(resume.options.mapping).filter((h) => !parsed.headers.includes(h));
        if (missing.length > 0) {
          throw new Error(`This file does not have the column “${missing[0]}”. Select the same file.`);
        }
        setSheet(parsed);
        setMapping(resume.options.mapping);
        setState(resume);
      } else {
        setSheet(parsed);
        setMapping(guessMapping(parsed.headers, targets));
      }
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "The file cannot be read.");
    } finally {
      setReading(false);
      if (input.current) input.current.value = "";
    }
  };

  const sample = useMemo(
    () =>
      sheet
        ? sheet.rows.slice(0, 20).map((row) => ({ id: uuidv7(), cells: toCells(sheet, mapping, row) }))
        : [],
    [sheet, mapping],
  );
  const preview = useQuery({
    queryKey: ["import-preview", entity, options, sheet?.fileName, sheet?.rows.length],
    queryFn: () =>
      apiPost<{ verdicts: ImportVerdict[]; counts: ImportCounts }>("/imports/preview", {
        entity,
        options,
        rows: sample,
      }),
    enabled: sheet !== null && state === null && complete && (entity !== "deal" || pipelineId !== ""),
    retry: false,
    staleTime: 0,
  });

  /** Sends the rows from `from.nextRow`, one batch after the other, until the end, a stop or a pause. */
  const send = async (from: ImportState, data: Sheet) => {
    stop.current = false;
    setSending(true);
    setSendError(null);
    let current = from;
    try {
      // `stop` changes while a request waits, so the loop reads it through a function.
      const stopped = () => stop.current;
      while (current.nextRow < current.totalRows && !stopped()) {
        const rows = data.rows
          .slice(current.nextRow, current.nextRow + IMPORT_BATCH_SIZE)
          .map((row) => ({ id: uuidv7(), cells: toCells(data, current.options.mapping, row) }));
        const body = { firstRow: current.nextRow, rows };
        let result: ImportState | null = null;
        // A lost connection is normal in a long import. The server applies a batch one time only.
        for (let attempt = 0; result === null; attempt++) {
          try {
            result = await apiPost<ImportState>(`/imports/${current.id}/batch`, body);
          } catch (error) {
            const fatal = error instanceof ApiError && error.status < 500 && error.status !== 429;
            if (fatal || attempt >= 4) throw error;
            await wait(1000 * 2 ** attempt);
          }
        }
        current = result;
        setState(result);
        if (result.status !== "running") break;
      }
    } catch (error) {
      setSendError(errorText(error));
    } finally {
      setSending(false);
      void client.invalidateQueries({ queryKey: IMPORTS_KEY });
      void client.invalidateQueries({ queryKey: ["list"] });
      void client.invalidateQueries({ queryKey: ["bootstrap"] });
      void client.invalidateQueries({ queryKey: ["board"] });
    }
  };

  const start = useMutation({
    mutationFn: (data: Sheet) =>
      apiPost<ImportState>("/imports", {
        id: uuidv7(),
        entity,
        fileName: data.fileName.slice(0, 200),
        totalRows: data.rows.length,
        options,
      }),
    onSuccess: (created, data) => {
      setState(created);
      void send(created, data);
    },
    onError: (error) => toast.error(new Error(errorText(error))),
  });

  const cancel = useMutation({
    mutationFn: (id: string) => apiPost<ImportState>(`/imports/${id}/cancel`),
    onSuccess: (result) => {
      stop.current = true;
      setState((current) => (current?.id === result.id ? result : current));
      void client.invalidateQueries({ queryKey: IMPORTS_KEY });
    },
    onError: (error) => toast.error(error),
  });

  // The browser asks before it closes a page that sends rows.
  useEffect(() => {
    if (!sending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sending]);
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

  const header = (
    <PageHeader title="Import">
      <Segmented
        label="Record type"
        value={entity}
        options={ENTITIES.map((e) => ({ value: e, label: ENTITY_WORDS[e].Many }))}
        onChange={(next) => {
          if (sending) return;
          reset(next);
        }}
      />
    </PageHeader>
  );
  const frame = (children: ReactNode) => (
    <div className="flex h-full flex-col">
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-4xl space-y-10 px-4 py-6 md:px-6">{children}</div>
      </div>
    </div>
  );

  // --- the import runs or is at its end ---------------------------------------------------------------
  if (state && sheet) {
    const percent = Math.floor((state.nextRow / state.totalRows) * 100);
    const ended = state.status === "done" || state.status === "cancelled";
    const listPath: string = "/" + ENTITY_PATH[state.entity];
    const waiting = state.status === "paused";
    const halted = !ended && !waiting && !sending;
    return frame(
      <Step title={state.status === "done" ? "The import is complete" : `Import of ${state.fileName}`}>
        <div className="space-y-2">
          <div
            role="progressbar"
            aria-label="Rows sent"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-2 overflow-hidden rounded-full bg-fill-strong"
          >
            <div
              className={cn(
                "h-full rounded-full transition-[width]",
                ended && state.status !== "done" ? "bg-subtle" : "bg-accent",
              )}
              style={{ width: `${percent}%` }}
            />
          </div>
          <p role="status" className="flex flex-wrap items-center gap-x-2 text-sm text-muted tabular">
            {sending && <Spinner className="size-3.5" />}
            <span>
              {formatNumber(state.nextRow)} of {formatNumber(state.totalRows)} rows
            </span>
            {state.status === "cancelled" && (
              <span>· The import was cancelled. The records that it made stay.</span>
            )}
            {halted && !sendError && <span>· Stopped. No row is lost.</span>}
          </p>
        </div>
        <Counts counts={state.counts} />

        {waiting && (
          <div className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
            <p className="font-medium text-fg">The import waits for the next day</p>
            <p className="mt-1 text-muted">
              Imports wrote {formatNumber(state.writesToday)} database rows today. The limit is{" "}
              {formatNumber(state.dailyCap)} rows for each day. The limit keeps the workspace inside the free
              Cloudflare plan and leaves room for normal work.
              {state.resumeAt !== null && <> You can continue after {formatDateTime(state.resumeAt)}.</>} Open
              this page again then and select the same file. No row is lost and no row is imported two times.
            </p>
          </div>
        )}
        {sendError && (
          <div role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
            <p className="font-medium text-fg">The import stopped</p>
            <p className="mt-1 text-muted">{sendError} No row is lost. You can continue.</p>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {sending && <Button onClick={() => (stop.current = true)}>Pause</Button>}
          {(halted || waiting) && (
            <Button variant="primary" onClick={() => void send(state, sheet)}>
              Continue
            </Button>
          )}
          {!ended && (
            <Button disabled={cancel.isPending} onClick={() => cancel.mutate(state.id)}>
              Cancel the import
            </Button>
          )}
          {ended && (
            <>
              <Link
                to={listPath}
                search={{
                  sort: "createdAt",
                  dir: "desc",
                  ...(state.entity === "deal" ? { view: "table" } : {}),
                }}
                className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent-hover max-md:h-10"
              >
                Show the {ENTITY_WORDS[state.entity].many}
              </Link>
              <Button onClick={() => reset()}>Import another file</Button>
            </>
          )}
        </div>

        {state.errors.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                Rows with an error
                {state.counts.failed > state.errors.length && (
                  <span className="font-normal text-muted"> · the first {state.errors.length}</span>
                )}
              </h3>
              <Button
                size="sm"
                onClick={() =>
                  downloadFile(
                    `import-errors-${state.fileName.replace(/\.csv$/i, "")}.csv`,
                    csvText(
                      ["Line", "Error", ...sheet.headers],
                      state.errors.map((e) => [String(e.row), e.message, ...(sheet.rows[e.row - 2] ?? [])]),
                    ),
                  )
                }
              >
                Download these rows
              </Button>
            </div>
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm">
              {state.errors.map((error) => (
                <li key={error.row} className="flex gap-3 px-3 py-1.5">
                  <span className="w-20 shrink-0 text-muted tabular">Line {formatNumber(error.row)}</span>
                  <span className="min-w-0">{error.message}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Step>,
    );
  }

  // --- step 1: the file -----------------------------------------------------------------------------
  if (!sheet) {
    const open = (recent.data?.items ?? []).filter((item) => item.entity === entity);
    return frame(
      <>
        <Step
          n={1}
          title={resume ? `Select “${resume.fileName}” again` : `Select a CSV file with ${words.many}`}
        >
          {resume && (
            <p className="text-sm text-muted">
              The import stopped at row {formatNumber(resume.nextRow)} of {formatNumber(resume.totalRows)}.
              The file stays on your computer, so the page needs it again.{" "}
              <button
                type="button"
                className="font-medium text-accent-text hover:underline"
                onClick={() => setResume(null)}
              >
                Start a new import
              </button>
            </p>
          )}
          <label
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void onFile(event.dataTransfer.files[0]);
            }}
            className="flex cursor-pointer flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-12 text-center hover:border-subtle has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent"
          >
            {reading ? <Spinner className="size-5" /> : <FileUp className="size-6 text-muted" />}
            <span className="text-sm font-medium">
              {reading ? "Reading the file…" : "Drop a CSV file here, or click to select a file"}
            </span>
            <span className="max-w-md text-sm text-muted">
              The first line has the column titles. Your browser reads the file and sends the rows in batches
              of {IMPORT_BATCH_SIZE}. A file with 50,000 rows works.
            </span>
            <input
              ref={input}
              type="file"
              accept=".csv,text/csv,text/plain"
              className="sr-only"
              aria-label="CSV file"
              disabled={reading}
              onChange={(event) => void onFile(event.target.files?.[0])}
            />
          </label>
          {fileError && (
            <p role="alert" className="text-sm text-danger">
              {fileError}
            </p>
          )}
        </Step>

        {open.length > 0 && (
          <section aria-labelledby="recent-imports" className="space-y-2">
            <h2 id="recent-imports" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Recent imports of {words.many}
            </h2>
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
              {open.map((item) => {
                const mine = item.userId === boot.user.id || boot.isAdmin;
                const canContinue = mine && (item.status === "running" || item.status === "paused");
                return (
                  <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1 truncate font-medium">{item.fileName}</span>
                    <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>
                    <span className="text-muted tabular">
                      {formatNumber(item.nextRow)} of {formatNumber(item.totalRows)} rows ·{" "}
                      {formatNumber(item.counts.created)} created
                      {item.counts.failed > 0 && ` · ${formatNumber(item.counts.failed)} errors`}
                    </span>
                    <span className="text-subtle max-md:hidden">
                      {boot.userById(item.userId)?.name ?? "A former user"} · {formatDateTime(item.createdAt)}
                    </span>
                    {canContinue && (
                      <Button size="sm" onClick={() => setResume(item)}>
                        Continue
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </>,
    );
  }

  // --- step 2: the columns and the preview ------------------------------------------------------------
  const used = new Set(mapped);
  const batches = Math.ceil(sheet.rows.length / IMPORT_BATCH_SIZE);
  const cap = recent.data?.dailyCap ?? 0;
  const previewError = preview.error ? errorText(preview.error) : null;
  return frame(
    <>
      <Step n={1} title="File">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Upload className="size-4 text-muted" />
          <span className="font-medium">{sheet.fileName}</span>
          <span className="text-muted tabular">
            {formatNumber(sheet.rows.length)} rows · {sheet.headers.length} columns
          </span>
          <button
            type="button"
            className="font-medium text-accent-text hover:underline"
            onClick={() => reset()}
          >
            Select another file
          </button>
        </p>
      </Step>

      <Step n={2} title="Match the columns to fields">
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          <div className="grid grid-cols-[2fr_3fr] gap-3 border-b border-line px-3 py-1.5 text-xs font-medium text-muted md:grid-cols-[1fr_1.4fr_1fr]">
            <span>Column in the file</span>
            <span className="max-md:hidden">First values</span>
            <span>Field</span>
          </div>
          {sheet.headers.map((headerName, index) => {
            const target = targets.find((t) => t.key === mapping[headerName]);
            const values = sheet.rows
              .slice(0, 30)
              .map((row) => (row[index] ?? "").trim())
              .filter((value) => value !== "")
              .slice(0, 3);
            return (
              <div
                key={headerName}
                className="grid grid-cols-[2fr_3fr] items-center gap-3 border-b border-line px-3 py-1.5 last:border-b-0 md:grid-cols-[1fr_1.4fr_1fr]"
              >
                <span className="min-w-0 truncate text-sm font-medium" title={headerName}>
                  {headerName}
                </span>
                <span className="min-w-0 truncate text-sm text-muted max-md:hidden">
                  {values.length > 0 ? values.join(" · ") : "No values"}
                </span>
                <div className="min-w-0">
                  <NativeSelect
                    aria-label={`Field for the column ${headerName}`}
                    value={mapping[headerName] ?? ""}
                    onChange={(event) => {
                      const rest = Object.entries(mapping).filter(([name]) => name !== headerName);
                      if (event.target.value !== "") rest.push([headerName, event.target.value]);
                      setMapping(Object.fromEntries(rest));
                    }}
                  >
                    <option value="">Do not import</option>
                    {targets.map((t) => (
                      <option key={t.key} value={t.key} disabled={used.has(t.key) && t.key !== target?.key}>
                        {t.label}
                      </option>
                    ))}
                  </NativeSelect>
                  {target?.hint && <p className="mt-1 text-xs text-muted">{target.hint}</p>}
                </div>
              </div>
            );
          })}
        </div>
        {!complete && (
          <p role="alert" className="text-sm text-danger">
            {REQUIRED_TARGETS[entity]}
          </p>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          {entity !== "deal" ? (
            <Field
              label={`If a ${words.one} exists already`}
              hint={
                entity === "person"
                  ? "A person is the same if the email is the same. Without an email, the name must be the same."
                  : "A company is the same if the name is the same."
              }
            >
              {(props) => (
                <NativeSelect
                  {...props}
                  value={duplicates}
                  onChange={(event) => setDuplicates(event.target.value as ImportDuplicates)}
                >
                  <option value="skip">Skip the row</option>
                  <option value="update">Update the {words.one} with the values of the row</option>
                  <option value="create">
                    {entity === "person" ? "Do not compare names" : "Create a second company"}
                  </option>
                </NativeSelect>
              )}
            </Field>
          ) : (
            <Field
              label="Pipeline"
              hint="Each row makes a new deal. The import does not look for duplicate deals."
            >
              {(props) => (
                <NativeSelect
                  {...props}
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
            </Field>
          )}
          <Field
            label="Owner of the new records"
            hint="A row with an owner column that names a member uses that member."
          >
            {(props) => (
              <NativeSelect {...props} value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
                <option value="">No owner</option>
                {boot.activeUsers.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          {hasDate && (
            <Field label="Dates in the file" hint="A date such as 2026-12-24 always works.">
              {(props) => (
                <NativeSelect
                  {...props}
                  value={dateFormat}
                  onChange={(event) => setDateFormat(event.target.value as DateFormat)}
                >
                  <option value="mdy">Month first: 12/24/2026</option>
                  <option value="dmy">Day first: 24/12/2026</option>
                  <option value="ymd">Year first: 2026/12/24</option>
                </NativeSelect>
              )}
            </Field>
          )}
        </div>
      </Step>

      <Step n={3} title="Check the first rows">
        {!complete ? (
          <p className="text-sm text-muted">The preview shows when the columns are matched.</p>
        ) : previewError ? (
          <p role="alert" className="text-sm text-danger">
            {previewError}
          </p>
        ) : !preview.data ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner className="size-3.5" /> Checking the first rows…
          </p>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-label="Preview of the first rows"
              className={cn(
                "overflow-x-auto rounded-lg border border-line bg-surface",
                preview.isFetching && "opacity-60",
              )}
            >
              <table className="w-full text-sm">
                <caption className="sr-only">What the import does with the first rows of the file</caption>
                <thead>
                  <tr className="border-b border-line text-left text-xs font-medium text-muted">
                    <th scope="col" className="w-16 px-3 py-1.5 font-medium">
                      Line
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      {words.One}
                    </th>
                    <th scope="col" className="w-24 px-3 py-1.5 font-medium">
                      Result
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Note
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {preview.data.verdicts.map((verdict) => (
                    <tr key={verdict.row} className="border-b border-line last:border-b-0">
                      <td className="px-3 py-1.5 text-muted tabular">{verdict.row}</td>
                      <td className="max-w-56 truncate px-3 py-1.5 font-medium">{verdict.name || "—"}</td>
                      <td className="px-3 py-1.5">
                        <Badge tone={ACTION[verdict.action].tone}>{ACTION[verdict.action].label}</Badge>
                      </td>
                      <td className="px-3 py-1.5 text-muted">{verdict.message ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm text-muted">
              The preview shows {preview.data.verdicts.length} of {formatNumber(sheet.rows.length)} rows. The
              import sends {formatNumber(batches)} {batches === 1 ? "batch" : "batches"}. It adds no entry to
              the timeline of a record.
              {cap > 0 && sheet.rows.length * 4 > cap && (
                <>
                  {" "}
                  This file is large. Imports write {formatNumber(cap)} database rows at most in one day, to
                  stay inside the free Cloudflare plan. The import then waits, and you continue it the next
                  day.
                </>
              )}
            </p>
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            icon={<ArrowRight className="size-4" />}
            disabled={!complete || !preview.data || preview.isFetching || start.isPending}
            onClick={() => start.mutate(sheet)}
          >
            Import {formatNumber(sheet.rows.length)} {sheet.rows.length === 1 ? "row" : "rows"}
          </Button>
          <Button icon={<ArrowLeft className="size-4" />} onClick={() => reset()}>
            Back
          </Button>
        </div>
      </Step>
    </>,
  );
}
