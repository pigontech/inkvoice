import Mustache from "mustache";
import { getDb } from "../database/connection";
import type { Customer } from "../types/customer";
import { companyAddressText, countryName } from "../utils/company-details";
import { formatCurrency, round2 } from "../utils/currency";
import { formatDateStr, todayIso } from "../utils/date";
import { escapeLines, escapeMultiline, withDocumentCsp } from "../utils/html";
import { SMALL_DIFFERENCE } from "./open-amount";
import { getAllSettings } from "./settings.service";
import { STATEMENT_TEMPLATE } from "./statement-template";

// A customer account statement: opening balance, every charge/payment/credit
// over a date range with a running balance, a closing balance, and an aging
// summary footer. Amounts are consolidated into the business base currency
// using each document's frozen exchange_rate (= 1 for single-currency users),
// matching the multi-currency consolidated reporting.

export interface StatementLine {
  raw_date: string;
  date: string;
  reference: string;
  description: string;
  charge: string;
  credit: string;
  balance: string;
}

export interface StatementAgingBucket {
  label: string;
  amount: string;
  raw: number;
}

export interface StatementData {
  customer: {
    name: string;
    contact_person: string | null;
    email: string | null;
    address: string;
    tax_id: string | null;
  };
  company: {
    name: string;
    email: string;
    phone: string;
    address: string;
    tax_id: string;
    logo: string;
  };
  period: { from: string; to: string };
  statement_date: string;
  currency: string;
  opening_balance: string;
  opening_balance_raw: number;
  closing_balance: string;
  closing_balance_raw: number;
  lines: StatementLine[];
  has_lines: boolean;
  aging: StatementAgingBucket[];
  aging_total: string;
  aging_total_raw: number;
  i18n: Record<string, string>;
  /** The language the labels are in, such as "de". */
  lang: string;
}

interface DocRow {
  invoice_number: string;
  issue_date: string;
  total: number;
  exchange_rate: number | null;
  type: string | null;
}

interface PaymentRow {
  /** Which label the line gets. */
  kind: "payment" | "early_payment_discount" | "balance_adjustment";
  date: string;
  amount: number;
  invoice_number: string;
  exchange_rate: number | null;
}

interface AgingRow {
  due_date: string | null;
  /** What was still owed on the invoice, in its own currency. */
  open: number;
  exchange_rate: number | null;
}

const LABELS: Record<"en" | "tr" | "es" | "de" | "fr", Record<string, string>> = {
  en: {
    statement: "Statement",
    statement_date: "Statement date",
    period: "Period",
    bill_to: "Bill to",
    balance_due: "Balance due",
    date: "Date",
    reference: "Reference",
    description: "Description",
    charges: "Charges",
    payments_credits: "Payments / Credits",
    balance: "Balance",
    opening_balance: "Opening balance",
    closing_balance: "Closing balance",
    no_activity: "No activity in this period.",
    aging_summary: "Aging summary (outstanding)",
    total_due: "Total due",
    invoice: "Invoice",
    credit_note: "Credit note",
    payment: "Payment",
    early_payment_discount: "Early payment discount",
    balance_adjustment: "Balance adjustment",
    current: "Current",
    footer_note:
      "This statement reflects activity for the selected period. Please contact us with any questions.",
    // The email's subject, and its period in words.
    email_subject: "{statement} from {company}, {from} to {to}",
    period_range: "{from} to {to}",
  },
  tr: {
    statement: "Hesap Özeti",
    statement_date: "Özet tarihi",
    period: "Dönem",
    bill_to: "Müşteri",
    balance_due: "Bakiye",
    date: "Tarih",
    reference: "Referans",
    description: "Açıklama",
    charges: "Borç",
    payments_credits: "Ödeme / Alacak",
    balance: "Bakiye",
    opening_balance: "Açılış bakiyesi",
    closing_balance: "Kapanış bakiyesi",
    no_activity: "Bu dönemde hareket yok.",
    aging_summary: "Yaşlandırma özeti (açık bakiye)",
    total_due: "Toplam borç",
    invoice: "Fatura",
    credit_note: "Alacak dekontu",
    payment: "Ödeme",
    early_payment_discount: "Erken ödeme indirimi",
    balance_adjustment: "Bakiye düzeltmesi",
    current: "Güncel",
    footer_note:
      "Bu özet seçilen dönemdeki hareketleri gösterir. Sorularınız için bizimle iletişime geçin.",
    // The email's subject, and its period in words.
    email_subject: "{company} hesap özeti, {from} ile {to} arası",
    period_range: "{from} ile {to} arası",
  },
  es: {
    statement: "Extracto de cuenta",
    statement_date: "Fecha del extracto",
    period: "Período",
    bill_to: "Facturar a",
    balance_due: "Saldo pendiente",
    date: "Fecha",
    reference: "Referencia",
    description: "Descripción",
    charges: "Cargos",
    payments_credits: "Pagos / Abonos",
    balance: "Saldo",
    opening_balance: "Saldo inicial",
    closing_balance: "Saldo final",
    no_activity: "Sin movimientos en este período.",
    aging_summary: "Resumen de antigüedad (pendiente)",
    total_due: "Total adeudado",
    invoice: "Factura",
    credit_note: "Nota de crédito",
    payment: "Pago",
    early_payment_discount: "Descuento por pronto pago",
    balance_adjustment: "Ajuste de saldo",
    current: "No vencido",
    footer_note:
      "Este extracto refleja los movimientos del período seleccionado. Contáctenos si tiene alguna pregunta.",
    // The email's subject, and its period in words.
    email_subject: "Extracto de cuenta de {company}, del {from} al {to}",
    period_range: "del {from} al {to}",
  },
  de: {
    statement: "Kontoauszug",
    statement_date: "Auszugsdatum",
    period: "Zeitraum",
    bill_to: "Rechnungsempfänger",
    balance_due: "Offener Saldo",
    date: "Datum",
    reference: "Referenz",
    description: "Beschreibung",
    charges: "Belastungen",
    payments_credits: "Zahlungen / Gutschriften",
    balance: "Saldo",
    opening_balance: "Anfangssaldo",
    closing_balance: "Endsaldo",
    no_activity: "Keine Bewegungen in diesem Zeitraum.",
    aging_summary: "Fälligkeitsübersicht (offen)",
    total_due: "Fälliger Gesamtbetrag",
    invoice: "Rechnung",
    credit_note: "Gutschrift",
    payment: "Zahlung",
    early_payment_discount: "Skonto",
    balance_adjustment: "Ausgleich Restbetrag",
    current: "Nicht fällig",
    footer_note:
      "Dieser Auszug zeigt die Bewegungen im ausgewählten Zeitraum. Bei Fragen kontaktieren Sie uns bitte.",
    // The email's subject, and its period in words.
    email_subject: "Kontoauszug von {company}, {from} bis {to}",
    period_range: "{from} bis {to}",
  },
  fr: {
    statement: "Relevé de compte",
    statement_date: "Date du relevé",
    period: "Période",
    bill_to: "Facturé à",
    balance_due: "Solde dû",
    date: "Date",
    reference: "Référence",
    description: "Description",
    charges: "Débits",
    payments_credits: "Paiements / Avoirs",
    balance: "Solde",
    opening_balance: "Solde d'ouverture",
    closing_balance: "Solde de clôture",
    no_activity: "Aucune activité sur cette période.",
    aging_summary: "Balance âgée (en cours)",
    total_due: "Total dû",
    invoice: "Facture",
    credit_note: "Avoir",
    payment: "Paiement",
    early_payment_discount: "Remise pour paiement anticipé",
    balance_adjustment: "Ajustement du solde",
    current: "Non échu",
    footer_note:
      "Ce relevé reflète l'activité de la période sélectionnée. N'hésitez pas à nous contacter pour toute question.",
    // The email's subject, and its period in words.
    email_subject: "Relevé de compte de {company}, du {from} au {to}",
    period_range: "du {from} au {to}",
  },
};

/**
 * SQL for the day an invoice `i` got its early-payment discount. The discount
 * has no date of its own: it comes with the latest payment.
 */
export const DISCOUNT_DATE = `COALESCE(
  (SELECT MAX(p.payment_date) FROM payments p WHERE p.invoice_id = i.id), i.issue_date)`;

/**
 * Splits a balance by how long its invoices have been due. What the open
 * invoices don't account for, such as an overpayment or a credit note on a paid
 * invoice, goes into the first bucket, so the buckets always add up to `balance`.
 */
function agingBuckets(
  rows: AgingRow[],
  asOf: string,
  labels: Record<string, string>,
  balance: number,
) {
  const buckets = [
    { key: "current", label: labels.current, raw: 0 },
    { key: "1-30", label: "1–30", raw: 0 },
    { key: "31-60", label: "31–60", raw: 0 },
    { key: "61-90", label: "61–90", raw: 0 },
    { key: "90+", label: "90+", raw: 0 },
  ];
  const asOfMs = new Date(asOf).getTime();
  let rest = balance;
  for (const r of rows) {
    const outstanding = r.open * (r.exchange_rate || 1);
    if (outstanding <= 0) continue;
    const dueDate = r.due_date || asOf;
    const days = Math.floor((asOfMs - new Date(dueDate).getTime()) / (1000 * 60 * 60 * 24));
    const idx = days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4;
    buckets[idx].raw += outstanding;
    rest -= outstanding;
  }
  buckets[0].raw += rest;
  return buckets;
}

/**
 * Compute the full statement dataset for a customer over [from, to].
 * Returns null if the customer doesn't exist.
 */
export function buildStatementData(
  customerId: string,
  from: string,
  to: string,
): StatementData | null {
  const db = getDb();
  const customer = db
    .query("SELECT * FROM customers WHERE id = ?")
    .get(customerId) as Customer | null;
  if (!customer) return null;

  const settings = getAllSettings();
  const currency = settings.currency || "USD";
  const numberFormat = settings.number_format || undefined;
  const localeOverride = customer.language || settings.locale || undefined;
  const dateFormat = settings.date_format || undefined;
  const langPrefix = (localeOverride || "en").slice(0, 2).toLowerCase();
  const lang = (langPrefix in LABELS ? langPrefix : "en") as keyof typeof LABELS;
  const labels = LABELS[lang];
  // Rounded first, so the rest of a sum that comes to nothing is not "-$0.00".
  const fmt = (n: number) => formatCurrency(round2(n), currency, numberFormat, localeOverride);
  const fdate = (d: string) => formatDateStr(d, dateFormat, localeOverride);

  // Documents (invoices + credit notes), excluding drafts and voided. Credit
  // notes carry a negative total, so a document's signed base contribution is
  // simply total * exchange_rate.
  const docs = db
    .query(
      `SELECT invoice_number, issue_date, total, exchange_rate, type
       FROM invoices
       WHERE customer_id = ? AND deleted_at IS NULL
         AND status NOT IN ('draft', 'voided')
       ORDER BY issue_date ASC, created_at ASC`,
    )
    .all(customerId) as DocRow[];

  // What was paid, and right after an invoice's latest payment the discount it
  // was settled with. A small difference written off closes the balance on its
  // own date. A bad debt is still owed, so it has no line.
  const payments = db
    .query(
      `SELECT 'payment' AS kind, p.payment_date AS date, p.amount, i.invoice_number,
              i.exchange_rate, p.rowid AS position
       FROM payments p
       JOIN invoices i ON p.invoice_id = i.id
       WHERE i.customer_id = $customer AND i.deleted_at IS NULL AND i.status != 'voided'
       UNION ALL
       SELECT 'early_payment_discount', ${DISCOUNT_DATE}, i.cash_discount_applied,
              i.invoice_number, i.exchange_rate, p.rowid
       FROM invoices i
       LEFT JOIN payments p ON p.rowid = (
         SELECT l.rowid FROM payments l WHERE l.invoice_id = i.id
         ORDER BY l.payment_date DESC, l.rowid DESC LIMIT 1)
       WHERE i.customer_id = $customer AND i.deleted_at IS NULL
         AND i.status NOT IN ('draft', 'voided') AND i.cash_discount_applied > 0
       UNION ALL
       SELECT 'balance_adjustment', i.written_off_at, ${SMALL_DIFFERENCE},
              i.invoice_number, i.exchange_rate, p.rowid
       FROM invoices i
       LEFT JOIN payments p ON p.rowid = (
         SELECT l.rowid FROM payments l WHERE l.invoice_id = i.id
         ORDER BY l.payment_date DESC, l.rowid DESC LIMIT 1)
       WHERE i.customer_id = $customer AND i.deleted_at IS NULL
         AND i.status NOT IN ('draft', 'voided') AND ${SMALL_DIFFERENCE} > 0
       ORDER BY date, position, kind DESC`,
    )
    .all({ $customer: customerId }) as PaymentRow[];

  // Opening balance = everything dated strictly before `from`.
  let opening = 0;
  for (const d of docs) {
    if (d.issue_date < from) opening += d.total * (d.exchange_rate || 1);
  }
  for (const p of payments) {
    if (p.date < from) opening -= p.amount * (p.exchange_rate || 1);
  }

  // Period transactions, merged and date-sorted (documents before payments on
  // the same day for a stable, readable order).
  type Txn = {
    raw_date: string;
    sort: number;
    reference: string;
    description: string;
    delta: number;
    isCharge: boolean;
  };
  const txns: Txn[] = [];
  for (const d of docs) {
    if (d.issue_date < from || d.issue_date > to) continue;
    const base = d.total * (d.exchange_rate || 1);
    const isCredit = d.type === "credit_note";
    txns.push({
      raw_date: d.issue_date,
      sort: 0,
      reference: d.invoice_number,
      description: isCredit ? labels.credit_note : labels.invoice,
      delta: base,
      isCharge: !isCredit,
    });
  }
  for (const p of payments) {
    if (p.date < from || p.date > to) continue;
    const base = p.amount * (p.exchange_rate || 1);
    txns.push({
      raw_date: p.date,
      sort: 1,
      reference: p.invoice_number,
      description: labels[p.kind],
      delta: -base,
      isCharge: false,
    });
  }
  txns.sort((a, b) =>
    a.raw_date < b.raw_date ? -1 : a.raw_date > b.raw_date ? 1 : a.sort - b.sort,
  );

  let running = opening;
  const lines: StatementLine[] = txns.map((tx) => {
    running += tx.delta;
    // Charge column shows positive debits; the credit column shows the absolute
    // value of payments, discounts, write-offs and credit notes (all reduce the balance).
    const charge = tx.isCharge ? fmt(tx.delta) : "";
    const credit = !tx.isCharge ? fmt(Math.abs(tx.delta)) : "";
    return {
      raw_date: tx.raw_date,
      date: fdate(tx.raw_date),
      reference: tx.reference,
      description: tx.description,
      charge,
      credit,
      balance: fmt(running),
    };
  });

  // Aging as of `to`, like the closing balance: only invoices, payments,
  // discounts, small differences and credit notes dated up to then count.
  const agingRows = db
    .query(
      `SELECT i.due_date, i.exchange_rate, i.total
         - (SELECT COALESCE(SUM(p.amount), 0) FROM payments p
            WHERE p.invoice_id = i.id AND p.payment_date <= $to)
         - IIF(${DISCOUNT_DATE} <= $to, COALESCE(i.cash_discount_applied, 0), 0)
         - IIF(i.written_off_at <= $to, ${SMALL_DIFFERENCE}, 0)
         + (SELECT COALESCE(SUM(cn.total), 0) FROM invoices cn
            WHERE cn.reference_invoice_id = i.id AND cn.type = 'credit_note'
              AND cn.deleted_at IS NULL AND cn.status NOT IN ('draft', 'voided')
              AND cn.issue_date <= $to) AS open
       FROM invoices i
       WHERE i.customer_id = $customer AND i.deleted_at IS NULL AND i.issue_date <= $to
         AND i.status NOT IN ('draft', 'voided') AND (i.type = 'invoice' OR i.type IS NULL)`,
    )
    .all({ $customer: customerId, $to: to }) as AgingRow[];
  const buckets = agingBuckets(agingRows, to, labels, running);

  const addr = escapeLines([
    customer.address_line1,
    customer.address_line2,
    [customer.postal_code, customer.city].filter(Boolean).join(" "),
    customer.state,
    countryName(customer.country, lang),
  ]);

  return {
    customer: {
      name: customer.name,
      contact_person: customer.contact_person,
      email: customer.email,
      address: addr,
      tax_id: customer.tax_id,
    },
    company: {
      name: settings.company_name || "",
      email: settings.company_email || "",
      phone: settings.company_phone || "",
      address: escapeMultiline(companyAddressText(settings, lang)),
      tax_id: settings.company_tax_id || "",
      logo: settings.company_logo || "",
    },
    period: { from: fdate(from), to: fdate(to) },
    statement_date: fdate(todayIso()),
    currency,
    opening_balance: fmt(opening),
    opening_balance_raw: opening,
    closing_balance: fmt(running),
    closing_balance_raw: running,
    lines,
    has_lines: lines.length > 0,
    aging: buckets.map((b) => ({ label: b.label, amount: fmt(b.raw), raw: b.raw })),
    aging_total: fmt(running),
    aging_total_raw: running,
    i18n: labels,
    lang,
  };
}

export function renderStatementHtml(customerId: string, from: string, to: string): string | null {
  const data = buildStatementData(customerId, from, to);
  if (!data) return null;
  return withDocumentCsp(Mustache.render(STATEMENT_TEMPLATE, data));
}
