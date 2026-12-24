import type { TFunction } from "@/i18n";

/** Where a custom field belongs. Invoices, quotes, credit notes and recurring invoices share theirs. */
export const FIELD_PLACES = ["customer", "document", "line_item"] as const;
export type FieldPlace = (typeof FIELD_PLACES)[number];

export const FIELD_TYPES = ["text", "number", "date", "checkbox", "select", "url"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface CustomField {
  id: string;
  place: FieldPlace;
  /** The name in the API and in templates. It never changes. */
  key: string;
  label: string;
  type: FieldType;
  /** What a "select" offers. */
  options: string[];
  required: boolean;
  show_on_documents: boolean;
  position: number;
  archived_at: string | null;
}

/** What the server takes for a new or a changed field. */
export interface CustomFieldInput {
  label?: string;
  options?: string[];
  required?: boolean;
  show_on_documents?: boolean;
  archived?: boolean;
}

export type FieldValue = string | number | boolean;

/** The custom fields of a record, by key. A field without a value is not in it. */
export type FieldValues = Record<string, FieldValue>;

/** The most fields one place can have in use, and the longest label and text. */
export const MAX_FIELDS = 20;
export const MAX_FIELD_LABEL = 60;
export const MAX_FIELD_TEXT = 500;

const isHttpUrl = (value: string) => {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/** A stored link, when it is one that can be opened. */
export const fieldLink = (value: FieldValue): string | null =>
  typeof value === "string" && /^https?:\/\//i.test(value) && isHttpUrl(value) ? value : null;

/** What a form asks for: the fields in use, and an archived one the record still has a value for. */
export function formFields(
  fields: CustomField[],
  place: FieldPlace,
  values: FieldValues,
): CustomField[] {
  return fields.filter((f) => f.place === place && (!f.archived_at || f.key in values));
}

/** The same values with one changed. An empty one is taken out. */
export function withValue(
  values: FieldValues,
  key: string,
  value: FieldValue | null | undefined,
): FieldValues {
  const { [key]: _old, ...rest } = values;
  const empty = value === null || value === undefined || value === "" || value === false;
  return empty ? rest : { ...rest, [key]: value };
}

export const isEmptyValue = (value: FieldValue | undefined) =>
  value === undefined || (typeof value === "string" && !value.trim());

/** What the server would refuse, by key. */
export function invalidFields(
  fields: CustomField[],
  place: FieldPlace,
  values: FieldValues,
  t: TFunction,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of formFields(fields, place, values)) {
    const value = values[field.key];
    if (field.type === "url" && !isEmptyValue(value) && !isHttpUrl(String(value).trim())) {
      errors[field.key] = t("validation.invalid_url");
    }
  }
  return errors;
}

/** The required fields that are still empty, by key. A form asks for them, the server doesn't. */
export function missingFields(
  fields: CustomField[],
  place: FieldPlace,
  values: FieldValues,
  t: TFunction,
): Record<string, string> {
  const missing = fields.filter(
    (f) => f.place === place && f.required && !f.archived_at && isEmptyValue(values[f.key]),
  );
  return Object.fromEntries(
    missing.map((f) => [f.key, t("validation.required", { field: f.label })]),
  );
}

/** What a new document takes over from its customer: the values both have a field for. */
export function valuesFromCustomer(fields: CustomField[], customer: FieldValues): FieldValues {
  const own = new Map(fields.filter((f) => f.place === "document").map((f) => [f.key, f]));
  const types = new Map(fields.filter((f) => f.place === "customer").map((f) => [f.key, f.type]));
  return Object.fromEntries(
    Object.entries(customer).filter(([key, value]) => {
      const field = own.get(key);
      if (!field || field.archived_at || field.type !== types.get(key)) return false;
      return field.type !== "select" || field.options.includes(String(value));
    }),
  );
}

/**
 * A new document's values once its customer is known. What came from the
 * customer before goes with it, and what was typed stays.
 */
export function takeOver(values: FieldValues, before: FieldValues, from: FieldValues): FieldValues {
  const typed = Object.fromEntries(
    Object.entries(values).filter(([key, value]) => !(key in before && before[key] === value)),
  );
  return { ...from, ...typed };
}
