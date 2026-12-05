import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { PaginatedResponse } from "../types/common";
import type { Quote, QuoteItem, QuoteStatus, QuoteWithItems } from "../types/quote";
import { todayIso } from "../utils/date";
import { generateQuoteNumber } from "../utils/invoice-number";
import { calculateInvoiceTotals, calculateLineItem } from "../utils/tax-calculator";
import { createInvoice, getInvoice, updateInvoice } from "./invoice.service";
import { lineTaxRate } from "./tax.service";

interface QuoteFilterParams {
  status?: string;
  customer_id?: string;
  from?: string;
  to?: string;
  search?: string;
  /** ISO timestamp; returns only rows changed at/after it (integration polling). */
  updated_since?: string;
}

interface QuoteListParams extends QuoteFilterParams {
  page: number;
  limit: number;
}

interface CreateQuoteData {
  customer_id: string;
  issue_date: string;
  valid_until?: string | null;
  quote_number?: string;
  notes?: string | null;
  currency?: string;
  discount_type?: string | null;
  discount_value?: number;
  locale?: string | null;
  template_id?: string | null;
  items: {
    product_id?: string | null;
    description: string;
    quantity: number;
    unit_price: number;
    unit?: string;
    tax_id?: string | null;
    tax_rate?: number;
    sort_order?: number;
  }[];
}

function autoExpireQuotes(): void {
  const db = getDb();
  const today = todayIso();
  db.run(
    "UPDATE quotes SET status = 'expired', updated_at = datetime('now') WHERE status IN ('draft', 'sent') AND valid_until IS NOT NULL AND valid_until < ? AND deleted_at IS NULL",
    [today],
  );
}

function buildQuoteFilters(params: QuoteFilterParams): {
  where: string;
  queryParams: string[];
} {
  const conditions: string[] = ["q.deleted_at IS NULL"];
  const queryParams: string[] = [];

  if (params.status) {
    conditions.push("q.status = ?");
    queryParams.push(params.status);
  }
  if (params.customer_id) {
    conditions.push("q.customer_id = ?");
    queryParams.push(params.customer_id);
  }
  if (params.from) {
    conditions.push("q.issue_date >= ?");
    queryParams.push(params.from);
  }
  if (params.to) {
    conditions.push("q.issue_date <= ?");
    queryParams.push(params.to);
  }
  if (params.search) {
    // Match the customer name too, so searching "Acme" surfaces Acme's
    // quotes. Queries using this filter must LEFT JOIN customers c.
    conditions.push("(q.quote_number LIKE ? OR c.name LIKE ?)");
    queryParams.push(`%${params.search}%`, `%${params.search}%`);
  }
  if (params.updated_since) {
    conditions.push("q.updated_at >= ?");
    queryParams.push(params.updated_since);
  }

  return { where: `WHERE ${conditions.join(" AND ")}`, queryParams };
}

const QUOTE_STATUSES: QuoteStatus[] = [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
  "converted",
];

export interface QuoteCounts {
  /** Quotes that match the filters, per status. A status filter is not applied. */
  by_status: Record<QuoteStatus, number>;
  /** Every quote outside the trash, with no filter applied. */
  total: number;
}

/**
 * The numbers behind the quote list's status tabs: how many quotes each tab
 * holds under the other filters in effect, and how big the whole list is.
 */
export function countQuotes(
  params: Omit<QuoteFilterParams, "status" | "updated_since">,
): QuoteCounts {
  const db = getDb();
  autoExpireQuotes();

  const { where, queryParams } = buildQuoteFilters({
    customer_id: params.customer_id,
    from: params.from,
    to: params.to,
    search: params.search,
  });
  const rows = db
    .query(
      `SELECT q.status, COUNT(*) as count FROM quotes q
     LEFT JOIN customers c ON q.customer_id = c.id ${where} GROUP BY q.status`,
    )
    .all(...queryParams) as { status: string; count: number }[];
  const by_status = Object.fromEntries(QUOTE_STATUSES.map((s) => [s, 0])) as Record<
    QuoteStatus,
    number
  >;
  for (const row of rows) {
    if (row.status in by_status) by_status[row.status as QuoteStatus] = row.count;
  }

  const all = db.query("SELECT COUNT(*) as count FROM quotes WHERE deleted_at IS NULL").get() as {
    count: number;
  };
  return { by_status, total: all.count };
}

export function listQuotes(
  params: QuoteListParams,
): PaginatedResponse<Quote & { customer_name: string }> {
  const db = getDb();

  // Auto-expire quotes past their valid_until date
  autoExpireQuotes();

  const { page, limit } = params;
  const offset = (page - 1) * limit;
  const { where, queryParams } = buildQuoteFilters(params);

  const countRow = db
    .query(
      `SELECT COUNT(*) as count FROM quotes q
     LEFT JOIN customers c ON q.customer_id = c.id ${where}`,
    )
    .get(...queryParams) as { count: number };

  const items = db
    .query(
      `SELECT q.*, c.name as customer_name FROM quotes q
     LEFT JOIN customers c ON q.customer_id = c.id
     ${where} ORDER BY q.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...queryParams, limit, offset) as (Quote & { customer_name: string })[];

  return {
    items,
    total: countRow.count,
    page,
    limit,
    totalPages: Math.ceil(countRow.count / limit),
  };
}

export function getQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const quote = db
    .query(
      `SELECT q.*, c.name as customer_name, c.email as customer_email, c.id as cust_id
     FROM quotes q LEFT JOIN customers c ON q.customer_id = c.id WHERE q.id = ?`,
    )
    .get(id) as
    | (Quote & { customer_name: string; customer_email: string | null; cust_id: string })
    | null;

  if (!quote) return null;

  const items = db
    .query("SELECT * FROM quote_items WHERE quote_id = ? ORDER BY sort_order, created_at")
    .all(id) as QuoteItem[];

  return {
    ...quote,
    items,
    customer: {
      id: quote.cust_id,
      name: quote.customer_name,
      email: quote.customer_email,
    },
  };
}

export function createQuote(data: CreateQuoteData): QuoteWithItems {
  const db = getDb();

  const id = db.transaction(() => {
    const quoteId = crypto.randomBytes(16).toString("hex");
    const quoteNumber = data.quote_number || generateQuoteNumber();

    // Totals use the same rate each line is stored with.
    const rates = data.items.map((item) => lineTaxRate(item, "definition"));
    const itemInputs = data.items.map((item, i) => ({
      quantity: item.quantity,
      unit_price: item.unit_price,
      tax_rate: rates[i],
    }));
    const totals = calculateInvoiceTotals(itemInputs, data.discount_type, data.discount_value);

    db.run(
      `INSERT INTO quotes (id, quote_number, customer_id, status,
       issue_date, valid_until, subtotal, tax_total, discount_type, discount_value, discount_amount,
       total, notes, currency, locale, template_id)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        quoteId,
        quoteNumber,
        data.customer_id,
        data.issue_date,
        data.valid_until || null,
        totals.subtotal,
        totals.tax_total,
        data.discount_type || null,
        data.discount_value ?? 0,
        totals.discount_amount,
        totals.total,
        data.notes || null,
        data.currency || "USD",
        data.locale || null,
        data.template_id || null,
      ],
    );

    // Insert items
    const itemStmt = db.prepare(
      `INSERT INTO quote_items (id, quote_id, product_id, description, quantity, unit_price,
       unit, tax_id, tax_rate, tax_amount, line_total, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const [i, item] of data.items.entries()) {
      const itemId = crypto.randomBytes(16).toString("hex");
      const taxRate = rates[i];
      const calc = calculateLineItem({
        quantity: item.quantity,
        unit_price: item.unit_price,
        tax_rate: taxRate,
      });
      itemStmt.run(
        itemId,
        quoteId,
        item.product_id || null,
        item.description,
        item.quantity,
        item.unit_price,
        item.unit || "piece",
        item.tax_id || null,
        taxRate,
        calc.tax_amount,
        calc.line_total,
        item.sort_order ?? 0,
      );
    }

    return quoteId;
  })();

  return getQuote(id)!;
}

export function updateQuote(id: string, data: CreateQuoteData): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT id, status FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as {
    id: string;
    status: string;
  } | null;
  if (!existing || existing.status !== "draft") return null;

  db.transaction(() => {
    // Totals use the same rate each line is stored with.
    const rates = data.items.map((item) => lineTaxRate(item, "definition"));
    const itemInputs = data.items.map((item, i) => ({
      quantity: item.quantity,
      unit_price: item.unit_price,
      tax_rate: rates[i],
    }));
    const totals = calculateInvoiceTotals(itemInputs, data.discount_type, data.discount_value);

    db.run(
      `UPDATE quotes SET customer_id = ?, issue_date = ?, valid_until = ?,
       subtotal = ?, tax_total = ?, discount_type = ?, discount_value = ?,
       discount_amount = ?, total = ?, notes = ?,
       currency = ?, locale = ?, template_id = ?, updated_at = datetime('now') WHERE id = ?`,
      [
        data.customer_id,
        data.issue_date,
        data.valid_until || null,
        totals.subtotal,
        totals.tax_total,
        data.discount_type || null,
        data.discount_value ?? 0,
        totals.discount_amount,
        totals.total,
        data.notes || null,
        data.currency || "USD",
        data.locale || null,
        data.template_id || null,
        id,
      ],
    );

    // Replace items
    db.run("DELETE FROM quote_items WHERE quote_id = ?", [id]);
    const itemStmt = db.prepare(
      `INSERT INTO quote_items (id, quote_id, product_id, description, quantity, unit_price,
       unit, tax_id, tax_rate, tax_amount, line_total, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const [i, item] of data.items.entries()) {
      const itemId = crypto.randomBytes(16).toString("hex");
      const taxRate = rates[i];
      const calc = calculateLineItem({
        quantity: item.quantity,
        unit_price: item.unit_price,
        tax_rate: taxRate,
      });
      itemStmt.run(
        itemId,
        id,
        item.product_id || null,
        item.description,
        item.quantity,
        item.unit_price,
        item.unit || "piece",
        item.tax_id || null,
        taxRate,
        calc.tax_amount,
        calc.line_total,
        item.sort_order ?? 0,
      );
    }
  })();

  return getQuote(id)!;
}

export function deleteQuote(id: string): { success: boolean; error?: string } {
  const db = getDb();
  const existing = db
    .query("SELECT id FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { id: string } | null;
  if (!existing) return { success: false, error: "Quote not found" };

  db.run(
    "UPDATE quotes SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
    [id],
  );
  return { success: true };
}

export function publishQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status, share_token FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string; share_token: string | null } | null;
  if (!existing || !["draft", "sent"].includes(existing.status)) return null;

  const shareToken = existing.share_token || crypto.randomBytes(16).toString("hex");
  db.run(
    "UPDATE quotes SET is_published = 1, share_token = ?, updated_at = datetime('now') WHERE id = ?",
    [shareToken, id],
  );
  return getQuote(id);
}

export function sendQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string } | null;
  if (!existing || existing.status !== "draft") return null;

  db.run("UPDATE quotes SET status = 'sent', updated_at = datetime('now') WHERE id = ?", [id]);
  return getQuote(id);
}

export function acceptQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string } | null;
  if (!existing || !["sent", "draft"].includes(existing.status)) return null;

  db.run("UPDATE quotes SET status = 'accepted', updated_at = datetime('now') WHERE id = ?", [id]);
  return getQuote(id);
}

export function rejectQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string } | null;
  if (!existing || !["sent", "draft"].includes(existing.status)) return null;

  db.run("UPDATE quotes SET status = 'rejected', updated_at = datetime('now') WHERE id = ?", [id]);
  return getQuote(id);
}

export function duplicateQuote(id: string): QuoteWithItems | null {
  const existing = getQuote(id);
  if (!existing) return null;

  return createQuote({
    customer_id: existing.customer_id,
    issue_date: todayIso(),
    valid_until: existing.valid_until,
    notes: existing.notes,
    currency: existing.currency,
    locale: existing.locale,
    discount_type: existing.discount_type,
    discount_value: existing.discount_value,
    template_id: existing.template_id,
    items: existing.items.map((item) => ({
      product_id: item.product_id,
      description: item.description,
      quantity: item.quantity,
      unit_price: item.unit_price,
      unit: item.unit,
      tax_id: item.tax_id,
      tax_rate: item.tax_rate,
      sort_order: item.sort_order,
    })),
  });
}

class ConversionConflict extends Error {}

export function convertToInvoice(
  quoteId: string,
):
  | { success: true; data: { quote: QuoteWithItems; invoice_id: string } }
  | { success: false; error: string } {
  const db = getDb();
  const existing = getQuote(quoteId);
  if (!existing) return { success: false, error: "Quote not found" };
  if (existing.status === "converted") {
    return { success: false, error: "Quote has already been converted" };
  }
  if (existing.status === "rejected" || existing.status === "expired") {
    return { success: false, error: `Cannot convert a ${existing.status} quote` };
  }

  // Create the invoice and mark the quote in one transaction. The update only
  // matches a quote still open for conversion, so converting it twice at
  // once yields one invoice; the other attempt rolls back.
  const convert = db.transaction(() => {
    const invoice = createInvoice({
      customer_id: existing.customer_id,
      issue_date: todayIso(),
      notes: existing.notes,
      currency: existing.currency,
      locale: existing.locale,
      discount_type: existing.discount_type,
      discount_value: existing.discount_value,
      template_id: existing.template_id,
      items: existing.items.map((item) => ({
        product_id: item.product_id,
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        unit: item.unit,
        tax_id: item.tax_id,
        tax_rate: item.tax_rate,
        sort_order: item.sort_order,
      })),
    });

    const claim = db.run(
      "UPDATE quotes SET status = 'converted', converted_invoice_id = ?, updated_at = datetime('now') WHERE id = ? AND status NOT IN ('converted', 'rejected', 'expired')",
      [invoice.id, quoteId],
    );
    if (claim.changes !== 1) throw new ConversionConflict();
    return invoice.id;
  });

  let invoiceId: string;
  try {
    invoiceId = convert();
  } catch (err) {
    if (err instanceof ConversionConflict) {
      return { success: false, error: "Quote has already been converted" };
    }
    throw err;
  }
  const updatedQuote = getQuote(quoteId)!;
  return { success: true, data: { quote: updatedQuote, invoice_id: invoiceId } };
}

export interface QuoteInstalmentInput {
  value: number;
  unit: "percent" | "amount";
  due_offset_days: number;
  label?: string;
}

export interface QuoteInstalmentRow {
  id: string;
  quote_id: string;
  invoice_id: string;
  seq: number;
  percent: number;
  label: string;
  due_date: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function addDays(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split("T")[0];
}

export function listQuoteInstalments(quoteId: string): QuoteInstalmentRow[] {
  const db = getDb();
  return db
    .query(
      `SELECT qi.*, i.invoice_number, i.total, i.status FROM quote_instalments qi
       JOIN invoices i ON i.id = qi.invoice_id
       WHERE qi.quote_id = ? ORDER BY qi.seq ASC`,
    )
    .all(quoteId) as (QuoteInstalmentRow & {
    invoice_number: string;
    total: number;
    status: string;
  })[];
}

const FALLBACK_LABELS = ["Deposit", "Stage 2", "Stage 3", "Stage 4", "Stage 5"];

export function convertQuoteToInvoices(
  quoteId: string,
  instalments: QuoteInstalmentInput[],
):
  | {
      success: true;
      data: {
        quote: QuoteWithItems;
        invoices: {
          id: string;
          invoice_number: string;
          total: number;
          due_date: string;
          label: string;
        }[];
      };
    }
  | { success: false; error: string } {
  const db = getDb();
  const existing = getQuote(quoteId);
  if (!existing) return { success: false, error: "Quote not found" };
  if (existing.status === "converted") {
    return { success: false, error: "Quote has already been converted" };
  }
  if (existing.status === "rejected" || existing.status === "expired") {
    return { success: false, error: `Cannot convert a ${existing.status} quote` };
  }
  if (!instalments.length) return { success: false, error: "At least one instalment is required" };

  // Resolve each instalment to a percentage of the quote total.
  const percentages: number[] = instalments.map((inst) =>
    inst.unit === "amount" ? round2((inst.value / existing.total) * 100) : inst.value,
  );
  const sum = round2(percentages.reduce((a, b) => a + b, 0));
  if (Math.abs(sum - 100) > 0.01) return { success: false, error: "Instalments must total 100%" };
  if (percentages.some((p) => p <= 0))
    return { success: false, error: "Each instalment must be greater than 0" };

  const today = todayIso();

  const invoices: {
    id: string;
    invoice_number: string;
    label: string;
    dueDate: string;
    percent: number;
  }[] = [];

  db.transaction(() => {
    instalments.forEach((inst, idx) => {
      const pct = percentages[idx];
      const scale = pct / 100;
      const label =
        inst.label?.trim() ||
        (idx === instalments.length - 1
          ? "Final"
          : FALLBACK_LABELS[idx] || `Instalment ${idx + 1}`);
      const dueDate = addDays(today, inst.due_offset_days);

      // Scale each quote line by this instalment's share. Discount is carried
      // proportionally: a percentage discount scales with the subtotal, an
      // amount discount is scaled by the same share.
      const scaledDiscountValue =
        existing.discount_type === "amount"
          ? round2(existing.discount_value * scale)
          : existing.discount_value;

      const items = existing.items.map((item) => ({
        product_id: item.product_id,
        description: item.description,
        quantity: item.quantity,
        unit_price: round2(item.unit_price * scale),
        unit: item.unit,
        tax_id: item.tax_id,
        tax_rate: item.tax_rate,
        sort_order: item.sort_order,
      }));

      const invoice = createInvoice({
        customer_id: existing.customer_id,
        issue_date: today,
        due_date: dueDate,
        notes: existing.notes,
        currency: existing.currency,
        locale: existing.locale,
        discount_type: existing.discount_type,
        discount_value: scaledDiscountValue,
        template_id: existing.template_id,
        items,
      });

      invoices.push({
        id: invoice.id,
        invoice_number: invoice.invoice_number,
        label,
        dueDate,
        percent: pct,
      });
    });

    // Absorb rounding drift so the instalments exactly sum to the quote total.
    const sumTotal = round2(invoices.reduce((a, b) => a + getInvoice(b.id)!.total, 0));
    const diff = round2(existing.total - sumTotal);
    if (Math.abs(diff) > 0.009) {
      const last = invoices[invoices.length - 1];
      const lastInvoice = getInvoice(last.id)!;
      const adjustedItems = [
        ...lastInvoice.items.map((item) => ({
          product_id: item.product_id,
          description: item.description,
          quantity: item.quantity,
          unit_price: item.unit_price,
          unit: item.unit,
          tax_id: item.tax_id,
          tax_rate: item.tax_rate,
          sort_order: item.sort_order,
        })),
        {
          product_id: null,
          description: "Rounding adjustment",
          quantity: 1,
          unit_price: diff,
          unit: "piece",
          tax_id: null,
          tax_rate: 0,
          sort_order: lastInvoice.items.length,
        },
      ];
      updateInvoice(last.id, {
        customer_id: existing.customer_id,
        issue_date: today,
        due_date: lastInvoice.due_date || null,
        notes: existing.notes,
        currency: existing.currency,
        locale: existing.locale,
        discount_type: lastInvoice.discount_type,
        discount_value: lastInvoice.discount_value,
        template_id: existing.template_id,
        items: adjustedItems,
      });
    }

    const insertStmt = db.prepare(
      "INSERT INTO quote_instalments (id, quote_id, invoice_id, seq, percent, label, due_date) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    invoices.forEach((inv, idx) => {
      insertStmt.run(
        crypto.randomBytes(16).toString("hex"),
        quoteId,
        inv.id,
        idx + 1,
        inv.percent,
        inv.label,
        inv.dueDate,
      );
    });

    db.run(
      "UPDATE quotes SET status = 'converted', converted_invoice_id = ?, updated_at = datetime('now') WHERE id = ?",
      [invoices[0].id, quoteId],
    );
  })();

  const updatedQuote = getQuote(quoteId)!;
  return {
    success: true,
    data: {
      quote: updatedQuote,
      invoices: invoices.map((inv) => {
        const full = getInvoice(inv.id)!;
        return {
          id: inv.id,
          invoice_number: full.invoice_number,
          total: full.total,
          due_date: full.due_date || inv.dueDate,
          label: inv.label,
        };
      }),
    },
  };
}

export function createQuoteFromInvoice(
  invoiceId: string,
): { success: true; data: QuoteWithItems } | { success: false; error: string } {
  const source = getInvoice(invoiceId);
  if (!source) return { success: false, error: "Invoice not found" };
  if (source.type === "credit_note") {
    return { success: false, error: "Credit notes cannot be duplicated as quotes" };
  }
  const quote = createQuote({
    customer_id: source.customer_id,
    issue_date: todayIso(),
    valid_until: null,
    notes: source.notes,
    currency: source.currency,
    locale: source.locale,
    discount_type: source.discount_type,
    discount_value: source.discount_value,
    template_id: source.template_id,
    items: source.items.map((item) => ({
      product_id: item.product_id,
      description: item.description,
      quantity: item.quantity,
      unit_price: item.unit_price,
      unit: item.unit,
      tax_id: item.tax_id,
      tax_rate: item.tax_rate,
      sort_order: item.sort_order,
    })),
  });
  return { success: true, data: quote };
}

export function getNextNumber(): string {
  return generateQuoteNumber();
}

export function getQuoteByShareToken(shareToken: string): QuoteWithItems | null {
  const db = getDb();
  const quote = db
    .query("SELECT id, status, is_published FROM quotes WHERE share_token = ?")
    .get(shareToken) as { id: string; status: string; is_published: number } | null;

  if (!quote) return null;
  if (!quote.is_published) return null;

  return getQuote(quote.id);
}
