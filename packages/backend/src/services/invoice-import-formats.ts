import { normHeader } from "../utils/csv-mapping";
import type { ParsedCsv } from "../utils/csv-parser";
import type { InvoiceImportField } from "./invoice-import.service";

// The invoice exports whose columns we know. Their names mean something else
// in other files ("ID", "Balance"), so they count only when the rest of the
// file's header says which app wrote it.

/** Harvest: Invoices > Report > Export, one row for each invoice. */
const HARVEST_REPORT: Record<string, InvoiceImportField> = {
  id: "invoice_number",
  client: "customer_name",
  "issue date": "issue_date",
  // Not in the file: the guide says to add it, as an invoice keeps its due date once it is sent.
  "due date": "due_date",
  "last payment date": "paid_date",
  subject: "notes",
  "invoice amount": "total",
  "paid amount": "amount_paid",
  balance: "balance",
  subtotal: "subtotal",
  discount: "discount",
  tax: "tax",
  tax2: "tax_2",
  currency: "currency",
};

/** The line items Harvest exports next to that report. */
const HARVEST_LINES: Record<string, InvoiceImportField> = {
  "invoice id": "invoice_number",
  client: "customer_name",
  "issue date": "issue_date",
  "item description": "description",
  "item quantity": "quantity",
  "item unit price": "unit_price",
  "item discount": "line_discount",
  "item tax": "line_tax",
  "item tax2": "line_tax_2",
  currency: "currency",
};

/** FreshBooks: the invoice export, one row for each line. */
const FRESHBOOKS: Record<string, InvoiceImportField> = {
  "client name": "customer_name",
  invoice: "invoice_number",
  "invoice number": "invoice_number",
  "date issued": "issue_date",
  "date due": "due_date",
  "due date": "due_date",
  "invoice status": "status",
  "date paid": "paid_date",
  "item name": "item_name",
  "item description": "description",
  rate: "unit_price",
  quantity: "quantity",
  "discount percentage": "line_discount_percent",
  "tax 1 amount": "line_tax",
  "tax 2 amount": "line_tax_2",
  "line total": "line_total",
  currency: "currency",
};

const isReport = (h: Set<string>) =>
  ["id", "client", "issue date", "invoice amount", "last payment date"].every((n) => h.has(n));
const isLines = (h: Set<string>) =>
  ["invoice id", "client", "item quantity", "item unit price"].every((n) => h.has(n));
const isFreshBooks = (h: Set<string>) =>
  ["client name", "date issued", "item name", "line total"].every((n) => h.has(n));

const names = (headers: string[]) => new Set(headers.map(normHeader));

/** The mapping of an export we know, or null for any other file. */
export function knownInvoiceExport(headers: string[]): Record<string, InvoiceImportField> | null {
  const h = names(headers);
  let columns: Record<string, InvoiceImportField>;
  // The report with its lines joined has the columns of both.
  if (isReport(h)) columns = { ...HARVEST_LINES, ...HARVEST_REPORT };
  else if (isLines(h)) columns = HARVEST_LINES;
  else if (isFreshBooks(h)) columns = FRESHBOOKS;
  else return null;

  const out: Record<string, InvoiceImportField> = {};
  const taken = new Set<InvoiceImportField>();
  headers.forEach((header, i) => {
    const field = columns[normHeader(header)];
    if (!field || taken.has(field)) return;
    out[String(i)] = field;
    taken.add(field);
  });
  return out;
}

/**
 * Harvest's invoice report and its line items as one file: each line item with
 * the columns of its invoice in front. An invoice without line items keeps its
 * one row. The two files come in any order; null when they are not these two.
 */
export function joinHarvestFiles(
  a: ParsedCsv,
  b: ParsedCsv,
): { file: ParsedCsv; lines_without_invoice: number } | null {
  const [report, lines] = isReport(names(a.headers)) ? [a, b] : [b, a];
  if (!isReport(names(report.headers)) || !isLines(names(lines.headers))) return null;

  const column = (file: ParsedCsv, name: string) =>
    file.headers.findIndex((h) => normHeader(h) === name);
  // Two clients may each have an invoice with the same number.
  const keyOf = (row: string[], number: number, client: number) =>
    JSON.stringify([(row[number] ?? "").trim(), (row[client] ?? "").trim().toLowerCase()]);

  const itemColumns = lines.headers.flatMap((h, i) => (/^item /.test(normHeader(h)) ? [i] : []));
  const byInvoice = new Map<string, string[][]>();
  const lineKey = [column(lines, "invoice id"), column(lines, "client")] as const;
  for (const row of lines.rows) {
    const key = keyOf(row, ...lineKey);
    const list = byInvoice.get(key);
    if (list) list.push(row);
    else byInvoice.set(key, [row]);
  }

  const width = report.headers.length;
  const reportKey = [column(report, "id"), column(report, "client")] as const;
  const rows = report.rows.flatMap((invoice) => {
    const key = keyOf(invoice, ...reportKey);
    const items = byInvoice.get(key) ?? [[]];
    byInvoice.delete(key);
    const head = report.headers.map((_, i) => invoice[i] ?? "").slice(0, width);
    return items.map((item) => [...head, ...itemColumns.map((i) => item[i] ?? "")]);
  });
  let orphans = 0;
  for (const left of byInvoice.values()) orphans += left.length;
  return {
    file: { headers: [...report.headers, ...itemColumns.map((i) => lines.headers[i])], rows },
    lines_without_invoice: orphans,
  };
}
