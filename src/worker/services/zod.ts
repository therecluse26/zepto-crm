import { z } from "zod";
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from "../../shared/config";
import { isUuidV7 } from "../../shared/id";

/** Schema parts that many services use. */

export const zId = z.string().refine(isUuidV7, "Must be a UUIDv7 in lowercase");

/** Required text. Space at both ends is removed. */
export const zText = (max: number) => z.string().trim().min(1).max(max);

/** Optional text. An empty string becomes null. */
export const zOptText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v === "" ? null : v));

const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
export const zEmail = z.string().trim().toLowerCase().max(254).regex(EMAIL, "Must be an email address");
export const zOptEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .nullable()
  .transform((v) => (v === "" ? null : v))
  .refine((v) => v === null || EMAIL.test(v), "Must be an email address");

export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A calendar date, `YYYY-MM-DD`. An empty string becomes null. */
export const zOptDate = z
  .string()
  .nullable()
  .transform((v) => (v === "" ? null : v))
  .refine((v) => v === null || isCalendarDate(v), "Must be a date in the form YYYY-MM-DD");

/** Unix time in milliseconds, between the years 1970 and 2200. */
export const zTime = z.number().int().min(0).max(7_258_118_400_000);

export const zLimit = z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT);

export const zCursor = z.string().max(600).optional();
