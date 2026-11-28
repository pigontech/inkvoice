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
}

export const LINE_UNITS = ["piece", "hour", "day", "kg", "meter", "lump_sum"] as const;
