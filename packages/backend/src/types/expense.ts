export const DISTANCE_UNITS = ["km", "mi"] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

export interface Expense {
  id: string;
  vendor: string | null;
  category: string | null;
  description: string | null;
  expense_date: string;
  amount: number;
  tax_id: string | null;
  tax_rate: number;
  tax_amount: number;
  total: number;
  currency: string;
  /** Of a mileage expense, whose amount is `distance` × `distance_rate`; null on any other. */
  distance: number | null;
  distance_unit: DistanceUnit | null;
  distance_rate: number | null;
  /** Base-currency units per 1 unit of `currency`, frozen at entry. 1 = same as base. */
  exchange_rate: number;
  receipt_reference: string | null;
  customer_id: string | null;
  is_billable: number;
  billed_invoice_id: string | null;
  notes: string | null;
  /** The schedule that made this expense, or that was made from it. */
  recurring_expense_id: string | null;
  created_at: string;
  updated_at: string;
}
