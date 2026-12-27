import { createT, getLanguage, type TFunction } from "@/i18n";
import type { CustomField, FieldValues, invalidFields, missingFields } from "@/lib/custom-fields";
import { isItem, type LineKind } from "@/lib/line-kinds";
import { formatNumber } from "@/lib/utils";

export interface LineItem {
  _key: string;
  /** The picked product's unit stays available while editing the line. */
  _productUnit?: string;
  kind: LineKind;
  product_id: string;
  description: string;
  quantity: number;
  unit_price: number;
  unit: string;
  tax_id: string;
  /** The line's rate: for a combined tax, the sum of its taxes' rates. */
  tax_rate: number;
  /** The taxes of a combined tax (such as GST + QST); empty for a line with one tax. */
  taxes: LineTaxPart[];
  sort_order: number;
  /** An item of a quote that the customer can take or leave. */
  is_optional: boolean;
  custom_fields: FieldValues;
}

/** One tax of a line with a combined tax, at the rate the line is priced with. */
export interface LineTaxPart {
  tax_id: string;
  tax_rate: number;
}

export interface TaxComponent {
  id: string;
  name: string;
  rate: number;
}

export interface TaxDef {
  id: string;
  name: string;
  rate: number;
  is_default?: number | boolean | null;
  /** VAT category (UNCL 5305); empty, S or Z for an ordinary rate. */
  category_code?: string | null;
  /** The taxes a combined tax is made of, each worked out on the line amount. */
  components?: TaxComponent[];
}

/** A tax's name. The one a new installation comes with is in the language of the app. */
export function taxName(name: string): string {
  return name === "No Tax" ? createT(getLanguage())("invoices.no_tax") : name;
}

/**
 * "VAT (19%)": a tax rate's name with its rate, unless the name already says
 * it. A combined tax shows its taxes' rates: "GST + QST (5% + 9.975%)".
 */
export function taxLabel(td: { name: string; rate: number; components?: TaxComponent[] }): string {
  const name = taxName(td.name);
  if (td.components && td.components.length > 1) {
    return `${name} (${td.components.map((c) => `${formatNumber(c.rate)}%`).join(" + ")})`;
  }
  const rate = `${formatNumber(td.rate)}%`;
  const said = td.name.replace(/\s/g, "");
  return said.includes(rate) || said.includes(`${td.rate}%`) ? name : `${name} (${rate})`;
}

/** A tax row of a saved document's totals (`tax_summary`): one per tax, after the discount. */
export interface TaxSummaryRow {
  tax_id: string | null;
  name: string | null;
  rate: number;
  amount: number;
}

/** "GST (5%)", or "Tax 5%" for a rate without a tax definition. */
export function taxSummaryLabel(row: TaxSummaryRow, taxWord: string): string {
  return row.name
    ? taxLabel({ name: row.name, rate: row.rate })
    : `${taxWord} ${formatNumber(row.rate)}%`;
}

/** A saved line's rate as shown: "19%", or "5% + 9.975%" for a combined tax. */
export function lineTaxRates(item: {
  tax_rate: number;
  taxes?: { tax_rate: number }[] | null;
}): string {
  const rates =
    item.taxes && item.taxes.length > 1 ? item.taxes.map((t) => t.tax_rate) : [item.tax_rate];
  return rates.map((rate) => `${rate}%`).join(" + ");
}

/** The parts a line takes for this tax: a combined tax's taxes, or none. */
export function taxParts(td: TaxDef | null | undefined): LineTaxPart[] {
  if (!td?.components || td.components.length < 2) return [];
  return td.components.map((c) => ({ tax_id: c.id, tax_rate: c.rate }));
}

/**
 * A 0% rate with no special VAT category (not exempt, reverse charge and so
 * on). Where one exists it stands in for "no tax", so the list doesn't offer
 * two of them.
 */
export function plainZeroTax<T extends Pick<TaxDef, "rate" | "category_code">>(
  taxDefs: T[],
): T | null {
  return (
    taxDefs.find(
      (td) => td.rate === 0 && ["", "S", "Z"].includes((td.category_code ?? "").toUpperCase()),
    ) ?? null
  );
}

export const LINE_UNITS = [
  "piece",
  "hour",
  "day",
  "kg",
  "meter",
  "distance_km",
  "distance_mi",
  "lump_sum",
] as const;

/** What the form shows about the chosen customer, and what a document inherits from it. */
export interface CustomerDetails {
  id: string;
  name: string;
  email?: string | null;
  extra_emails?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  postal_code?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  currency?: string | null;
  language?: string | null;
  einvoice_format?: string | null;
  default_template_id?: string | null;
  available_credit?: number | string | null;
  einvoice_receiver_id?: string | null;
  peppol_reachable?: number | null;
  custom_fields?: FieldValues;
}

export interface TemplateOption {
  id: string;
  name: string;
  is_default?: number | boolean | null;
}

/** The customer's previous document, offered as "Same as last time". */
export interface PreviousLines {
  id: string;
  number: string;
  items: Omit<LineItem, "_key">[];
}

let nextKey = 1;
export function genKey(): string {
  return `item-${nextKey++}`;
}

export function blankItem(sortOrder: number, tax: TaxDef | null): LineItem {
  return {
    _key: genKey(),
    kind: "item",
    product_id: "",
    description: "",
    quantity: 1,
    unit_price: 0,
    unit: "piece",
    tax_id: tax?.id ?? "",
    tax_rate: tax?.rate ?? 0,
    taxes: taxParts(tax),
    sort_order: sortOrder,
    is_optional: false,
    custom_fields: {},
  };
}

/** A new heading, text or subtotal: no quantity, no price and no tax. */
export function otherLine(kind: Exclude<LineKind, "item">, sortOrder: number): LineItem {
  return { ...blankItem(sortOrder, null), kind, quantity: 0 };
}

export const isOtherLine = (
  item: LineItem,
): item is LineItem & { kind: Exclude<LineKind, "item"> } => !isItem(item);

/** What is wrong with the lines, by the names the form gives their fields. */
export function lineErrors(items: LineItem[], t: TFunction): Record<string, string> {
  const errors: Record<string, string> = {};
  items.forEach((item, i) => {
    // A subtotal without a text gets its word from the server.
    if (!item.description.trim() && item.kind !== "subtotal")
      errors[`item_${i}_description`] = t("validation.description_required");
    if (isOtherLine(item)) return;
    if (item.quantity <= 0) errors[`item_${i}_quantity`] = t("validation.must_be_positive");
    if (item.unit_price < 0) errors[`item_${i}_unit_price`] = t("validation.must_be_non_negative");
  });
  return errors;
}

/**
 * What is wrong with the custom fields of a document and its items, by the
 * names the form gives them: with `check` as `invalidFields` what the server
 * would refuse, with `missingFields` what a required field still needs.
 */
export function fieldErrors(
  check: typeof invalidFields | typeof missingFields,
  fields: CustomField[],
  values: FieldValues,
  items: LineItem[],
  t: TFunction,
): Record<string, string> {
  const errors: Record<string, string> = {};
  const add = (prefix: string, found: Record<string, string>) => {
    for (const [key, error] of Object.entries(found)) errors[`${prefix}field_${key}`] = error;
  };
  add("", check(fields, "document", values, t));
  items.forEach((item, i) => {
    if (isItem(item)) add(`item_${i}_`, check(fields, "line_item", item.custom_fields, t));
  });
  return errors;
}

export function isBlankItem(item: LineItem): boolean {
  return (
    isItem(item) &&
    !item.product_id &&
    !item.description.trim() &&
    item.unit_price === 0 &&
    Object.keys(item.custom_fields).length === 0
  );
}

/** What somebody put into a form, to compare: empty lines and the keys of the rows say nothing. */
export const formContent = (form: unknown, items: LineItem[]): string =>
  JSON.stringify([
    form,
    items
      .filter((item) => !isBlankItem(item))
      .map(({ _key, _productUnit, sort_order, ...line }) => line),
  ]);

/**
 * Whether a form still holds the very objects that were loaded or saved last. Every
 * change makes new ones, also one that brings the old content back. Not a question
 * for `formContent`: a suggested exchange rate is no loss, but has to be saved.
 */
export const isUnchanged = (
  now: { form: unknown; items: LineItem[] },
  saved: { form: unknown; items: LineItem[] },
): boolean => now.form === saved.form && now.items === saved.items;

/** A stored invoice or quote line, in the shape the form edits. */
export function fromApiItem(it: any, index: number): Omit<LineItem, "_key"> {
  return {
    kind: it.kind || "item",
    product_id: it.product_id || "",
    description: it.description,
    quantity: it.quantity,
    unit_price: it.unit_price,
    unit: it.unit || "piece",
    tax_id: it.tax_id || "",
    tax_rate: it.tax_rate ?? 0,
    // A combined tax's parts keep the rates the line was priced with.
    taxes:
      Array.isArray(it.taxes) && it.taxes.length > 1
        ? it.taxes.map((tax: any) => ({ tax_id: tax.tax_id || "", tax_rate: tax.tax_rate ?? 0 }))
        : [],
    sort_order: it.sort_order ?? index,
    is_optional: !!it.is_optional,
    custom_fields: it.custom_fields ?? {},
  };
}
