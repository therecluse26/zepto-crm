import { X } from "lucide-react";
import { useSyncExternalStore } from "react";
import { ApiError } from "../lib/api";
import { cn } from "../lib/cn";

interface ToastItem {
  id: number;
  kind: "info" | "error";
  message: string;
  action?: { label: string; run: () => void };
  /** Runs when the message goes away without its action: it timed out, was closed, or a newer one pushed it out. */
  onDismiss?: () => void;
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function push(item: Omit<ToastItem, "id">, ms: number): void {
  const id = nextId++;
  const dropped = items.slice(0, -2);
  items = [...items.slice(-2), { ...item, id }];
  emit();
  dropped.forEach((t) => t.onDismiss?.());
  setTimeout(() => dismiss(id), ms);
}

/** Removes a message. `acted` is true when the user chose its action, so `onDismiss` does not run. */
function dismiss(id: number, acted = false): void {
  const item = items.find((t) => t.id === id);
  if (!item) return;
  items = items.filter((t) => t.id !== id);
  emit();
  if (!acted) item.onDismiss?.();
}

/** Short messages at the bottom of the screen. An error stays longer. */
export const toast = {
  info: (message: string, action?: ToastItem["action"], onDismiss?: () => void) =>
    push({ kind: "info", message, action, onDismiss }, 5000),
  error: (error: unknown) =>
    push({ kind: "error", message: error instanceof Error ? error.message : String(error) }, 8000),
};

/** The text for a failed request. A validation error names the first field. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError && Array.isArray(error.details)) {
    const first = error.details[0] as { message?: string } | undefined;
    if (first?.message) return first.message;
  }
  return error instanceof Error ? error.message : "The request failed";
}

export function Toaster() {
  const list = useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => items,
  );
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-16 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-6"
    >
      {list.map((t) => (
        <div
          key={t.id}
          role={t.kind === "error" ? "alert" : "status"}
          className={cn(
            "pointer-events-auto flex max-w-md items-center gap-3 rounded-lg border bg-surface py-2 pr-2 pl-3 text-sm shadow-pop animate-pop",
            t.kind === "error" ? "border-danger text-fg" : "border-line-strong text-fg",
          )}
        >
          {t.kind === "error" && <span aria-hidden className="size-2 shrink-0 rounded-full bg-danger" />}
          <span className="min-w-0 flex-1">{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="shrink-0 rounded-md px-2 py-1 font-medium text-accent-text hover:bg-accent-soft"
              onClick={() => {
                t.action?.run();
                dismiss(t.id, true);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-fill hover:text-fg"
            onClick={() => dismiss(t.id)}
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
