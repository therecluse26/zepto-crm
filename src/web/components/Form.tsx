import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "../lib/cn";

const control =
  "w-full rounded-md border border-line-strong bg-surface px-2.5 text-sm text-fg transition-colors " +
  "hover:border-subtle focus:border-accent focus:outline-none focus-visible:outline-none focus:ring-2 focus:ring-accent-soft " +
  "disabled:opacity-60 aria-[invalid=true]:border-danger";

export function Input({ className, ...rest }: ComponentProps<"input">) {
  // An empty date input shows its pattern (mm/dd/yyyy). The style sheet gives it the look of a placeholder.
  const empty = rest.type === "date" && rest.value === "" ? "" : undefined;
  return <input data-empty={empty} className={cn(control, "h-8 max-md:h-10", className)} {...rest} />;
}

export function Textarea({ className, ...rest }: ComponentProps<"textarea">) {
  return <textarea className={cn(control, "min-h-20 resize-y py-1.5", className)} {...rest} />;
}

/** The select of the browser. It works well with a keyboard, a screen reader and a phone. */
export function NativeSelect({ className, children, ...rest }: ComponentProps<"select">) {
  return (
    <select className={cn(control, "h-8 pr-8 max-md:h-10", className)} {...rest}>
      {children}
    </select>
  );
}

/** A label with its control and an optional error text. */
export function Field({
  label,
  error,
  hint,
  children,
  className,
}: {
  label: string;
  error?: string | null;
  hint?: string;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby"?: string }) => ReactNode;
  className?: string;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className={cn("space-y-1", className)}>
      <label htmlFor={id} className="block text-xs font-medium text-muted">
        {label}
      </label>
      {children({ id, "aria-invalid": !!error, "aria-describedby": note ? `${id}-note` : undefined })}
      {note && (
        <p id={`${id}-note`} className={cn("text-xs", error ? "text-danger" : "text-subtle")}>
          {note}
        </p>
      )}
    </div>
  );
}
