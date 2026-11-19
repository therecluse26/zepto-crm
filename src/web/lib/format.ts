/** Formatting for the viewer: money, dates and times. The server stores UTC; this file shows local time. */

const digitsCache = new Map<string, number>();
function fractionDigits(currency: string): number {
  let digits = digitsCache.get(currency);
  if (digits === undefined) {
    try {
      digits =
        new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
          .maximumFractionDigits ?? 2;
    } catch {
      digits = 2;
    }
    digitsCache.set(currency, digits);
  }
  return digits;
}

/** `value` is in minor units, for example cents. */
export function formatMoney(value: number, currency: string, compact = false): string {
  const digits = fractionDigits(currency);
  const major = value / 10 ** digits;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      notation: compact ? "compact" : "standard",
      maximumFractionDigits: compact ? 1 : Number.isInteger(major) ? 0 : digits,
    }).format(major);
  } catch {
    return `${major} ${currency}`;
  }
}

/** The text of a money input for a value in minor units. */
export function moneyInputText(value: number, currency: string): string {
  const digits = fractionDigits(currency);
  const major = value / 10 ** digits;
  return Number.isInteger(major) ? String(major) : major.toFixed(digits);
}

/** Reads "1,200.50" or "1200" as minor units. Returns null if the text is not an amount. */
export function parseMoney(text: string, currency: string): number | null {
  const clean = text.replace(/[^\d.,-]/g, "").replace(/,(?=\d{3}(\D|$))/g, "").replace(",", "."); // prettier-ignore
  if (clean === "") return 0;
  const major = Number(clean);
  if (!Number.isFinite(major) || major < 0) return null;
  return Math.round(major * 10 ** fractionDigits(currency));
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(value);
}

/** Today in the time zone of the viewer, as `YYYY-MM-DD`. */
export function today(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDays(date: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  return today(new Date(y, m - 1, d + days));
}

/** A calendar date has no time zone. Noon keeps it on the same day in every zone. */
function calendarDate(date: string): Date {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

export function formatDate(date: string | null | undefined): string {
  if (!date) return "";
  const value = calendarDate(date);
  const sameYear = value.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(value);
}

export type DueState = "overdue" | "today" | "upcoming" | "none";

export function dueState(date: string | null, day = today()): DueState {
  if (!date) return "none";
  return date < day ? "overdue" : date === day ? "today" : "upcoming";
}

/** "Today", "Tomorrow", "Yesterday", or the date. */
export function formatDue(date: string | null, day = today()): string {
  if (!date) return "";
  if (date === day) return "Today";
  if (date === addDays(day, 1)) return "Tomorrow";
  if (date === addDays(day, -1)) return "Yesterday";
  return formatDate(date);
}

export function formatDateTime(ms: number): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
}

export function formatDay(ms: number): string {
  return formatDate(today(new Date(ms)));
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["week", 7 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** "5 minutes ago", "in 2 days". */
export function relativeTime(ms: number, now = Date.now()): string {
  const diff = ms - now;
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(diff) >= size) return format.format(Math.round(diff / size), unit);
  }
  return "just now";
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.charAt(0) ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.charAt(0) ?? "") : "";
  return (first + last).toUpperCase() || "?";
}

/** Shows a web address without the scheme. */
export function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}
