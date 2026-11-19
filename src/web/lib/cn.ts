import { extendTailwindMerge } from "tailwind-merge";

// The project has its own text sizes. The merge function must know them, or it reads `text-2xs` as a colour.
const merge = extendTailwindMerge({
  extend: { classGroups: { "font-size": [{ text: ["2xs", "xs", "sm", "base", "lg", "xl", "2xl"] }] } },
});

/** Joins class names and drops empty values. A later class wins over an earlier class for the same CSS property. */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return merge(parts.filter(Boolean).join(" "));
}
