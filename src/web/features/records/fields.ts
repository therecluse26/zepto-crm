/**
 * The fields of each record type, as the UI shows them. A table column, a row of the properties panel and
 * an inline editor all read the same model. Custom fields come from the workspace configuration.
 */
import type { Entity } from "../../../shared/config";
import type { AnyRecord, Deal, FieldDef, FieldOption, Person } from "../../../shared/types";
import type { Boot } from "../../app/session";
import type { UpdateInput } from "../../lib/records";

export type FieldKind =
  | "name"
  | "text"
  | "longtext"
  | "email"
  | "phone"
  | "url"
  | "domain"
  | "number"
  | "money"
  | "date"
  | "time"
  | "user"
  | "company"
  | "select"
  | "multiselect"
  | "stage"
  | "status"
  | "tags";

export type Change = Pick<UpdateInput, "patch" | "optimistic">;

export interface FieldModel {
  /** The key for sort and filter requests: a built-in key or `custom.<fieldId>`. */
  key: string;
  label: string;
  kind: FieldKind;
  get(record: AnyRecord): unknown;
  /** Builds the request that saves a new value. A field without `set` is read only. */
  set?(value: unknown, record: AnyRecord): Change;
  options?: FieldOption[];
  /** Column width in pixels. */
  width: number;
  sortable?: boolean;
  required?: boolean;
  /** Where the field shows. Default: in tables and on the record page. */
  show?: "table" | "detail";
}

export interface RecordLink {
  id: string;
  name: string;
}

type Loose = Record<string, unknown>;

function plain(
  key: string,
  label: string,
  kind: FieldKind,
  width: number,
  extra: Partial<FieldModel> = {},
): FieldModel {
  return {
    key,
    label,
    kind,
    width,
    sortable: true,
    get: (record) => (record as unknown as Loose)[key],
    set: (value) => ({ patch: { [key]: value } }),
    ...extra,
  };
}

const readOnly = { set: undefined };

const company: FieldModel = {
  key: "companyId",
  label: "Company",
  kind: "company",
  width: 150,
  get: (record) => {
    const r = record as Person | Deal;
    return r.companyId ? ({ id: r.companyId, name: r.companyName ?? "" } satisfies RecordLink) : null;
  },
  set: (value) => {
    const link = value as RecordLink | null;
    return {
      patch: { companyId: link?.id ?? null },
      optimistic: { companyId: link?.id ?? null, companyName: link?.name ?? null },
    };
  },
};
const owner = plain("ownerId", "Owner", "user", 140, { sortable: false });
const tags = plain("tagIds", "Tags", "tags", 130, { sortable: false });
const created = plain("createdAt", "Created", "time", 112, readOnly);

function customField(def: FieldDef): FieldModel {
  const kind: FieldKind = def.type === "multiselect" ? "multiselect" : def.type;
  return {
    key: `custom.${def.id}`,
    label: def.label,
    kind,
    width: def.type === "number" || def.type === "date" ? 130 : 170,
    sortable: def.type === "text" || def.type === "number" || def.type === "date" || def.type === "url",
    options: def.options ?? undefined,
    get: (record) => record.custom[def.id] ?? null,
    set: (value) => ({ patch: { custom: { [def.id]: value } } }),
  };
}

/** All fields of an entity, in display order. */
export function fieldsFor(entity: Entity, boot: Boot): FieldModel[] {
  const custom = boot
    .fieldsOf(entity)
    .filter((def) => def.archivedAt === null)
    .map(customField);
  if (entity === "person") {
    return [
      plain("name", "Name", "name", 180, { ...readOnly, show: "table" }),
      plain("firstName", "First name", "text", 150, { show: "detail" }),
      plain("lastName", "Last name", "text", 150, { show: "detail" }),
      plain("email", "Email", "email", 206),
      company,
      plain("title", "Job title", "text", 134),
      plain("phone", "Phone", "phone", 124),
      owner,
      tags,
      ...custom,
      created,
    ];
  }
  if (entity === "company") {
    return [
      plain("name", "Name", "name", 240, { ...readOnly, show: "table" }),
      plain("name", "Name", "text", 240, { required: true, show: "detail" }),
      plain("domain", "Domain", "domain", 190),
      plain("phone", "Phone", "phone", 150),
      plain("address", "Address", "longtext", 240),
      owner,
      tags,
      ...custom,
      created,
    ];
  }
  const pipelines = boot.activePipelines;
  return [
    plain("name", "Name", "name", 240, { ...readOnly, show: "table" }),
    plain("name", "Name", "text", 260, { required: true, show: "detail" }),
    plain("value", "Value", "money", 110),
    {
      key: "pipelineId",
      label: "Pipeline",
      kind: "select",
      width: 150,
      show: "detail",
      required: true,
      options: pipelines.map((p) => ({ id: p.id, label: p.name })),
      get: (record) => (record as Deal).pipelineId,
      set: (value) => {
        const first = boot.pipelineById(value as string)?.stages[0];
        return {
          patch: { pipelineId: value },
          optimistic: { pipelineId: value, ...(first ? { stageId: first.id } : {}) },
        };
      },
    },
    plain("stageId", "Stage", "stage", 140, { sortable: false, required: true }),
    plain("status", "Status", "status", 90, { ...readOnly, sortable: false, show: "table" }),
    company,
    owner,
    plain("expectedCloseDate", "Expected close", "date", 130),
    tags,
    ...custom,
    created,
  ];
}

/** The columns of a table when the user did not choose columns. Custom fields are not in this list. */
export const DEFAULT_COLUMNS: Record<Entity, string[]> = {
  person: ["name", "email", "companyId", "title", "phone", "ownerId", "tagIds", "createdAt"],
  company: ["name", "domain", "phone", "ownerId", "tagIds", "createdAt"],
  deal: ["name", "value", "stageId", "status", "companyId", "ownerId", "expectedCloseDate", "tagIds"],
};

export function tableColumns(entity: Entity, boot: Boot, keys = DEFAULT_COLUMNS[entity]): FieldModel[] {
  const all = fieldsFor(entity, boot).filter((field) => field.show !== "detail");
  const byKey = new Map(all.map((field) => [field.key, field]));
  const name = byKey.get("name");
  const rest = keys.filter((key) => key !== "name").flatMap((key) => byKey.get(key) ?? []);
  return name ? [name, ...rest] : rest;
}

/** The columns that the user can show or hide. The name column is not a choice. */
export function columnChoices(entity: Entity, boot: Boot): FieldModel[] {
  return fieldsFor(entity, boot).filter((field) => field.show !== "detail" && field.key !== "name");
}

export function detailFields(entity: Entity, boot: Boot): FieldModel[] {
  return fieldsFor(entity, boot).filter((field) => field.show !== "table");
}
