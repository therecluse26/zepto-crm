import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarClock, Mail, MoreHorizontal, Pencil, Phone, StickyNote, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Entity } from "../../../shared/config";
import { uuidv7 } from "../../../shared/id";
import type { EmailAddress, FieldChange, Page, TimelineItem } from "../../../shared/types";
import { useBoot, type Boot } from "../../app/session";
import { Avatar, Badge } from "../../components/Bits";
import { Button, IconButton, Kbd } from "../../components/Button";
import { Input, Textarea } from "../../components/Form";
import { Menu, type MenuItem } from "../../components/Overlay";
import { SanitizedHtml } from "../../components/SanitizedHtml";
import { Spinner } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api";
import { cn } from "../../lib/cn";
import { formatDate, formatDateTime, formatMoney, relativeTime } from "../../lib/format";
import { keys, recordPath } from "../../lib/records";

type TimelineData = InfiniteData<Page<TimelineItem>, string | undefined>;
type Kind = "note" | "call" | "meeting";

const KINDS: { kind: Kind; label: string; action: string; icon: typeof StickyNote }[] = [
  { kind: "note", label: "Note", action: "Add note", icon: StickyNote },
  { kind: "call", label: "Call", action: "Log call", icon: Phone },
  { kind: "meeting", label: "Meeting", action: "Log meeting", icon: CalendarClock },
];
const ICONS: Record<string, typeof StickyNote> = {
  note: StickyNote,
  call: Phone,
  meeting: CalendarClock,
  email: Mail,
};
const VERBS: Record<string, string> = {
  note: "added a note",
  call: "logged a call",
  meeting: "logged a meeting",
  email: "logged an email",
};

/** Who made an entry that no user wrote. The integration stores its name in `data.source`. */
const SOURCES: Record<string, string> = {
  "cal.com": "Cal.com",
  inbox: "The inbox",
  lead_form: "A lead form",
  webhook: "A webhook",
};

const addressList = (value: unknown): EmailAddress[] =>
  Array.isArray(value)
    ? value.filter((a): a is EmailAddress => typeof (a as EmailAddress | null)?.email === "string")
    : [];
const addressNames = (list: EmailAddress[]) => list.map((a) => a.name || a.email).join(", ");

function verbOf(item: TimelineItem): string {
  if (item.kind === "meeting" && item.data?.source === "cal.com") return "booked a meeting";
  if (item.kind !== "email") return VERBS[item.kind] ?? "";
  const from = addressList([item.data?.from])[0];
  if (item.conversationId) {
    return item.data?.direction === "in" && from
      ? `received an email from ${from.name || from.email}`
      : "replied by email";
  }
  return item.data?.direction === "in" && from
    ? `logged an email from ${from.name || from.email}`
    : "sent an email";
}

/** The content of a logged email: the addresses, the text, and the formatted version on request. */
function EmailContent({
  item,
  body,
  inConversation,
}: {
  item: TimelineItem;
  body: string;
  inConversation: boolean;
}) {
  const data = item.data ?? {};
  const [html, setHtml] = useState<string | null>(typeof data.html === "string" ? data.html : null);
  const load = useMutation({
    mutationFn: () => apiGet<TimelineItem>(`/activity/${item.id}`),
    onSuccess: (full) => setHtml(typeof full.data?.html === "string" ? full.data.html : ""),
    onError: (error) => toast.error(errorText(error)),
  });
  const to = addressList(data.to);
  const cc = addressList(data.cc);
  const from = addressList([data.from])[0];
  const attachments = Array.isArray(data.attachments)
    ? data.attachments.flatMap((a: { name?: unknown }) => (typeof a.name === "string" ? a.name : []))
    : [];
  const hasHtml = data.hasHtml === true || typeof data.html === "string";
  return (
    <>
      <p className="mb-2 text-xs break-words text-muted">
        {data.direction === "in" && from
          ? `From ${from.name ? `${from.name} (${from.email})` : from.email}`
          : to.length > 0 && `To ${addressNames(to)}`}
        {cc.length > 0 && ` · Cc ${addressNames(cc)}`}
      </p>
      {data.sending === true && (
        <p role="status" className="mb-2 text-xs font-medium text-warning">
          Not confirmed. The CRM started to send this reply and has no result. Look in the sent mail of the
          provider before you send it again.
        </p>
      )}
      {html !== null && html !== "" ? (
        <SanitizedHtml html={html} />
      ) : (
        body !== "" && <p className="text-sm break-words whitespace-pre-wrap text-fg">{body}</p>
      )}
      {attachments.length > 0 && (
        <p className="mt-2 text-xs break-words text-muted">
          {attachments.length === 1 ? "1 attachment" : `${attachments.length} attachments`}, not stored:{" "}
          {attachments.join(", ")}
        </p>
      )}
      {data.truncated === true && (
        <p className="mt-2 text-xs text-muted">This email was long. Only the start is kept.</p>
      )}
      {hasHtml && (
        <button
          type="button"
          disabled={load.isPending}
          onClick={() => (html === null ? load.mutate() : setHtml(null))}
          className="mt-1.5 block text-sm font-medium text-accent-text hover:underline"
        >
          {html === null ? "Show the formatting" : "Show plain text"}
        </button>
      )}
      {item.conversationId && !inConversation && (
        <Link
          to="/inbox/$id"
          params={{ id: item.conversationId }}
          className="mt-1.5 block text-sm font-medium text-accent-text hover:underline"
        >
          Open the conversation
        </Link>
      )}
    </>
  );
}

/** The local date and time as the value of a `datetime-local` input. */
function localInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function useTimeline(entity: Entity, id: string) {
  return useInfiniteQuery({
    queryKey: keys.timeline(entity, id),
    queryFn: ({ pageParam, signal }) =>
      apiGet<Page<TimelineItem>>(`/timeline/${entity}/${id}`, { cursor: pageParam, limit: 30 }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

function Composer({ entity, id }: { entity: Entity; id: string }) {
  const boot = useBoot();
  const client = useQueryClient();
  const [kind, setKind] = useState<Kind>("note");
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState("");
  const [duration, setDuration] = useState("");
  const key = keys.timeline(entity, id);
  const current = KINDS.find((k) => k.kind === kind) ?? KINDS[0];

  const add = useMutation({
    mutationFn: (input: Record<string, unknown>) => apiPost<TimelineItem>("/activity", input),
    onMutate: async (input) => {
      await client.cancelQueries({ queryKey: key });
      const previous = client.getQueryData<TimelineData>(key);
      const now = Date.now();
      const draft: TimelineItem = {
        id: input.id as string,
        kind,
        occurredAt: (input.occurredAt as number | undefined) ?? now,
        createdAt: now,
        actorId: boot.user.id,
        personId: entity === "person" ? id : null,
        personName: null,
        companyId: entity === "company" ? id : null,
        companyName: null,
        dealId: entity === "deal" ? id : null,
        dealName: null,
        conversationId: null,
        title: (input.title as string | null | undefined) ?? null,
        body: input.body as string,
        bodyTruncated: false,
        data: input.durationMin === undefined ? null : { durationMin: input.durationMin },
      };
      if (previous) {
        const [first, ...rest] = previous.pages;
        client.setQueryData<TimelineData>(key, {
          ...previous,
          pages: [
            { nextCursor: first?.nextCursor ?? null, items: [draft, ...(first?.items ?? [])] },
            ...rest,
          ],
        });
      }
      const text = { body, title, when, duration };
      setBody("");
      setTitle("");
      setWhen("");
      setDuration("");
      return { previous, text };
    },
    onError: (error, _input, context) => {
      if (context?.previous) client.setQueryData(key, context.previous);
      if (context) {
        setBody(context.text.body);
        setTitle(context.text.title);
        setWhen(context.text.when);
        setDuration(context.text.duration);
      }
      toast.error(errorText(error));
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: keys.recent() });
    },
  });

  const ready = kind === "note" ? body.trim() !== "" : body.trim() !== "" || title.trim() !== "";
  const submit = () => {
    if (!ready || add.isPending) return;
    const minutes = Number(duration);
    add.mutate({
      id: uuidv7(),
      kind,
      entity,
      recordId: id,
      body: body.trim(),
      ...(kind !== "note" && title.trim() !== "" ? { title: title.trim() } : {}),
      ...(kind !== "note" && when !== "" ? { occurredAt: new Date(when).getTime() } : {}),
      ...(kind !== "note" && duration !== "" && Number.isInteger(minutes) && minutes >= 0
        ? { durationMin: minutes }
        : {}),
    });
  };

  return (
    <form
      className="rounded-lg border border-line bg-surface focus-within:border-line-strong"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div
        role="tablist"
        aria-label="Type of entry"
        className="flex gap-0.5 border-b border-line px-1.5 pt-1.5"
      >
        {KINDS.map((option) => (
          <button
            key={option.kind}
            type="button"
            role="tab"
            aria-selected={kind === option.kind}
            onClick={() => setKind(option.kind)}
            className={cn(
              "-mb-px flex h-8 items-center gap-1.5 border-b-2 px-2.5 text-sm font-medium max-md:h-10",
              kind === option.kind ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            <option.icon aria-hidden className="size-3.5" />
            {option.label}
          </button>
        ))}
      </div>
      {kind !== "note" && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          <Input
            aria-label="Subject"
            placeholder="Subject"
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
            className="min-w-40 flex-1"
          />
          <Input
            aria-label="Date and time"
            type="datetime-local"
            value={when === "" ? localInputValue(Date.now()) : when}
            onChange={(event) => setWhen(event.target.value)}
            className="w-auto"
          />
          <Input
            aria-label="Duration in minutes"
            placeholder="Min"
            inputMode="numeric"
            value={duration}
            onChange={(event) => setDuration(event.target.value.replace(/\D/g, "").slice(0, 4))}
            className="w-16"
          />
        </div>
      )}
      <Textarea
        aria-label={kind === "note" ? "Note" : "Notes"}
        placeholder={kind === "note" ? "Write a note…" : "What did you talk about?"}
        value={body}
        rows={3}
        maxLength={50_000}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          }
        }}
        className="block min-h-[72px] resize-none border-0 bg-transparent px-3 py-2.5 hover:border-0 focus:ring-0"
      />
      <div className="flex items-center justify-end gap-3 px-2 pb-2">
        <span className="flex items-center gap-1 text-xs text-subtle max-md:hidden">
          <Kbd>Ctrl</Kbd>
          <Kbd>Enter</Kbd>
        </span>
        <Button type="submit" variant="primary" size="sm" disabled={!ready}>
          {current?.action}
        </Button>
      </div>
    </form>
  );
}

function showValue(change: FieldChange, value: unknown, boot: Boot): string {
  if (value === null || value === undefined || value === "") return "empty";
  if (change.field === "ownerId") return boot.userById(value as string)?.name ?? "a user";
  if (change.field === "value" && typeof value === "number")
    return formatMoney(value, boot.workspace.currency);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value);
  if (Array.isArray(value)) return value.length === 0 ? "empty" : value.join(", ");
  return typeof value === "string" || typeof value === "number" ? String(value) : JSON.stringify(value);
}

/** The record that an entry is about. */
function subject(item: TimelineItem): { entity: Entity; id: string; name: string } | null {
  if (item.dealId) return { entity: "deal", id: item.dealId, name: item.dealName ?? "a deal" };
  if (item.personId) return { entity: "person", id: item.personId, name: item.personName ?? "a person" };
  if (item.companyId) return { entity: "company", id: item.companyId, name: item.companyName ?? "a company" };
  return null;
}

const NOUN: Record<Entity, string> = { person: "person", company: "company", deal: "deal" };

/** One entry as a short sentence, for a list outside a record page: the audit log. */
export function entrySummary(
  item: TimelineItem,
  boot: Boot,
): { actor: string; text: ReactNode; about: { entity: Entity; id: string; name: string } | null } {
  const source = typeof item.data?.source === "string" ? SOURCES[item.data.source] : undefined;
  const actor =
    item.actorId && item.data?.source !== "cal.com"
      ? (boot.userById(item.actorId)?.name ?? "A user")
      : (source ?? "The system");
  const about = subject(item);
  const text = item.kind in VERBS ? verbOf(item) : systemText(item, boot, about?.entity ?? "person");
  return { actor, text, about };
}

function systemText(item: TimelineItem, boot: Boot, about: Entity): ReactNode {
  const data = item.data ?? {};
  switch (item.kind) {
    case "created":
      return `created this ${NOUN[about]}`;
    case "stage_changed":
      return (
        <>
          moved the deal from <b className="font-medium text-fg">{String(data.fromStage)}</b> to{" "}
          <b className="font-medium text-fg">{String(data.toStage)}</b>
        </>
      );
    case "won":
      return (
        <>
          <b className="font-medium text-success">won</b> the deal
          {typeof data.value === "number" &&
            data.value > 0 &&
            ` · ${formatMoney(data.value, boot.workspace.currency)}`}
        </>
      );
    case "lost":
      return (
        <>
          <b className="font-medium text-danger">lost</b> the deal
          {typeof data.reason === "string" && data.reason !== "" && ` · ${data.reason}`}
        </>
      );
    case "reopened":
      return "opened the deal again";
    case "updated": {
      const changes = (data.changes as FieldChange[] | undefined) ?? [];
      return (
        <>
          changed{" "}
          {changes.map((change, index) => (
            <span key={change.field}>
              {index > 0 && ", "}
              <span className="text-fg">{change.label}</span> from {showValue(change, change.from, boot)} to{" "}
              <span className="text-fg">{showValue(change, change.to, boot)}</span>
            </span>
          ))}
        </>
      );
    }
    default:
      return item.title ?? item.kind.replace(/[._]/g, " ");
  }
}

/** One entry. `context` is the record of the page; an entry of another record gets a link to it. */
export function TimelineEntry({
  item,
  context,
  footer,
  inConversation = false,
}: {
  item: TimelineItem;
  context?: { entity: Entity; id: string };
  /** True on the page of the conversation of the email: the entry then has no link to that page. */
  inConversation?: boolean;
  /** Shown at the bottom of the card of the entry, for example the actions of an unmatched email. */
  footer?: ReactNode;
}) {
  const boot = useBoot();
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [full, setFull] = useState<string | null>(null);
  const source = typeof item.data?.source === "string" ? SOURCES[item.data.source] : undefined;
  const actor =
    item.actorId && item.data?.source !== "cal.com"
      ? (boot.userById(item.actorId)?.name ?? "A user")
      : (source ?? "The system");
  const about = subject(item);
  const elsewhere = about && !(context?.entity === about.entity && context.id === about.id) ? about : null;
  const authored = item.kind in VERBS;
  const mine = boot.canWrite;
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["timeline"] });
    void client.invalidateQueries({ queryKey: keys.recent() });
    void client.invalidateQueries({ queryKey: ["unmatched"] });
    // A message of a conversation also shows on the conversation page and in the inbox list.
    if (item.conversationId) void client.invalidateQueries({ queryKey: ["inbox"] });
  };
  const save = useMutation({
    mutationFn: (body: string) => apiPatch<TimelineItem>(`/activity/${item.id}`, { body }),
    onSuccess: () => {
      setEditing(false);
      setFull(null);
      refresh();
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const remove = useMutation({
    mutationFn: () => apiDelete<unknown>(`/activity/${item.id}`),
    onSuccess: refresh,
    onError: (error) => toast.error(errorText(error)),
  });
  const loadFull = useMutation({
    mutationFn: () => apiGet<TimelineItem>(`/activity/${item.id}`),
    onSuccess: (result) => setFull(result.body ?? ""),
    onError: (error) => toast.error(errorText(error)),
  });
  const time = (
    <time
      dateTime={new Date(item.occurredAt).toISOString()}
      title={formatDateTime(item.occurredAt)}
      className="shrink-0 text-xs whitespace-nowrap text-subtle"
    >
      {relativeTime(item.occurredAt)}
    </time>
  );
  const where = elsewhere && (
    <>
      {" "}
      ·{"\u00a0"}
      <Link
        to={recordPath(elsewhere.entity, elsewhere.id)}
        className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg"
      >
        {elsewhere.name}
      </Link>
    </>
  );

  if (!authored) {
    return (
      <li className="flex items-start gap-3 py-1.5 pl-[5px]">
        <span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-line-strong ring-4 ring-bg" />
        <div className="flex min-w-0 flex-1 items-start gap-2 pl-[3px]">
          <p className="min-w-0 flex-1 text-sm text-muted">
            <span className="text-fg">{actor}</span> {systemText(item, boot, about?.entity ?? "person")}
            {where}
          </p>
          {time}
          {/* The room of the actions button of an authored entry, so that all times are in one column. */}
          {mine && <span aria-hidden className="-mr-1.5 size-6 shrink-0 max-md:size-8" />}
        </div>
      </li>
    );
  }

  const Icon = ICONS[item.kind] ?? StickyNote;
  const minutes = typeof item.data?.durationMin === "number" ? item.data.durationMin : null;
  const body = full ?? item.body ?? "";
  return (
    <li className="flex items-start gap-3 py-2">
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-bg text-muted ring-4 ring-bg mt-0.5"
      >
        <Icon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-sm text-muted">
            <span className="text-fg">{actor}</span> {verbOf(item)}
            {minutes !== null && ` · ${minutes} min`}
            {where}
          </p>
          {time}
          {mine && !editing && (
            <Menu
              trigger={
                <IconButton label="Entry actions" className="-my-1 -mr-1.5 size-6 max-md:size-8">
                  <MoreHorizontal className="size-4" />
                </IconButton>
              }
              items={[
                // An email is a record of what was sent. It cannot change.
                ...(item.kind === "email"
                  ? []
                  : [
                      {
                        label: "Edit",
                        icon: <Pencil className="size-3.5" />,
                        onSelect: () => {
                          setDraft(body);
                          setEditing(true);
                        },
                        disabled: item.bodyTruncated && full === null,
                      } satisfies MenuItem,
                    ]),
                {
                  label: "Delete",
                  icon: <Trash2 className="size-3.5" />,
                  danger: true,
                  onSelect: () => remove.mutate(),
                },
              ]}
            />
          )}
        </div>
        <div className="mt-1.5 rounded-lg border border-line bg-surface px-3 py-2.5">
          {item.title && (
            <div className="mb-0.5 flex flex-wrap items-center gap-x-2 text-sm font-medium">
              <span
                className={cn("min-w-0 break-words", item.data?.status === "cancelled" && "line-through")}
              >
                {item.title}
              </span>
              {item.data?.status === "cancelled" && <Badge tone="danger">Cancelled</Badge>}
            </div>
          )}
          {editing ? (
            <div>
              <Textarea
                autoFocus
                aria-label="Text of the entry"
                value={draft}
                rows={4}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setEditing(false);
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) save.mutate(draft.trim());
                }}
              />
              <div className="mt-2 flex justify-end gap-2">
                <Button size="sm" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={save.isPending}
                  onClick={() => save.mutate(draft.trim())}
                >
                  Save
                </Button>
              </div>
            </div>
          ) : item.kind === "email" ? (
            <EmailContent item={item} body={body} inConversation={inConversation} />
          ) : (
            body !== "" && <p className="text-sm break-words whitespace-pre-wrap text-fg">{body}</p>
          )}
          {item.bodyTruncated && full === null && !editing && (
            <button
              type="button"
              onClick={() => loadFull.mutate()}
              className="mt-1 text-sm font-medium text-accent-text hover:underline"
            >
              Show all
            </button>
          )}
          {footer}
        </div>
      </div>
    </li>
  );
}

/** The history of one record, newest first, with the form that adds a note, a call or a meeting. */
export function Timeline({ entity, id }: { entity: Entity; id: string }) {
  const boot = useBoot();
  const timeline = useTimeline(entity, id);
  const items = timeline.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section aria-label="Timeline">
      {boot.canWrite && <Composer entity={entity} id={id} />}
      {timeline.isPending ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : timeline.isError ? (
        <p className="py-6 text-sm text-danger">The timeline did not load. {timeline.error.message}</p>
      ) : (
        <ol className="relative mt-4 before:absolute before:top-3 before:bottom-3 before:left-[7.5px] before:w-px before:bg-line">
          {items.map((item) => (
            <TimelineEntry key={item.id} item={item} context={{ entity, id }} />
          ))}
        </ol>
      )}
      {timeline.hasNextPage && (
        <div className="mt-2 pl-7">
          <Button
            size="sm"
            disabled={timeline.isFetchingNextPage}
            onClick={() => void timeline.fetchNextPage()}
          >
            Show older entries
          </Button>
        </div>
      )}
    </section>
  );
}

/** A user name with the avatar, for lists of entries outside a record page. */
export function ActorAvatar({ actorId }: { actorId: string | null }) {
  const boot = useBoot();
  return <Avatar name={actorId ? (boot.userById(actorId)?.name ?? "?") : "System"} size="md" />;
}
