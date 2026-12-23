import { z } from "zod";
import type { CustomFieldValues, FieldPlace, FieldValue } from "../types/custom-field";
import type { CsvColumn } from "../utils/csv";
import { normHeader } from "../utils/csv-mapping";
import { checkValue, fieldRows } from "./custom-fields.service";
import { detectDateOrder, parseAmount, parseDate } from "./invoice-import.service";
import { getAllSettings } from "./settings.service";

// Custom fields in CSV files. An export has a column for each field after its
// own ones, and an import reads the same columns: there a field is named
// "custom:" and its key.

export type FieldColumn = `custom:${string}`;

const columnOf = (key: string): FieldColumn => `custom:${key}`;

/** The header of a field's column: its label, with the key when that name is taken. */
function headersOf(rows: { key: string; label: string }[], taken: string[]): Map<string, string> {
  const used = new Set(taken.map((header) => header.toLowerCase()));
  const headers = new Map<string, string>();
  for (const { key, label } of rows) {
    const header = used.has(label.toLowerCase()) ? `${label} (${key})` : label;
    used.add(header.toLowerCase());
    headers.set(key, header);
  }
  return headers;
}

const cellText = (value: FieldValue | undefined) =>
  value === undefined ? "" : value === true ? "Yes" : String(value);

/** The columns of an export and after them one for each field, the archived ones too. */
export function withFieldColumns<T extends CustomFieldValues>(
  columns: CsvColumn<T>[],
  place: FieldPlace,
): CsvColumn<T>[] {
  const headers = headersOf(
    fieldRows(place),
    columns.map((column) => column.header),
  );
  return [
    ...columns,
    ...[...headers].map(([key, header]) => ({
      header,
      key: "custom_fields" as keyof T & string,
      formatter: (_: unknown, row: T) => cellText(row.custom_fields[key]),
    })),
  ];
}

/** The fields an import can fill, with the label to show for each. */
export const importableFields = (place: FieldPlace) =>
  fieldRows(place)
    .filter((row) => !row.archived_at)
    .map(({ key, label }) => ({ name: columnOf(key), label }));

/** A field's name in a mapping: "custom:" and the key of a field there is. */
export const fieldColumn = (place: FieldPlace) =>
  z.custom<FieldColumn>(
    (name) => importableFields(place).some((field) => field.name === name),
    "There is no such field",
  );

/** Adds the columns that are named after a field to a suggested mapping. */
export function suggestFieldColumns<F extends string>(
  place: FieldPlace,
  headers: string[],
  mapping: Record<string, F>,
): Record<string, F | FieldColumn> {
  const out: Record<string, F | FieldColumn> = { ...mapping };
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.toLowerCase();
  for (const { key, label } of fieldRows(place).filter((row) => !row.archived_at)) {
    const names = (header: string) =>
      [label, `${label} (${key})`].some((name) => same(header, name)) ||
      normHeader(header) === normHeader(key);
    const at = headers.findIndex((header, i) => !out[String(i)] && names(header));
    if (at >= 0) out[String(at)] = columnOf(key);
  }
  return out;
}

const YES = ["yes", "true", "1", "x", "ja", "oui", "sí", "si", "evet"];
const NO = ["no", "false", "0", "nein", "non", "hayır", "hayir"];

/** Reads the fields of the rows of a file. A cell that does not fit its field is an error. */
export function fieldReader(
  place: FieldPlace,
  rows: string[][],
  mapping: Record<string, string>,
): (cells: string[]) => { values: Record<string, FieldValue> } | { error: string } {
  const cellAt = (cells: string[], col: number) =>
    // Exports put an apostrophe before what a spreadsheet would run.
    (cells[col] ?? "").trim().replace(/^'(?=[=+@-])/, "");
  const columns = fieldRows(place).flatMap((field) => {
    const col = Object.keys(mapping).find((i) => mapping[i] === columnOf(field.key));
    if (col === undefined) return [];
    const at = Number(col);
    const order =
      field.type === "date"
        ? detectDateOrder(
            rows.map((cells) => cellAt(cells, at)),
            getAllSettings().date_format,
          )
        : "mdy";
    return [{ field, at, order: order as Parameters<typeof parseDate>[1] }];
  });
  return (cells) => {
    const values: Record<string, FieldValue> = {};
    for (const { field, at, order } of columns) {
      const text = cellAt(cells, at);
      if (!text) continue;
      const word = text.toLowerCase();
      let value: unknown = text;
      if (field.type === "number") value = parseAmount(text) ?? text;
      if (field.type === "date") value = parseDate(text, order) ?? text;
      if (field.type === "checkbox") {
        value = YES.includes(word) || (NO.includes(word) ? false : text);
      }
      const checked = checkValue(field, value);
      if ("error" in checked) return { error: `${checked.error}, not "${text}"` };
      if (checked.value !== null) values[field.key] = checked.value;
    }
    return { values };
  };
}
