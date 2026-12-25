import crypto from "node:crypto";
import { z } from "zod";
import { getDb } from "../database/connection";
import type {
  CustomField,
  CustomFieldValues,
  FieldPlace,
  FieldType,
  FieldValue,
  StoredField,
} from "../types/custom-field";
import { HttpError } from "../utils/http-error";
import { foundIn } from "../utils/search-text";

// Fields a business adds to its customers, documents and lines. A record stores
// the value of each field with the label and type of that moment, in the order
// of the fields. When a field changes, `refreshStored` brings customers and
// drafts up to date; what is out with a customer stays as it went out. A
// document that goes out also gets the fields of its customer (see migration 64).

export const MAX_FIELDS = 20;
export const MAX_LABEL = 60;
const MAX_TEXT = 500;
const MAX_URL = 2000;
const MAX_OPTIONS = 50;

/** The tables that hold the values of a place, and which of their rows can still change. */
const STORES: Record<FieldPlace, { table: string; open: string }[]> = {
  customer: [{ table: "customers", open: "1" }],
  document: [
    { table: "invoices", open: "status = 'draft'" },
    { table: "quotes", open: "status = 'draft' AND is_published = 0" },
  ],
  line_item: [
    {
      table: "invoice_items",
      open: "invoice_id IN (SELECT id FROM invoices WHERE status = 'draft')",
    },
    {
      table: "quote_items",
      open: "quote_id IN (SELECT id FROM quotes WHERE status = 'draft' AND is_published = 0)",
    },
  ],
};

type ValueTable = "customers" | "invoices" | "quotes" | "invoice_items" | "quote_items";

// ---- The fields

interface FieldRow {
  id: string;
  place: FieldPlace;
  key: string;
  label: string;
  type: FieldType;
  options: string | null;
  /** Options that were taken out, which a record may still have. */
  old_options: string | null;
  required: number;
  show_on_documents: number;
  position: number;
  archived_at: string | null;
  created_at: string;
}

const list = (json: string | null): string[] => (json ? (JSON.parse(json) as string[]) : []);

export function fieldRows(place: FieldPlace): FieldRow[] {
  return getDb()
    .query("SELECT * FROM custom_fields WHERE place = ? ORDER BY position, created_at, rowid")
    .all(place) as FieldRow[];
}

const toField = ({ old_options: _oldOptions, ...row }: FieldRow): CustomField => ({
  ...row,
  options: list(row.options),
  required: !!row.required,
  show_on_documents: !!row.show_on_documents,
});

/** Every field, the archived ones too, in the order they are asked for and printed. */
export function listCustomFields(place?: FieldPlace): CustomField[] {
  const places: FieldPlace[] = place ? [place] : ["customer", "document", "line_item"];
  return places.flatMap((p) => fieldRows(p).map(toField));
}

function getRow(id: string): FieldRow {
  const row = getDb().query("SELECT * FROM custom_fields WHERE id = ?").get(id) as FieldRow | null;
  if (!row) throw new HttpError(404, "Custom field not found", undefined, "NOT_FOUND");
  return row;
}

/** Letters that have no accent to drop. */
const LETTERS: Record<string, string> = {
  ı: "i",
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
};

/** The key a label gives: "Bestell-Nr." becomes bestell_nr. */
function keyBase(label: string): string {
  const key = label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ıßæœøłđ]/g, (letter) => LETTERS[letter])
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .slice(0, 40)
    .replace(/^_+|_+$/g, "");
  if (!key) return "field";
  return /^\d/.test(key) ? `field_${key}` : key;
}

function freeKey(label: string, taken: Set<string>): string {
  const base = keyBase(label);
  // A name every object has would be read from there where a value is missing.
  const isFree = (key: string) => !taken.has(key) && !(key in {});
  if (isFree(base)) return base;
  let n = 2;
  while (!isFree(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

function refuse(field: string, message: string): never {
  throw new HttpError(400, message, { [field]: [message] }, "VALIDATION_FAILED");
}

function checkLabel(value: string): string {
  const label = value.replace(/\s+/g, " ").trim();
  if (!label) refuse("label", "Enter a label");
  if (label.length > MAX_LABEL) refuse("label", `A label can have up to ${MAX_LABEL} characters`);
  return label;
}

function checkOptions(type: FieldType, value: string[] | undefined): string[] {
  if (type !== "select") return [];
  const options = [...new Set((value ?? []).map((option) => option.trim()).filter(Boolean))];
  if (options.length === 0) refuse("options", "Add at least one choice");
  if (options.length > MAX_OPTIONS) refuse("options", `Add up to ${MAX_OPTIONS} choices`);
  if (options.some((option) => option.length > MAX_TEXT)) {
    refuse("options", `A choice can have up to ${MAX_TEXT} characters`);
  }
  return options;
}

const isFull = (rows: FieldRow[]) => rows.filter((row) => !row.archived_at).length >= MAX_FIELDS;

function refuseTooMany(rows: FieldRow[]): void {
  if (!isFull(rows)) return;
  const message = `There can be up to ${MAX_FIELDS} fields here. Archive one first.`;
  throw new HttpError(409, message, undefined, "TOO_MANY_FIELDS", { limit: MAX_FIELDS });
}

export interface NewCustomField {
  place: FieldPlace;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  /** On for documents and lines, off for customers unless it says so. */
  show_on_documents?: boolean;
}

export function createCustomField(data: NewCustomField): CustomField {
  const label = checkLabel(data.label);
  const options = checkOptions(data.type, data.options);
  const id = crypto.randomBytes(16).toString("hex");
  getDb().transaction(() => {
    const rows = fieldRows(data.place);
    refuseTooMany(rows);
    getDb().run(
      `INSERT INTO custom_fields (id, place, key, label, type, options, required, show_on_documents, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        data.place,
        freeKey(label, new Set(rows.map((row) => row.key))),
        label,
        data.type,
        data.type === "select" ? JSON.stringify(options) : null,
        data.required ? 1 : 0,
        (data.show_on_documents ?? data.place !== "customer") ? 1 : 0,
        Math.max(-1, ...rows.map((row) => row.position)) + 1,
      ],
    );
  })();
  return toField(getRow(id));
}

export interface CustomFieldChanges {
  label?: string;
  options?: string[];
  required?: boolean;
  show_on_documents?: boolean;
  archived?: boolean;
}

/** Changes a field. Its key, place and type stay, as records have values of that type. */
export function updateCustomField(id: string, data: CustomFieldChanges): CustomField {
  getDb().transaction(() => {
    const row = getRow(id);
    const label = data.label === undefined ? row.label : checkLabel(data.label);
    const before = list(row.options);
    const options = data.options ? checkOptions(row.type, data.options) : before;
    const oldOptions = [...new Set([...list(row.old_options), ...before])].filter(
      (option) => !options.includes(option),
    );
    if (data.archived === false && row.archived_at) refuseTooMany(fieldRows(row.place));
    const archivedAt =
      data.archived === undefined
        ? row.archived_at
        : data.archived
          ? (row.archived_at ?? new Date().toISOString())
          : null;
    getDb().run(
      `UPDATE custom_fields SET label = ?, options = ?, old_options = ?, required = ?,
       show_on_documents = ?, archived_at = ? WHERE id = ?`,
      [
        label,
        row.type === "select" ? JSON.stringify(options) : null,
        oldOptions.length > 0 ? JSON.stringify(oldOptions) : null,
        Number(data.required ?? row.required),
        Number(data.show_on_documents ?? row.show_on_documents),
        archivedAt,
        id,
      ],
    );
    refreshStored(row.place);
  })();
  return toField(getRow(id));
}

/** Puts the fields of a place in this order. Those it leaves out follow in the order they had. */
export function orderCustomFields(place: FieldPlace, ids: string[]): CustomField[] {
  getDb().transaction(() => {
    const at = (row: FieldRow) => {
      const index = ids.indexOf(row.id);
      return index < 0 ? ids.length : index;
    };
    const update = getDb().prepare("UPDATE custom_fields SET position = ? WHERE id = ?");
    fieldRows(place)
      .sort((a, b) => at(a) - at(b))
      .forEach((row, position) => {
        update.run(position, row.id);
      });
    refreshStored(place);
  })();
  return listCustomFields(place);
}

function isInUse({ place, key }: FieldRow): boolean {
  const columns = STORES[place].map(({ table }) => ({ table, column: "custom_values" }));
  // Documents that are out have a copy of their customer's fields.
  if (place === "customer") {
    for (const table of ["invoices", "quotes"]) columns.push({ table, column: "customer_fields" });
  }
  return columns.some(({ table, column }) =>
    getDb()
      .query(
        `SELECT 1 FROM ${table} t, json_each(t.${column}) f
         WHERE json_extract(f.value, '$.key') = ? LIMIT 1`,
      )
      .get(key),
  );
}

/** Deletes a field no record has a value for. Any other one can be archived. */
export function deleteCustomField(id: string): CustomField {
  const row = getRow(id);
  if (isInUse(row)) {
    throw new HttpError(
      409,
      "This field is in use, so it can't be deleted. Archive it instead.",
      undefined,
      "CUSTOM_FIELD_IN_USE",
    );
  }
  getDb().run("DELETE FROM custom_fields WHERE id = ?", [id]);
  return toField(row);
}

// ---- Values

export function httpUrl(value: string): string | null {
  try {
    const { protocol, href } = new URL(value);
    return protocol === "http:" || protocol === "https:" ? href : null;
  } catch {
    return null;
  }
}

const isDate = (value: string) => z.iso.date().safeParse(value).success;

/**
 * Checks one value for a field. Null means that the record has none: that is
 * what an empty text and a box that is not ticked come to.
 */
export function checkValue(
  {
    label,
    type,
    options,
    old_options,
  }: Pick<FieldRow, "label" | "type" | "options" | "old_options">,
  value: unknown,
): { value: FieldValue | null } | { error: string } {
  if (value === null || value === undefined || value === "" || value === false) {
    return { value: null };
  }
  if (type === "checkbox") {
    return value === true ? { value } : { error: `"${label}" must be true or false` };
  }
  if (type === "number") {
    return typeof value === "number" && Number.isFinite(value)
      ? { value }
      : { error: `"${label}" must be a number` };
  }
  if (typeof value !== "string") return { error: `"${label}" must be a text` };
  const text = value.trim();
  if (!text) return { value: null };
  if (type === "date") {
    return isDate(text)
      ? { value: text }
      : { error: `"${label}" must be a date such as 2026-12-31` };
  }
  if (type === "select") {
    return [...list(options), ...list(old_options)].includes(text)
      ? { value: text }
      : { error: `"${label}" has no choice "${text}"` };
  }
  if (type === "url") {
    if (!httpUrl(text)) {
      return { error: `"${label}" must be a link that starts with http:// or https://` };
    }
    if (text.length > MAX_URL) return { error: `"${label}" can have up to ${MAX_URL} characters` };
    return { value: text };
  }
  if (text.length > MAX_TEXT) return { error: `"${label}" can have up to ${MAX_TEXT} characters` };
  return { value: text };
}

/**
 * The `custom_fields` of a request body, by key. Left out means unchanged; an
 * object holds every value the record is to have, and null none.
 */
export const customFieldValues = (place: FieldPlace) =>
  z
    .record(z.string(), z.unknown())
    .nullable()
    .transform((body, ctx) => {
      const fields = new Map(fieldRows(place).map((row) => [row.key, row]));
      const values: Record<string, FieldValue> = {};
      for (const [key, given] of Object.entries(body ?? {})) {
        const field = fields.get(key);
        const checked = field ? checkValue(field, given) : { error: `There is no field "${key}"` };
        if ("error" in checked)
          ctx.addIssue({ code: "custom", path: [key], message: checked.error });
        else if (checked.value !== null) values[key] = checked.value;
      }
      return values;
    })
    .optional();

// ---- Fields from another app

/** A field of another app. Its type is null when no type here holds its values. */
export interface ForeignField {
  label: string;
  type: FieldType | null;
  options?: string[];
}

export interface ForeignValue extends ForeignField {
  value: FieldValue;
  /** The value as a text, for a place without a field. */
  text: string;
}

/**
 * The field that holds the values of another app's field: the one with its name
 * and type, or a new one, which documents don't show until somebody says so.
 * Null when there can't be one.
 */
function fieldFor(place: FieldPlace, { label, type, options }: ForeignField): FieldRow | null {
  if (!type) return null;
  const key = keyBase(label);
  const known = fieldRows(place).filter((row) => row.type === type);
  const row =
    known.find((row) => row.key === key) ?? known.find((row) => keyBase(row.label) === key);
  if (row) return row;
  try {
    return getRow(createCustomField({ place, label, type, options, show_on_documents: false }).id);
  } catch (err) {
    if (err instanceof HttpError) return null;
    throw err;
  }
}

/** Makes a field of another app, unless it is there. */
export function importField(place: FieldPlace, field: ForeignField): void {
  fieldFor(place, field);
}

/** The `custom_fields` of a record from another app, and as "Label: value" what no field holds. */
export function importValues(
  place: FieldPlace,
  values: ForeignValue[],
): { custom_fields: Record<string, FieldValue>; rest: string[] } {
  const custom_fields: Record<string, FieldValue> = {};
  const rest: string[] = [];
  for (const foreign of values) {
    const { value, text, options = [] } = foreign;
    const choices = options.length > 0 ? options : [text];
    const row = fieldFor(place, { ...foreign, options: choices });
    if (row?.type === "select" && text.length <= MAX_TEXT) {
      // A choice that is not offered any more, there or here, stays on the record.
      const old = list(row.old_options);
      if (![...list(row.options), ...old].includes(text)) {
        row.old_options = JSON.stringify([...old, text]);
        getDb().run("UPDATE custom_fields SET old_options = ? WHERE id = ?", [
          row.old_options,
          row.id,
        ]);
      }
    }
    // The form of a text field has a single line.
    const checked =
      row && !(row.type === "text" && text.includes("\n")) ? checkValue(row, value) : null;
    if (!row || !checked || "error" in checked || row.key in custom_fields) {
      rest.push(`${foreign.label}: ${text}`);
    } else if (checked.value !== null) custom_fields[row.key] = checked.value;
  }
  return { custom_fields, rest };
}

const parseStored = (json: string | null | undefined): StoredField[] =>
  json ? (JSON.parse(json) as StoredField[]) : [];

const snapshot = (row: FieldRow, value: FieldValue): StoredField => ({
  key: row.key,
  label: row.label,
  type: row.type,
  value,
  show: !!row.show_on_documents,
});

const toJson = (fields: StoredField[]) => (fields.length > 0 ? JSON.stringify(fields) : null);

/**
 * Stores the values of records, in the order of `ids`. They are checked already
 * or come from another record; one that no field fits is left out.
 */
export function storeFields(
  table: ValueTable,
  ids: string[],
  values: (Record<string, FieldValue> | null | undefined)[],
): void {
  if (!values.some((own) => own && Object.keys(own).length > 0)) return;
  const place: FieldPlace =
    table === "customers" ? "customer" : table.endsWith("_items") ? "line_item" : "document";
  const rows = fieldRows(place);
  const update = getDb().prepare(`UPDATE ${table} SET custom_values = ? WHERE id = ?`);
  ids.forEach((id, i) => {
    const own = values[i];
    if (!own) return;
    const stored = rows.flatMap((row) => {
      const checked = checkValue(row, own[row.key]);
      return "value" in checked && checked.value !== null ? [snapshot(row, checked.value)] : [];
    });
    if (stored.length > 0) update.run(JSON.stringify(stored), id);
  });
}

/** Replaces the values of one record. Without any, it keeps the ones it has. */
export function replaceFields(
  table: ValueTable,
  id: string,
  values: Record<string, FieldValue> | undefined,
): void {
  if (values === undefined) return;
  getDb().run(
    `UPDATE ${table} SET custom_values = NULL WHERE id = ? AND custom_values IS NOT NULL`,
    [id],
  );
  storeFields(table, [id], [values]);
}

/**
 * The values of a document's new lines. A line that says nothing about them, as
 * from an app that doesn't know them, keeps those of the saved line with its text.
 */
export function keptLineFields(
  lines: { description: string; custom_fields?: Record<string, FieldValue> }[],
  saved: { description: string; custom_values: string | null }[],
): (Record<string, FieldValue> | undefined)[] {
  const left = [...saved];
  return lines.map((line) => {
    const at = left.findIndex((s) => s.description.trim() === line.description.trim());
    const [before] = at < 0 ? [] : left.splice(at, 1);
    return line.custom_fields ?? (before && valuesOf(before.custom_values).custom_fields);
  });
}

/** What a new document takes over from its customer: the fields both have under one key. */
export function fieldsFromCustomer(customerId: string): Record<string, FieldValue> {
  const customer = getDb()
    .query("SELECT custom_values FROM customers WHERE id = ?")
    .get(customerId) as { custom_values: string | null } | null;
  return valuesOf(customer?.custom_values).custom_fields;
}

/** Brings the values of customers and drafts up to date with their fields. */
function refreshStored(place: FieldPlace): void {
  const rows = fieldRows(place);
  for (const { table, open } of STORES[place]) {
    const records = getDb()
      .query(`SELECT id, custom_values FROM ${table} WHERE custom_values IS NOT NULL AND ${open}`)
      .all() as { id: string; custom_values: string }[];
    const update = getDb().prepare(`UPDATE ${table} SET custom_values = ? WHERE id = ?`);
    for (const { id, custom_values } of records) {
      const values = new Map(parseStored(custom_values).map((field) => [field.key, field.value]));
      const stored = toJson(
        rows.flatMap((row) => {
          const value = values.get(row.key);
          return value === undefined ? [] : [snapshot(row, value)];
        }),
      );
      if (stored !== custom_values) update.run(stored, id);
    }
  }
}

function valuesOf(json: string | null | undefined): CustomFieldValues {
  const stored = parseStored(json);
  return {
    custom_fields: Object.fromEntries(stored.map((field) => [field.key, field.value])),
    custom_field_labels: Object.fromEntries(stored.map((field) => [field.key, field.label])),
  };
}

/** SQL for a field `f` whose value a pattern of `searchPattern` finds. A tick has no text to find. */
const FOUND = `json_extract(f.value, '$.type') <> 'checkbox'
  AND ${foundIn("json_extract(f.value, '$.value')")}`;

/** SQL that is true when a value in this column holds what its parameter, such a pattern, looks for. */
export const fieldMatches = (column: string) =>
  `EXISTS (SELECT 1 FROM json_each(${column}) f WHERE ${FOUND})`;

/** The invoices or customers with a value that a pattern of `searchPattern` finds, and that value. */
export function searchFields(
  kind: "invoice" | "customer",
  pattern: string,
  limit: number,
): { id: string; value: string }[] {
  const records =
    kind === "customer"
      ? "SELECT id, custom_values FROM customers"
      : `SELECT id, custom_values FROM invoices WHERE deleted_at IS NULL
         UNION ALL SELECT i.id, l.custom_values FROM invoice_items l
         JOIN invoices i ON i.id = l.invoice_id AND i.deleted_at IS NULL`;
  return getDb()
    .query(
      `SELECT r.id, CAST(json_extract(f.value, '$.value') AS TEXT) AS value
       FROM (${records}) r, json_each(r.custom_values) f WHERE ${FOUND} GROUP BY r.id LIMIT ?`,
    )
    .all(pattern, limit) as { id: string; value: string }[];
}

/** A row of one of the tables with its fields the way the API returns them. */
export function withCustomFields<T extends object>(row: T): T & CustomFieldValues {
  const { custom_values, customer_fields, ...rest } = row as T & {
    custom_values?: string | null;
    customer_fields?: string | null;
  };
  return { ...(rest as unknown as T), ...valuesOf(custom_values) };
}

/** The same row without them, for people outside the business. */
export function withoutCustomFields<T extends CustomFieldValues>(
  row: T,
): Omit<T, keyof CustomFieldValues> {
  const { custom_fields: _values, custom_field_labels: _labels, ...rest } = row;
  return rest;
}

/**
 * The labels of the required fields a document goes out without: its own, those
 * of its items and those of its customer. Only the web forms insist on them, so
 * what an import, a copy or an app left empty is named before it is sent.
 */
export function missingFields(kind: "invoice" | "quote", id: string): string[] {
  const db = getDb();
  const doc = db
    .query(
      `SELECT d.custom_values, c.custom_values AS customer_values
       FROM ${kind}s d LEFT JOIN customers c ON c.id = d.customer_id WHERE d.id = ?`,
    )
    .get(id) as { custom_values: string | null; customer_values: string | null } | null;
  const items = db
    .query(`SELECT custom_values FROM ${kind}_items WHERE ${kind}_id = ? AND kind = 'item'`)
    .all(id) as { custom_values: string | null }[];
  const records: Record<FieldPlace, (string | null)[]> = {
    document: doc ? [doc.custom_values] : [],
    line_item: items.map((item) => item.custom_values),
    customer: doc ? [doc.customer_values] : [],
  };
  const labels = (["document", "line_item", "customer"] as const).flatMap((place) =>
    fieldRows(place)
      .filter((row) => row.required && !row.archived_at)
      .filter(({ key }) => records[place].some((json) => !(key in valuesOf(json).custom_fields)))
      .map((row) => row.label),
  );
  return [...new Set(labels)];
}

/** What a document has to print: its own fields, those of each line and those of its customer. */
export function documentFields(kind: "invoice" | "quote", id: string) {
  const db = getDb();
  const row = db
    .query(
      `SELECT d.custom_values, COALESCE(d.customer_fields, c.custom_values) AS customer_fields
       FROM ${kind}s d LEFT JOIN customers c ON c.id = d.customer_id WHERE d.id = ?`,
    )
    .get(id) as { custom_values: string | null; customer_fields: string | null } | null;
  const lines = db
    .query(
      `SELECT id, custom_values FROM ${kind}_items WHERE ${kind}_id = ? AND custom_values IS NOT NULL`,
    )
    .all(id) as { id: string; custom_values: string }[];
  return {
    document: parseStored(row?.custom_values),
    customer: parseStored(row?.customer_fields),
    lines: new Map(lines.map((line) => [line.id, parseStored(line.custom_values)])),
  };
}
