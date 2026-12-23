/**
 * Where a custom field belongs: to customers, to documents (invoices, quotes,
 * credit notes and recurring invoices share theirs) or to their lines.
 */
export const FIELD_PLACES = ["customer", "document", "line_item"] as const;
export type FieldPlace = (typeof FIELD_PLACES)[number];

export const FIELD_TYPES = ["text", "number", "date", "checkbox", "select", "url"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface CustomField {
  id: string;
  place: FieldPlace;
  /** The name in the API and in templates. Made from the first label, it never changes. */
  key: string;
  label: string;
  type: FieldType;
  /** What a "select" offers, empty for the other types. */
  options: string[];
  /** The web forms ask for it. The API, imports and copies don't. */
  required: boolean;
  /** Whether the built-in templates print it. */
  show_on_documents: boolean;
  position: number;
  /** Since when it is not offered any more. Records keep the value they have. */
  archived_at: string | null;
  created_at: string;
}

/** A date is an ISO date. A checkbox is only stored when it is ticked. */
export type FieldValue = string | number | boolean;

/** The custom fields of a record, as the API returns them. */
export interface CustomFieldValues {
  custom_fields: Record<string, FieldValue>;
  /** The labels these fields have on this record: an issued document keeps the ones it went out with. */
  custom_field_labels: Record<string, string>;
}

/** One value as a record stores it, with what its field was like then. */
export interface StoredField {
  key: string;
  label: string;
  type: FieldType;
  value: FieldValue;
  show: boolean;
}
