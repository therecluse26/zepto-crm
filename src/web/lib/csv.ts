import Papa from "papaparse";
import type { Entity } from "../../shared/config";
import { moneyText } from "../../shared/money";
import type { AnyRecord, Deal, Filter, Page, Person } from "../../shared/types";
import type { Boot } from "../app/session";
import type { FieldModel } from "../features/records/fields";
import { apiGet } from "./api";
import { ENTITY_PATH } from "./records";

/**
 * A spreadsheet program runs a cell that starts with `=`, `+`, `-` or `@` as a formula. A value from a
 * record must never run as a formula on the computer of the person who opens the file. Such a cell gets
 * a `'` at the start, which a spreadsheet shows as text. A phone number or a number keeps its form.
 */
export function safeCell(text: string): string {
  if (/^[=@\t\r]/.test(text)) return `'${text}`;
  if (/^[+-]/.test(text) && /[^\d\s().,+-]/.test(text)) return `'${text}`;
  return text;
}

/** CSV text with a byte order mark, so that Excel reads it as UTF-8. */
export function csvText(header: string[], rows: string[][]): string {
  return "﻿" + Papa.unparse({ fields: header, data: rows }, { newline: "\r\n" });
}

export function downloadFile(fileName: string, text: string, type = "text/csv;charset=utf-8"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The value of a field as plain text for a file: names and labels, not IDs. */
export function cellText(field: FieldModel, record: AnyRecord, boot: Boot): string {
  const value = field.get(record);
  if (value === null || value === undefined || value === "") return "";
  const label = (id: unknown) => field.options?.find((o) => o.id === id)?.label ?? String(id);
  switch (field.kind) {
    case "money":
      return typeof value === "number" ? moneyText(value, boot.workspace.currency) : "";
    case "time":
      return typeof value === "number" ? new Date(value).toISOString() : "";
    // The email address, so that an import of the file finds the owner again.
    case "user":
      return boot.userById(value as string)?.email ?? "";
    case "company":
      return (record as Person | Deal).companyName ?? "";
    case "stage":
      return boot.stageById(value as string)?.name ?? "";
    case "select":
      return label(value);
    case "multiselect":
      return Array.isArray(value) ? value.map(label).join(", ") : "";
    case "tags":
      return Array.isArray(value)
        ? value.flatMap((id: string) => boot.tagById(id)?.name ?? []).join(", ")
        : "";
    default:
      return typeof value === "string" || typeof value === "number" ? String(value) : "";
  }
}

/**
 * Loads all records of a view, page after page, and gives the browser a CSV file.
 * Returns the number of records.
 */
export async function exportRecords(args: {
  entity: Entity;
  filter: Filter | undefined;
  columns: FieldModel[];
  boot: Boot;
  fileName: string;
  onProgress: (count: number) => void;
  signal?: AbortSignal;
}): Promise<number> {
  const { entity, columns, boot } = args;
  const rows: string[][] = [];
  let cursor: string | undefined;
  do {
    const page: Page<AnyRecord> = await apiGet(
      `/${ENTITY_PATH[entity]}/export`,
      { filter: args.filter, cursor },
      args.signal,
    );
    for (const record of page.items)
      rows.push(columns.map((field) => safeCell(cellText(field, record, boot))));
    args.onProgress(rows.length);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  downloadFile(args.fileName, csvText(columns.map((field) => field.label), rows)); // prettier-ignore
  return rows.length;
}
