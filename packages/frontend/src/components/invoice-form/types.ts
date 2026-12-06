export interface LineItem {
  _key: string;
  product_id: string;
  description: string;
  quantity: number;
  unit_price: number;
  unit: string;
  tax_id: string;
  tax_rate: number;
  sort_order: number;
}

export interface TaxDef {
  id: string;
  name: string;
  rate: number;
  is_default?: number | boolean | null;
  /** VAT category (UNCL 5305); empty, S or Z for an ordinary rate. */
  category_code?: string | null;
}

/** "VAT (19%)": a tax rate's name with its rate, unless the name already says it. */
export function taxLabel(td: { name: string; rate: number }): string {
  const rate = `${td.rate}%`;
  return td.name.replace(/\s/g, "").includes(rate) ? td.name : `${td.name} (${rate})`;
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

export const LINE_UNITS = ["piece", "hour", "day", "kg", "meter", "lump_sum"] as const;

/** What the form shows about the chosen customer, and what a document inherits from it. */
export interface CustomerDetails {
  id: string;
  name: string;
  email?: string | null;
  address_line1?: string | null;
  postal_code?: string | null;
  city?: string | null;
  country?: string | null;
  currency?: string | null;
  language?: string | null;
  einvoice_format?: string | null;
  default_template_id?: string | null;
  available_credit?: number | string | null;
  einvoice_receiver_id?: string | null;
  peppol_reachable?: number | null;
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
    product_id: "",
    description: "",
    quantity: 1,
    unit_price: 0,
    unit: "piece",
    tax_id: tax?.id ?? "",
    tax_rate: tax?.rate ?? 0,
    sort_order: sortOrder,
  };
}

export function isBlankItem(item: LineItem): boolean {
  return !item.product_id && !item.description.trim() && item.unit_price === 0;
}

/** A stored invoice or quote line, in the shape the form edits. */
export function fromApiItem(it: any, index: number): Omit<LineItem, "_key"> {
  return {
    product_id: it.product_id || "",
    description: it.description,
    quantity: it.quantity,
    unit_price: it.unit_price,
    unit: it.unit || "piece",
    tax_id: it.tax_id || "",
    tax_rate: it.tax_rate ?? 0,
    sort_order: it.sort_order ?? index,
  };
}
