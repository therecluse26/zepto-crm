import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, CheckCircle2, Link2, Mail, RotateCcw, Send, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { REPLY_CC_MAX } from "../../../shared/config";
import { uuidv7 } from "../../../shared/id";
import { splitName } from "../../../shared/normalize";
import type { Conversation, ConversationDetail, Person, TimelineItem } from "../../../shared/types";
import { useBoot } from "../../app/session";
import { PageHeader } from "../../components/Bits";
import { Button, Kbd } from "../../components/Button";
import { Input, NativeSelect, Textarea } from "../../components/Form";
import { PickerPopover, RecordPickerList } from "../../components/Pickers";
import { EmptyState, Spinner } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { ApiError, apiGet, apiPatch, apiPost } from "../../lib/api";
import { useIsPhone } from "../../lib/hooks";
import { keys } from "../../lib/records";
import { TimelineEntry } from "../records/Timeline";
import { inboxKeys } from "./InboxPage";

const route = getRouteApi("/inbox/$id");

type Patch = Partial<Pick<Conversation, "status" | "assigneeId" | "unread" | "personId">>;

function useUpdate(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: Patch) => apiPatch<Conversation>(`/conversations/${id}`, patch),
    onSuccess: (updated) => {
      client.setQueryData<ConversationDetail>(inboxKeys.one(id), (old) =>
        old ? { ...old, ...updated } : old,
      );
      void client.invalidateQueries({ queryKey: inboxKeys.all, refetchType: "inactive" });
    },
    onError: (error) => toast.error(errorText(error)),
  });
}

/** The person of the conversation: a link, or the actions that make or pick one. */
function PersonLine({ conversation }: { conversation: ConversationDetail }) {
  const boot = useBoot();
  const client = useQueryClient();
  const update = useUpdate(conversation.id);
  const [open, setOpen] = useState(false);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: inboxKeys.one(conversation.id) });
    void client.invalidateQueries({ queryKey: ["timeline"] });
  };
  const create = useMutation({
    mutationFn: async (): Promise<{ id: string; created: boolean }> => {
      let person: { id: string; created: boolean };
      try {
        const made = await apiPost<Person>("/people", {
          ...splitName(conversation.contactName),
          email: conversation.contactEmail,
        });
        person = { id: made.id, created: true };
      } catch (error) {
        // A member added the person after the conversation started. Link that person.
        const existingId =
          error instanceof ApiError && error.code === "conflict"
            ? (error.details as { existingId?: unknown } | undefined)?.existingId
            : undefined;
        if (typeof existingId !== "string") throw error;
        person = { id: existingId, created: false };
      }
      await apiPatch<Conversation>(`/conversations/${conversation.id}`, { personId: person.id });
      return person;
    },
    onSuccess: (person) => {
      toast.info(
        person.created
          ? "The contact is now a person in the CRM"
          : "A person with this email exists. The conversation is now linked to that person.",
      );
      refresh();
      void client.invalidateQueries({ queryKey: keys.lists("person") });
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const contact = conversation.contactName
    ? `${conversation.contactName} <${conversation.contactEmail}>`
    : conversation.contactEmail;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-4 py-2 text-sm md:px-5">
      <span className="min-w-0 break-words text-muted">{contact}</span>
      {conversation.personId ? (
        <Link
          to="/people/$id"
          params={{ id: conversation.personId }}
          className="font-medium text-accent-text hover:underline"
        >
          {conversation.personName}
        </Link>
      ) : (
        boot.canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={create.isPending}
              icon={<UserPlus className="size-3.5" />}
              onClick={() => create.mutate()}
            >
              Create person
            </Button>
            <PickerPopover
              open={open}
              onOpenChange={setOpen}
              trigger
              anchor={
                <Button size="sm" disabled={update.isPending} icon={<Link2 className="size-3.5" />}>
                  Link to a person
                </Button>
              }
            >
              <RecordPickerList
                entity="person"
                onPick={(picked) => {
                  setOpen(false);
                  if (picked) update.mutate({ personId: picked.id }, { onSuccess: refresh });
                }}
              />
            </PickerPopover>
          </div>
        )
      )}
    </div>
  );
}

/**
 * The `mailto:` link for a team without an email provider. The reply address is in Cc, not in Bcc: the
 * copy of the reply comes into the conversation, and an answer of the customer with "Reply all" too.
 */
function mailtoLink(conversation: ConversationDetail): string {
  const subject = /^re:/i.test(conversation.subject) ? conversation.subject : `Re: ${conversation.subject}`;
  const params = [`subject=${encodeURIComponent(subject)}`];
  if (conversation.replyAddress) params.push(`cc=${encodeURIComponent(conversation.replyAddress)}`);
  return `mailto:${encodeURIComponent(conversation.contactEmail)}?${params.join("&")}`;
}

function ReplyBox({ conversation }: { conversation: ConversationDetail }) {
  const boot = useBoot();
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [cc, setCc] = useState("");
  // One ID for each draft. A second click on Send with the same draft sends no second email.
  const [messageId, setMessageId] = useState(() => uuidv7());
  // True after a send with no result. The member checks the sent mail of the provider first.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const send = useMutation({
    mutationFn: (id: string) =>
      apiPost<TimelineItem>(`/conversations/${conversation.id}/replies`, {
        messageId: id,
        text: text.trim(),
        cc: cc
          .split(/[,;\s]+/)
          .map((address) => address.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      setText("");
      setCc("");
      setMessageId(uuidv7());
      setUnconfirmed(false);
      toast.info("The reply is sent");
      void client.invalidateQueries({ queryKey: inboxKeys.all });
      void client.invalidateQueries({ queryKey: ["timeline"] });
    },
    onError: (error) => {
      const kind =
        error instanceof ApiError ? (error.details as { kind?: unknown } | undefined)?.kind : undefined;
      if (kind === "unknown") {
        setUnconfirmed(true);
        void client.invalidateQueries({ queryKey: inboxKeys.one(conversation.id) });
        return;
      }
      // The provider certainly did not send. The next try is a new request with a new ID, so a provider
      // that keeps the key of a failed request does not refuse it.
      if (error instanceof ApiError && error.code === "email_not_sent") setMessageId(uuidv7());
      toast.error(errorText(error));
    },
  });
  const submit = () => send.mutate(messageId);
  // A new ID makes a new email. Only for a member who checked that the first one did not go out.
  const sendAsNew = () => {
    const id = uuidv7();
    setMessageId(id);
    setUnconfirmed(false);
    send.mutate(id);
  };

  if (!boot.inbox.sending) {
    return (
      <div className="rounded-lg border border-line bg-surface px-3 py-3">
        <p className="mb-2 text-sm text-muted">
          No email provider is set up, so the CRM cannot send this reply. Write it in your mail program. The
          Cc address puts a copy of your reply into this conversation. An answer of the customer comes here
          only when the customer uses &ldquo;Reply all&rdquo;.
        </p>
        <a
          href={mailtoLink(conversation)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-fill"
        >
          <Mail className="size-3.5" />
          Reply in your mail program
        </a>
      </div>
    );
  }

  const ready = text.trim() !== "" && !send.isPending;
  return (
    <form
      className="rounded-lg border border-line bg-surface px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !unconfirmed) submit();
      }}
    >
      <p className="mb-2 text-xs text-muted">
        To {conversation.contactName || conversation.contactEmail} · from {boot.inbox.address}
      </p>
      <Textarea
        aria-label="Reply"
        placeholder="Write a reply"
        value={text}
        rows={5}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && ready && !unconfirmed) submit();
        }}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Input
          aria-label="Cc"
          placeholder={`Cc, up to ${REPLY_CC_MAX} addresses`}
          value={cc}
          onChange={(event) => setCc(event.target.value)}
          className="min-w-48 flex-1"
        />
        <span className="flex items-center gap-1 text-xs text-subtle max-md:hidden">
          <Kbd>Ctrl</Kbd>
          <Kbd>Enter</Kbd>
        </span>
        <Button
          type="submit"
          variant="primary"
          disabled={!ready || unconfirmed}
          icon={<Send className="size-3.5" />}
        >
          {send.isPending ? "Sending" : "Send"}
        </Button>
      </div>
      {unconfirmed && (
        <div role="alert" className="mt-3 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          <p>
            The CRM does not know if this reply was sent. Look in the sent mail of the email provider. If the
            reply is not there, send it as a new reply.
          </p>
          <Button size="sm" className="mt-2" disabled={!ready} onClick={sendAsNew}>
            Send it as a new reply
          </Button>
        </div>
      )}
      <p className="mt-2 text-xs text-subtle">The reply quotes the last message of the customer.</p>
    </form>
  );
}

/** One conversation of the inbox: the messages, the person, the assigned member and the reply box. */
export function ConversationPage() {
  const { id } = route.useParams();
  // The router keeps the component when only the ID changes. The key gives each conversation fresh state:
  // its own "marked as read" flag, and an empty reply box with a new message ID.
  return <Conversation key={id} id={id} />;
}

function Conversation({ id }: { id: string }) {
  const boot = useBoot();
  const query = useQuery({
    queryKey: inboxKeys.one(id),
    queryFn: ({ signal }) => apiGet<ConversationDetail>(`/conversations/${id}`, undefined, signal),
  });
  const update = useUpdate(id);
  const phone = useIsPhone();
  const conversation = query.data;

  // Opening the page reads the conversation. It is marked as read once.
  const marked = useRef(false);
  useEffect(() => {
    if (conversation?.unread && boot.canWrite && !marked.current) {
      marked.current = true;
      update.mutate({ unread: false });
    }
  }, [conversation?.unread, boot.canWrite, update]);

  if (query.isPending) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (query.isError || !conversation) {
    return <EmptyState title="The conversation did not load">{errorText(query.error)}</EmptyState>;
  }

  const closed = conversation.status === "closed";
  const context = conversation.personId
    ? { entity: "person" as const, id: conversation.personId }
    : undefined;
  const assignee = boot.userById(conversation.assigneeId);
  const controls = boot.canWrite ? (
    <>
      <NativeSelect
        aria-label="Assigned member"
        value={conversation.assigneeId ?? ""}
        disabled={update.isPending}
        onChange={(event) => update.mutate({ assigneeId: event.target.value || null })}
        className="w-40 max-md:w-auto max-md:flex-1"
      >
        <option value="">Unassigned</option>
        {/* A disabled member keeps the conversation until somebody takes it, so the list shows that member. */}
        {assignee && assignee.status !== "active" && (
          <option value={assignee.id}>{assignee.name} (disabled)</option>
        )}
        {boot.activeUsers.map((user) => (
          <option key={user.id} value={user.id}>
            {user.name}
          </option>
        ))}
      </NativeSelect>
      <Button
        disabled={update.isPending}
        icon={closed ? <RotateCcw className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
        onClick={() => update.mutate({ status: closed ? "open" : "closed" })}
      >
        {closed ? "Open again" : "Close"}
      </Button>
    </>
  ) : null;
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-1">
            <Link
              to="/inbox"
              aria-label="Back to the inbox"
              title="Back to the inbox"
              className="-ml-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-fill hover:text-fg max-md:size-10"
            >
              <ArrowLeft className="size-4" />
            </Link>
            <span className="truncate">{conversation.subject}</span>
          </span>
        }
        below={
          <>
            {/* On a phone the controls take a second row, so the subject keeps its room. */}
            {phone && controls && <div className="flex gap-2 border-t border-line px-4 py-2">{controls}</div>}
            <PersonLine conversation={conversation} />
          </>
        }
      >
        {!phone && controls}
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-3xl px-4 py-5 md:px-6">
          <ul aria-label="Messages">
            {conversation.messages.map((message) => (
              <TimelineEntry key={message.id} item={message} context={context} inConversation />
            ))}
          </ul>
          {boot.canWrite && (
            // The left margin puts the reply box in the column of the message cards, after the icons.
            <div className="mt-4 ml-7">
              <ReplyBox conversation={conversation} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
