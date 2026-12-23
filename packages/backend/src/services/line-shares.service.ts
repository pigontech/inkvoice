import { getDb } from "../database/connection";
import { type LineShare, lineShares } from "../utils/line-shares";
import type { StoredLineTax } from "../utils/tax-calculator";

interface LineRow {
  invoice_id: string;
  discount_amount: number | null;
  tax_total: number;
  exchange_rate: number;
  id: string;
  line_total: number;
  tax_rate: number;
  tax_amount: number;
  tax_name: string | null;
  part_name: string | null;
  part_rate: number | null;
  part_amount: number | null;
}

interface InvoiceLine {
  id: string;
  line_total: number;
  tax_rate: number;
  tax_amount: number;
  /** The parts of its combined tax, or its one tax. */
  taxes: StoredLineTax[];
  share: LineShare;
}

interface InvoiceLines {
  exchange_rate: number;
  lines: InvoiceLine[];
}

/** One invoice from its rows: one per line, and one per part of a combined tax. */
function toInvoice(rows: LineRow[]): InvoiceLines {
  const lines = [...Map.groupBy(rows, (row) => row.id).values()].map((parts) => {
    const { id, line_total, tax_rate, tax_amount, tax_name } = parts[0];
    const taxes =
      parts.length > 1
        ? parts.map((part) => ({
            tax_name: part.part_name,
            tax_rate: part.part_rate ?? 0,
            tax_amount: part.part_amount ?? 0,
          }))
        : [{ tax_name, tax_rate, tax_amount }];
    return { id, line_total, tax_rate, tax_amount, taxes };
  });
  const shares = lineShares(lines, rows[0]);
  return {
    exchange_rate: rows[0].exchange_rate,
    lines: lines.map((line, i) => ({ ...line, share: shares[i] })),
  };
}

/**
 * The items of the invoices `i` that `where` picks, one invoice at a time,
 * each line with its share of what was charged (lineShares).
 */
export function* invoiceLines(where: string, params: string[]): Generator<InvoiceLines> {
  const found = getDb()
    .query(
      `SELECT i.id AS invoice_id, i.discount_amount, i.tax_total,
              COALESCE(i.exchange_rate, 1) AS exchange_rate,
              ii.id, ii.line_total, ii.tax_rate, ii.tax_amount, t.name AS tax_name,
              COALESCE(xt.name, x.tax_name) AS part_name, x.tax_rate AS part_rate,
              x.tax_amount AS part_amount
       FROM invoices i
       JOIN invoice_items ii ON ii.invoice_id = i.id AND ii.kind = 'item'
       LEFT JOIN tax_definitions t ON t.id = ii.tax_id
       LEFT JOIN invoice_item_taxes x ON x.invoice_item_id = ii.id
       LEFT JOIN tax_definitions xt ON xt.id = x.tax_definition_id
       ${where}
       ORDER BY i.id, ii.sort_order, ii.created_at, ii.rowid, x.sort_order, x.rowid`,
    )
    .iterate(...params) as Iterable<LineRow>;

  let rows: LineRow[] = [];
  for (const row of found) {
    if (rows.length > 0 && rows[0].invoice_id !== row.invoice_id) {
      yield toInvoice(rows);
      rows = [];
    }
    rows.push(row);
  }
  if (rows.length > 0) yield toInvoice(rows);
}
