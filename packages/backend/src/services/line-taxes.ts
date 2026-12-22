import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { LineTax } from "../types/invoice";
import { type PricedLine, type TaxSummaryRow, taxSummary } from "../utils/tax-calculator";
import type { LineTaxPart } from "./tax.service";

/**
 * The taxes of invoice and quote lines. A line with one tax keeps it in its
 * own tax_id, tax_rate and tax_amount; a line with a combined tax (such as
 * GST + QST) also keeps a row per part here, with the rate and amount it was
 * priced with.
 */
type DocumentKind = "invoice" | "quote";

const STORAGE = {
  invoice: { table: "invoice_item_taxes", itemColumn: "invoice_item_id" },
  quote: { table: "quote_item_taxes", itemColumn: "quote_item_id" },
} as const;

interface StoredPart {
  item_id: string;
  tax_definition_id: string | null;
  tax_name: string;
  definition_name: string | null;
  tax_rate: number;
  category_code: string | null;
  tax_amount: number;
}

/** Stores the parts of a line's combined tax, each with its amount. */
export function insertLineTaxes(
  kind: DocumentKind,
  itemId: string,
  parts: LineTaxPart[],
  amounts: number[],
  lineNet: number,
): void {
  const { table, itemColumn } = STORAGE[kind];
  const insert = getDb().prepare(
    `INSERT INTO ${table} (id, ${itemColumn}, tax_definition_id, tax_name, tax_rate,
     category_code, taxable_amount, tax_amount, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  parts.forEach((part, i) => {
    insert.run(
      crypto.randomBytes(16).toString("hex"),
      itemId,
      part.tax_id,
      part.name,
      part.rate,
      part.category_code || "S",
      lineNet,
      amounts[i] ?? 0,
      i,
    );
  });
}

/** Copies a line's combined tax parts to another line, with the amounts that one was priced with. */
export function copyLineTaxes(
  kind: DocumentKind,
  fromItemId: string,
  toItemId: string,
  priced: PricedLine,
): void {
  const { table, itemColumn } = STORAGE[kind];
  const db = getDb();
  const rows = db
    .query(`SELECT * FROM ${table} WHERE ${itemColumn} = ? ORDER BY sort_order, rowid`)
    .all(fromItemId) as Record<string, unknown>[];
  const insert = db.prepare(
    `INSERT INTO ${table} (id, ${itemColumn}, tax_definition_id, tax_name, tax_rate,
     category_code, taxable_amount, tax_amount, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  rows.forEach((row, i) => {
    insert.run(
      crypto.randomBytes(16).toString("hex"),
      toItemId,
      row.tax_definition_id as string | null,
      row.tax_name as string,
      row.tax_rate as number,
      row.category_code as string | null,
      priced.line_total,
      priced.tax_amounts[i] ?? 0,
      row.sort_order as number,
    );
  });
}

/**
 * Every tax on each of the given stored lines, by line id: the parts of a
 * combined tax, or the line's one tax ([] for a line without any).
 */
export function lineTaxesOf(
  kind: DocumentKind,
  items: { id: string; tax_id: string | null; tax_rate: number; tax_amount: number }[],
): Map<string, LineTax[]> {
  const result = new Map<string, LineTax[]>();
  if (items.length === 0) return result;
  const db = getDb();
  const { table, itemColumn } = STORAGE[kind];
  const ids = items.map((item) => item.id);
  const placeholders = ids.map(() => "?").join(",");
  const parts = db
    .query(
      `SELECT x.${itemColumn} AS item_id, x.tax_definition_id, x.tax_name, x.tax_rate,
              x.category_code, x.tax_amount, td.name AS definition_name
       FROM ${table} x LEFT JOIN tax_definitions td ON td.id = x.tax_definition_id
       WHERE x.${itemColumn} IN (${placeholders})
       ORDER BY x.sort_order, x.rowid`,
    )
    .all(...ids) as StoredPart[];
  const partsByItem = new Map<string, StoredPart[]>();
  for (const part of parts) {
    const list = partsByItem.get(part.item_id) ?? [];
    list.push(part);
    partsByItem.set(part.item_id, list);
  }

  const taxIds = [...new Set(items.map((item) => item.tax_id).filter((id): id is string => !!id))];
  const names = new Map<string, string>();
  if (taxIds.length > 0) {
    const rows = db
      .query(
        `SELECT id, name FROM tax_definitions WHERE id IN (${taxIds.map(() => "?").join(",")})`,
      )
      .all(...taxIds) as { id: string; name: string }[];
    for (const row of rows) names.set(row.id, row.name);
  }

  for (const item of items) {
    const own = partsByItem.get(item.id) ?? [];
    if (own.length > 1) {
      result.set(
        item.id,
        own.map((part) => ({
          tax_id: part.tax_definition_id,
          tax_name: part.definition_name ?? part.tax_name,
          tax_rate: part.tax_rate,
          tax_amount: part.tax_amount,
        })),
      );
    } else if (item.tax_id || item.tax_rate) {
      result.set(item.id, [
        {
          tax_id: item.tax_id,
          tax_name: (item.tax_id && names.get(item.tax_id)) || null,
          tax_rate: item.tax_rate,
          tax_amount: item.tax_amount,
        },
      ]);
    } else {
      result.set(item.id, []);
    }
  }
  return result;
}

/** Stored lines with their `taxes` set. */
export function withLineTaxes<
  T extends { id: string; tax_id: string | null; tax_rate: number; tax_amount: number },
>(kind: DocumentKind, items: T[]): (T & { taxes: LineTax[] })[] {
  const taxes = lineTaxesOf(kind, items);
  return items.map((item) => ({ ...item, taxes: taxes.get(item.id) ?? [] }));
}

/** The tax rows of a document's totals, from its lines (with `taxes`) and discount. */
export function documentTaxSummary(
  items: { line_total: number; tax_amount: number; tax_rate: number; taxes: LineTax[] }[],
  discountAmount: number,
): TaxSummaryRow[] {
  return taxSummary(items, discountAmount || 0);
}
