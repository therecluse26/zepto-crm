import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useBoot } from "../../app/session";
import { Button } from "../../components/Button";
import { Dialog, DialogActions } from "../../components/Overlay";
import { EmptyState, Spinner } from "../../components/States";
import { errorText, toast } from "../../components/Toast";
import { apiDelete, apiGet, apiPatch, apiPost } from "../../lib/api";

/** The list, create, update and delete calls of one type of integration, for example `/webhooks`. */
export function useIntegration<T extends { id: string }, Created extends T = T>(path: string) {
  const client = useQueryClient();
  const key = ["integration", path] as const;
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const onError = (error: unknown) => toast.error(errorText(error));
  const list = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => (await apiGet<{ items: T[] }>(path, undefined, signal)).items,
  });
  const create = useMutation({
    mutationFn: (input: Record<string, unknown>) => apiPost<Created>(path, input),
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: ({ id, ...patch }: { id: string } & Record<string, unknown>) =>
      apiPatch<T>(`${path}/${id}`, patch),
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete<unknown>(`${path}/${id}`),
    onSuccess: refresh,
    onError,
  });
  return { list, create, update, remove, refresh };
}

/** A value to copy: an address, a secret or a block of HTML. The text is never cut. */
export function CopyField({ label, value, block }: { label: string; value: string; block?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(value).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      },
      () => toast.error("The browser did not let the page copy. Select the text and copy it."),
    );
  };
  return (
    <div>
      <div className="mb-1 flex items-end justify-between gap-2">
        <span className="text-xs font-medium text-muted">{label}</span>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Copy: ${label}`}
          icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          onClick={copy}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre
        tabIndex={0}
        role="region"
        aria-label={label}
        className={
          "overflow-x-auto rounded-md border border-line bg-fill px-2.5 py-2 font-mono text-xs text-fg scroll-thin " +
          (block ? "max-h-56 whitespace-pre" : "break-all whitespace-pre-wrap")
        }
      >
        {value}
      </pre>
    </div>
  );
}

/** The dialog after a create. It shows a secret one time. */
export function SecretDialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      wide
      onOpenChange={(open) => !open && onClose()}
      title={title}
      description="Copy the secret now. You cannot see it again after you close this window."
    >
      <div className="space-y-4">{children}</div>
      <DialogActions>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Shows the page only to an admin. The server makes the same check. */
export function AdminOnly({ children }: { children: ReactNode }) {
  const boot = useBoot();
  if (boot.isAdmin) return <>{children}</>;
  return <EmptyState title="Only an admin can see this page">Ask an admin of your team.</EmptyState>;
}

export function ListState({
  pending,
  error,
  children,
}: {
  pending: boolean;
  error: unknown;
  children: ReactNode;
}) {
  if (pending) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }
  if (error) return <EmptyState title="The list did not load">{errorText(error)}</EmptyState>;
  return <>{children}</>;
}

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
      {errorText(error)}
    </p>
  );
}

export const listClass = "divide-y divide-line rounded-lg border border-line bg-surface";
export const rowClass = "flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2.5";
