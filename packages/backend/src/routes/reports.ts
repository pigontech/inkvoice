import { Hono } from "hono";
import { hasPermission, requirePermission } from "../middleware/auth";
import {
  EXPORT_DATASETS,
  EXPORT_FORMATS,
  type ExportDataset,
  type ExportFormat,
  getExpenseLayout,
  getInvoiceLayout,
  getPaymentLayout,
  quickbooksCreditNotes,
} from "../services/accounting-export.formats";
import * as accountingExport from "../services/accounting-export.service";
import {
  buildDatevFile,
  type DatevChart,
  defaultBankAccount,
} from "../services/datev-export.service";
import * as reportService from "../services/report.service";
import { buildCsv, type CsvColumn, csvHeaders } from "../utils/csv";
import { todayIso } from "../utils/date";

const reports = new Hono();

// A report is a summary of the books, so it needs the same permission as the
// records behind it: invoices for revenue, tax and receivables, expenses for
// spending, both for profit and loss. A CSV download is an export.
const invoicesRead = requirePermission("invoices", "read");
const invoicesExport = requirePermission("invoices", "export");
const expensesRead = requirePermission("expenses", "read");
const expensesExport = requirePermission("expenses", "export");

reports.get("/tax-summary", invoicesRead, (c) => {
  const data = reportService.getTaxSummary({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/tax-summary/csv", invoicesExport, (c) => {
  const data = reportService.getTaxSummary({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  // Only what is in the totals, so that the columns add up to them.
  const discounts = data.early_payment_discount?.in_totals ? data.early_payment_discount.rows : [];
  const rows = [
    ...data.rows,
    ...discounts.map((r) => ({ ...r, tax_name: `Early payment discount taken: ${r.tax_name}` })),
  ];
  const cols: CsvColumn<(typeof data.rows)[number]>[] = [
    { header: "Tax Name", key: "tax_name" },
    { header: "Rate (%)", key: "tax_rate" },
    { header: "Taxable Amount", key: "taxable_amount" },
    { header: "Tax Collected", key: "tax_collected" },
  ];
  const date = todayIso();
  const headers = csvHeaders(`tax-summary-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(rows, cols));
});

reports.get("/aging", invoicesRead, (c) => {
  const data = reportService.getAgingReport();
  return c.json({ success: true, data });
});

reports.get("/aging/csv", invoicesExport, (c) => {
  const buckets = reportService.getAgingReport();
  type Row = {
    bucket: string;
    invoice_number: string;
    customer_name: string;
    due_date: string | null;
    currency: string;
    total: number;
    amount_paid: number;
    balance: number;
  };
  const rows: Row[] = [];
  for (const b of buckets) {
    for (const inv of b.invoices) {
      rows.push({
        bucket: b.label,
        invoice_number: inv.invoice_number,
        customer_name: inv.customer_name,
        due_date: inv.due_date,
        currency: inv.currency,
        total: inv.total,
        amount_paid: inv.amount_paid,
        balance: inv.open_amount,
      });
    }
  }
  const cols: CsvColumn<Row>[] = [
    { header: "Aging Bucket", key: "bucket" },
    { header: "Invoice #", key: "invoice_number" },
    { header: "Customer", key: "customer_name" },
    { header: "Due Date", key: "due_date" },
    { header: "Currency", key: "currency" },
    { header: "Total", key: "total" },
    { header: "Paid", key: "amount_paid" },
    { header: "Balance", key: "balance" },
  ];
  const date = todayIso();
  const headers = csvHeaders(`aging-report-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(rows, cols));
});

reports.get("/payment-times", invoicesRead, (c) => {
  const data = reportService.getPaymentTimes({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/payment-times/csv", invoicesExport, (c) => {
  const data = reportService.getPaymentTimes({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  const cols: CsvColumn<(typeof data)[number]>[] = [
    { header: "Customer", key: "customer_name" },
    { header: "Paid Invoices", key: "paid_count" },
    { header: "Average Days to Pay", key: "days_to_pay" },
    { header: "Paid Late", key: "late_count" },
    { header: "Average Days Late", key: "days_late" },
  ];
  const headers = csvHeaders(`payment-times-${todayIso()}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data, cols));
});

reports.get("/quote-results", invoicesRead, (c) => {
  const data = reportService.getQuoteResults({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/quote-results/csv", invoicesExport, (c) => {
  const data = reportService.getQuoteResults({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  const cols: CsvColumn<(typeof data)[number]>[] = [
    { header: "Currency", key: "currency" },
    { header: "Open", key: "open_count" },
    { header: "Open Total", key: "open_total" },
    { header: "Won", key: "won_count" },
    { header: "Won Total", key: "won_total" },
    { header: "Rejected", key: "rejected_count" },
    { header: "Rejected Total", key: "rejected_total" },
    { header: "Expired", key: "expired_count" },
    { header: "Expired Total", key: "expired_total" },
    { header: "Win Rate (%)", key: "win_rate" },
    { header: "Win Rate by Value (%)", key: "win_rate_by_value" },
    { header: "Expired Unsent", key: "expired_unsent_count" },
  ];
  const headers = csvHeaders(`quote-results-${todayIso()}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data, cols));
});

reports.get("/written-off", invoicesRead, (c) => {
  const data = reportService.getWrittenOff({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/written-off/csv", invoicesExport, (c) => {
  const data = reportService.getWrittenOff({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  const cols: CsvColumn<(typeof data.rows)[number]>[] = [
    { header: "Date", key: "date" },
    { header: "Invoice #", key: "invoice_number" },
    { header: "Customer", key: "customer_name" },
    {
      header: "Kind",
      key: "kind",
      formatter: (kind) => (kind === "bad_debt" ? "Bad debt" : "Small difference"),
    },
    { header: "Currency", key: "currency" },
    { header: "Amount", key: "amount" },
    { header: "Tax Part", key: "tax" },
  ];
  const headers = csvHeaders(`written-off-${todayIso()}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data.rows, cols));
});

reports.get("/revenue-by-customer", invoicesRead, (c) => {
  const data = reportService.getRevenueByCustomer({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/revenue-by-customer/csv", invoicesExport, (c) => {
  const data = reportService.getRevenueByCustomer({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  const cols: CsvColumn<(typeof data)[number]>[] = [
    { header: "Customer", key: "customer_name" },
    { header: "Invoices", key: "invoice_count" },
    { header: "Total Revenue", key: "total_revenue" },
    { header: "Average Invoice", key: "average_invoice" },
  ];
  const date = todayIso();
  const headers = csvHeaders(`revenue-by-customer-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data, cols));
});

reports.get("/revenue-by-product", invoicesRead, (c) => {
  const data = reportService.getRevenueByProduct({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/revenue-by-product/csv", invoicesExport, (c) => {
  const data = reportService.getRevenueByProduct({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  type Row = (typeof data.rows)[number] & Record<string, string | number>;
  const baseCols: CsvColumn<Row>[] = [
    { header: "Product", key: "product_name" },
    { header: "Quantity Sold", key: "quantity_sold" },
    { header: "Total Revenue", key: "total_revenue" },
    { header: "Average Price", key: "average_price" },
  ];
  const monthCols: CsvColumn<Row>[] = data.months.map((m, i) => ({
    header: `Units ${m}`,
    key: `_month_${i}`,
    formatter: (_v, row) => String(row.monthly_quantities[i] ?? 0),
  }));
  const cols = [...baseCols, ...monthCols];
  const date = todayIso();
  const headers = csvHeaders(`revenue-by-product-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data.rows as Row[], cols));
});

reports.get("/expenses-by-category", expensesRead, (c) => {
  const data = reportService.getExpensesByCategory({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/expenses-by-category/csv", expensesExport, (c) => {
  const data = reportService.getExpensesByCategory({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  const cols: CsvColumn<(typeof data.rows)[number]>[] = [
    { header: "Category", key: "category" },
    { header: "Count", key: "count" },
    { header: "Total", key: "total" },
  ];
  const date = todayIso();
  const headers = csvHeaders(`expenses-by-category-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data.rows, cols));
});

reports.get("/profit-loss", invoicesRead, expensesRead, (c) => {
  const data = reportService.getProfitAndLoss({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/profit-loss/csv", invoicesExport, expensesExport, (c) => {
  const data = reportService.getProfitAndLoss({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  const cols: CsvColumn<(typeof data.months)[number]>[] = [
    { header: "Month", key: "month" },
    { header: "Revenue", key: "revenue" },
    { header: "Expenses", key: "expenses" },
    // Only where customers paid some, so that nobody else's file changes.
    ...(data.card_fees > 0 ? [{ header: "Card Fees", key: "card_fees" } as const] : []),
    { header: "Net Income", key: "net" },
  ];
  const date = todayIso();
  const headers = csvHeaders(`profit-loss-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data.months, cols));
});

reports.get("/currency-breakdown", invoicesRead, (c) => {
  const data = reportService.getCurrencyBreakdown({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  return c.json({ success: true, data });
});

reports.get("/currency-breakdown/csv", invoicesExport, (c) => {
  const data = reportService.getCurrencyBreakdown({
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  });
  const cols: CsvColumn<(typeof data.rows)[number]>[] = [
    { header: "Currency", key: "currency" },
    { header: "Invoices", key: "invoice_count" },
    { header: "Native Total", key: "native_total" },
    { header: "Rate", key: "exchange_rate" },
    { header: `Base Total (${data.base_currency})`, key: "base_total" },
  ];
  const date = todayIso();
  const headers = csvHeaders(`currency-breakdown-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(data.rows, cols));
});

reports.get("/cash-flow-forecast", invoicesRead, (c) => {
  const monthsParam = parseInt(c.req.query("months") || "6", 10);
  const months = Math.min(Math.max(Number.isFinite(monthsParam) ? monthsParam : 6, 1), 24);
  const data = reportService.getCashFlowForecast(months);
  return c.json({ success: true, data });
});

reports.get("/cash-flow-forecast/csv", invoicesExport, (c) => {
  const monthsParam = parseInt(c.req.query("months") || "6", 10);
  const months = Math.min(Math.max(Number.isFinite(monthsParam) ? monthsParam : 6, 1), 24);
  const data = reportService.getCashFlowForecast(months);
  const date = todayIso();
  type Row = {
    month: string;
    expected_invoiced: number;
    expected_recurring: number | null;
    total: number | null;
  };
  // The balances that are past due or have no due date have no collection month, so each
  // is one labelled line after the months, with Recurring and Total Expected left empty:
  // the Total Expected column still adds up to the months alone.
  const rows: Row[] = [
    ...data.map(({ month, expected_invoiced, expected_recurring, total }) => ({
      month,
      expected_invoiced,
      expected_recurring,
      total,
    })),
    {
      month: `Overdue before ${date} (not in Total Expected)`,
      expected_invoiced: data[0]?.overdue_receivables ?? 0,
      expected_recurring: null,
      total: null,
    },
    {
      month: "Without a due date (not in Total Expected)",
      expected_invoiced: data[0]?.undated_receivables ?? 0,
      expected_recurring: null,
      total: null,
    },
  ];
  const cols: CsvColumn<Row>[] = [
    { header: "Month", key: "month" },
    { header: "Outstanding Invoices", key: "expected_invoiced" },
    { header: "Recurring Invoices", key: "expected_recurring" },
    { header: "Total Expected", key: "total" },
  ];
  const headers = csvHeaders(`cash-flow-forecast-${date}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(rows, cols));
});

// Accounting export: QuickBooks Online / Xero-compatible CSV for invoices,
// credit notes, payments and expenses over a date range. One handler dispatches on
// ?format=xero|quickbooks and ?dataset=invoices|credit_notes|payments|expenses.
reports.get("/accounting-export/csv", (c) => {
  const formatParam = c.req.query("format");
  const datasetParam = c.req.query("dataset");
  const format: ExportFormat = EXPORT_FORMATS.includes(formatParam as ExportFormat)
    ? (formatParam as ExportFormat)
    : "xero";
  const dataset: ExportDataset = EXPORT_DATASETS.includes(datasetParam as ExportDataset)
    ? (datasetParam as ExportDataset)
    : "invoices";

  // The dataset picks the records, so it picks the permission too.
  const resource = dataset === "expenses" ? "expenses" : "invoices";
  if (!hasPermission(c.get("user"), resource, "export")) {
    return c.json({ success: false, error: "Forbidden" }, 403);
  }

  if (format === "xero" && dataset === "credit_notes") {
    return c.json(
      { success: false, error: "The invoices file for Xero has the credit notes in it" },
      400,
    );
  }

  const range = {
    date_from: c.req.query("date_from"),
    date_to: c.req.query("date_to"),
  };
  const opts = {
    salesAccount: c.req.query("sales_account") || "200",
    expenseAccount: c.req.query("expense_account") || "400",
  };

  let csv: string;
  let stem: string;
  if (dataset === "payments") {
    const layout = getPaymentLayout(format);
    csv = buildCsv(accountingExport.getPaymentExportRows(range), layout.columns);
    stem = layout.filenameStem;
  } else if (dataset === "expenses") {
    const layout = getExpenseLayout(format, opts);
    csv = buildCsv(accountingExport.getExpenseExportRows(range), layout.columns);
    stem = layout.filenameStem;
  } else if (dataset === "credit_notes") {
    const rows = accountingExport.getInvoiceExportRows(range, "credit_note");
    csv = buildCsv(rows, quickbooksCreditNotes.columns);
    stem = quickbooksCreditNotes.filenameStem;
  } else {
    const layout = getInvoiceLayout(format, opts);
    const type = format === "quickbooks" ? "invoice" : undefined;
    csv = buildCsv(accountingExport.getInvoiceExportRows(range, type), layout.columns);
    stem = layout.filenameStem;
  }

  const headers = csvHeaders(`inkvoice-${stem}-${todayIso()}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(csv);
});

// DATEV Buchungsstapel (EXTF) for a German accountant: invoices and credit
// notes, or payments, over a range inside one fiscal year. The numbers that
// identify the accountant's DATEV client come with the request.
reports.get("/accounting-export/datev", (c) => {
  if (!hasPermission(c.get("user"), "invoices", "export")) {
    return c.json({ success: false, error: "Forbidden" }, 403);
  }
  const q = (k: string) => c.req.query(k) ?? "";
  const chart: DatevChart = q("chart") === "04" ? "04" : "03";
  const accountLength = Number(q("account_length") || 4);
  const { body, filename } = buildDatevFile(q("dataset") === "payments" ? "payments" : "invoices", {
    consultantNumber: Number(q("consultant_number")),
    clientNumber: Number(q("client_number")),
    chart,
    accountLength,
    debtorAccount: Number(q("debtor_account") || 10 ** accountLength),
    bankAccount: Number(q("bank_account") || defaultBankAccount(chart)),
    from: q("date_from"),
    to: q("date_to"),
  });
  c.header("Content-Type", "text/csv; charset=windows-1252");
  c.header("Content-Disposition", `attachment; filename="${filename}"`);
  return c.body(body as Uint8Array<ArrayBuffer>);
});

export { reports };
