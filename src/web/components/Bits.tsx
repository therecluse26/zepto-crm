import type { ReactNode } from "react";
import type { Tag } from "../../shared/types";
import { cn } from "../lib/cn";
import { initials } from "../lib/format";

/** The initials of a user in a circle. */
export function Avatar({
  name,
  size = "sm",
  className,
}: {
  name: string;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <span
      aria-hidden
      title={name}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full bg-fill-strong font-semibold text-muted select-none",
        size === "sm" ? "size-5 text-[9px]" : "size-7 text-2xs",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

export function TagChip({ tag, onRemove }: { tag: Pick<Tag, "name" | "color">; onRemove?: () => void }) {
  return (
    <span
      className="inline-flex h-5 max-w-40 items-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap"
      style={{ color: `var(--tag-${tag.color})`, background: `var(--tag-${tag.color}-soft)` }}
    >
      <span className="truncate">{tag.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${tag.name}`}
          onClick={onRemove}
          className="-mr-0.5 opacity-70 hover:opacity-100"
        >
          ×
        </button>
      )}
    </span>
  );
}

type Tone = "neutral" | "accent" | "success" | "danger" | "warning";
const tones: Record<Tone, string> = {
  neutral: "bg-fill-strong text-muted",
  accent: "bg-accent-soft text-accent-text",
  success: "bg-success-soft text-success",
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-sm px-1.5 text-xs font-medium whitespace-nowrap",
        tones[tone],
      )}
    >
      {children}
    </span>
  );
}

/** The bar at the top of a page: title on the left, actions on the right. */
export function PageHeader({
  title,
  count,
  children,
  below,
}: {
  title: ReactNode;
  count?: ReactNode;
  children?: ReactNode;
  below?: ReactNode;
}) {
  return (
    <header className="shrink-0 border-b border-line bg-bg">
      <div className="flex min-h-12 items-center gap-2 px-4 md:px-5">
        <h1 className="min-w-0 truncate text-base font-semibold tracking-tight">{title}</h1>
        {count !== undefined && <span className="text-sm text-subtle tabular">{count}</span>}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">{children}</div>
      </div>
      {below}
    </header>
  );
}

/** A grey placeholder line, shown while data loads. */
export function Skeleton({ className }: { className?: string }) {
  return <span className={cn("block h-3 animate-pulse rounded-sm bg-fill-strong", className)} />;
}

/** A small group of buttons where one is on. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-md border border-line-strong p-px">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-[26px] rounded-[5px] px-2 text-sm font-medium whitespace-nowrap max-md:h-[38px] max-md:px-2.5",
            value === option.value ? "bg-fill-strong text-fg" : "text-muted hover:text-fg",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
