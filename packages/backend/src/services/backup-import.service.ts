import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { Invoice } from "../types/invoice";
import { currencyDecimals, round2 } from "../utils/currency";
import { todayIso } from "../utils/date";
import { HttpError } from "../utils/http-error";
import { nameKey } from "../utils/search-text";
import type {
  SourceCompany,
  SourceCompanyData,
  SourceCustomer,
  SourceFrequency,
  SourceInfo,
  SourceInvoice,
  SourceLine,
  SourceQuote,
  SourceRecurring,
  SourceTax,
  SourceWarning,
} from "./backup-import/model";
import { BackupError, type OpenedBackup, openBackup } from "./backup-import/source";
import { ZIP_LIMITS, ZipError } from "./backup-import/zip-reader";
import {
  type ForeignValue,
  importField,
  importValues,
  listCustomFields,
} from "./custom-fields.service";
import * as customerService from "./customer.service";
import { freeCredit } from "./customer-account";
import { getBaseCurrency, knownRate } from "./exchange-rate.service";
import * as expenseService from "./expense.service";
import * as invoiceService from "./invoice.service";
import { openAmount } from "./open-amount";
import * as paymentService from "./payment.service";
import * as productService from "./product.service";
import * as quoteService from "./quote.service";
import * as recurringService from "./recurring.service";
import {
  createRecurringExpense,
  listRecurringExpenses,
  type RecurringExpenseData,
} from "./recurring-expense.service";
import * as taxService from "./tax.service";

// Import a backup zip of Crater, InvoiceShelf or Invoice Ninja. The zip is read
// in memory and its SQL dump, or its JSON file, is parsed, never run. The chosen
// company's customers, products, taxes, invoices with payments, estimates,
// recurring invoices and expenses with receipts are written in one database
// transaction, so a failed import leaves nothing behind.
//
// The preview runs the very same import inside a transaction and rolls it
// back, then compares what Inkvoice worked out with what the source stored:
// counts, revenue and open balance per currency, and every document whose
// total or open amount differs. An import with any difference is refused.
//
// Like the CSV import, nothing is emailed, no webhook fires, imported invoices
// keep their numbers and status (one that is past due is overdue from the
// start), and numbers that already exist are skipped, so the same backup can
// be imported twice safely.

/** What a backup may hold. A backup over a limit is refused before anything of it is imported. */
export interface BackupImportLimits {
  /** The zip as it is uploaded. */
  zipBytes: number;
  /** The database in it, unpacked. */
  databaseBytes: number;
  /** The database and the receipts, unpacked. Receipts beyond it are left out. */
  unpackedBytes: number;
  /** The invoices, quotes and schedules of the chosen company. Null for any number. */
  documents: number | null;
  /**
   * All its records: customers, products, invoices, quotes
   * and schedules with their lines, payments and expenses. Null for any number.
   */
  records: number | null;
}

const limits = {
  zipBytes: 100 * 1024 * 1024,
  documents: null as number | null,
  records: null as number | null,
};

/**
 * Extension point: an overlay that runs many workspaces in one process can
 * lower the limits, because an import holds the process and its memory.
 */
export function setBackupImportLimits(changes: Partial<BackupImportLimits>): void {
  const { databaseBytes, unpackedBytes, ...own } = changes;
  Object.assign(limits, own);
  if (databaseBytes !== undefined) ZIP_LIMITS.maxEntryUncompressed = databaseBytes;
  if (unpackedBytes !== undefined) ZIP_LIMITS.maxExtractedTotal = unpackedBytes;
}

export function backupImportLimits(): BackupImportLimits {
  return {
    ...limits,
    databaseBytes: ZIP_LIMITS.maxEntryUncompressed,
    unpackedBytes: ZIP_LIMITS.maxExtractedTotal,
  };
}

/** Why a backup that matches is not imported, as the import answers it and the preview tells it. */
export interface ImportRefusal {
  error: string;
  code: string;
  [detail: string]: unknown;
}

/**
 * Extension point: an overlay with limits of its own on what a workspace holds
 * can refuse an import. It is asked once everything is written and before that
 * is kept, so the database shows it the result; a refusal undoes all of it.
 */
export type BackupImportCheck = (
  created: BackupPreview["will_create"],
) => { status: number; body: ImportRefusal } | null;

let importCheck: BackupImportCheck | null = null;

export function setBackupImportCheck(check: BackupImportCheck | null): void {
  importCheck = check;
}

export interface Counts {
  customers: number;
  products: number;
  invoices: number;
  payments: number;
  quotes: number;
  recurring: number;
  expenses: number;
  recurring_expenses: number;
}

export interface CurrencyTotals {
  currency: string;
  source_revenue: number;
  inkvoice_revenue: number;
  source_open: number;
  inkvoice_open: number;
}

export interface Difference {
  kind: "invoice" | "quote" | "recurring" | "expense" | "recurring_expense";
  number: string;
  currency: string;
  field: "total" | "open" | "amount" | "missing";
  source: number | null;
  inkvoice: number | null;
  /** Why it differs, when the importer knows. */
  reason: DifferenceReason | null;
}

export type DifferenceReason =
  | "compound_tax"
  | "payments_mismatch"
  | "number_taken"
  | "in_trash"
  | "unsupported_frequency"
  | "no_customer";

export interface ImportWarning {
  code:
    | SourceWarning["code"]
    | "base_currency"
    | "merged_customers"
    | "draft_with_payments"
    | "credit_note_payments"
    | "subdaily_frequency"
    | "recurring_count_limit"
    | "receipt_skipped"
    | "fixed_tax_line"
    | "tax_differs"
    | "on_account"
    | "credit_differs"
    | "rate_today"
    | "rate_unknown";
  count: number;
  detail?: string;
}

export interface BackupPreview {
  source: {
    app: SourceInfo["app"];
    version: string | null;
    dialect: SourceInfo["dialect"];
    payment_shape: SourceInfo["paymentShape"];
  };
  companies: SourceCompany[];
  /** The backup has several companies and none was picked. */
  needs_company: boolean;
  company: SourceCompany | null;
  counts: { source: Counts; inkvoice: Counts } | null;
  totals: CurrencyTotals[];
  differences: Difference[];
  /** What the import adds; the rest already exists in Inkvoice. */
  will_create: Counts & { taxes: number; custom_fields: number };
  existing: Pick<Counts, "invoices" | "quotes" | "recurring" | "expenses" | "recurring_expenses">;
  /** Invoices whose total kept the source's rounding (a cent or so). */
  rounding_adjusted: number;
  warnings: ImportWarning[];
  /** Set when a limit stands in the way of the import, whatever else is right. */
  refusal: ImportRefusal | null;
  can_import: boolean;
}

export interface BackupImportResult extends BackupPreview {
  imported: boolean;
  /** The status the import answers a refusal with. */
  refusal_status?: number;
}

const zeroCounts = (): Counts => ({
  customers: 0,
  products: 0,
  invoices: 0,
  payments: 0,
  quotes: 0,
  recurring: 0,
  expenses: 0,
  recurring_expenses: 0,
});

const zeroExisting = (): BackupPreview["existing"] => ({
  invoices: 0,
  quotes: 0,
  recurring: 0,
  expenses: 0,
  recurring_expenses: 0,
});

/** Thrown inside the transaction to roll the preview back. */
class Rollback extends Error {}

// ---- Mapping helpers -----------------------------------------------------------

const PAYMENT_METHODS = ["bank_transfer", "cash", "card", "check", "credit", "other"] as const;

/** A source payment mode name ("Bank Transfer", "Cheque") to Inkvoice's method. */
export function mapPaymentMethod(name: string | null): (typeof PAYMENT_METHODS)[number] {
  const n = (name ?? "").toLowerCase();
  if (!n) return "bank_transfer";
  if (/cash/.test(n)) return "cash";
  if (/che(ck|que)/.test(n)) return "check";
  if (/card|visa|master|amex|stripe/.test(n)) return "card";
  if (/credit/.test(n)) return "credit";
  if (/bank|transfer|wire|sepa|iban|ach/.test(n)) return "bank_transfer";
  return "other";
}

/**
 * A Crater recurring frequency (a cron expression; the app's presets are
 * daily, weekly, every 15 days, monthly, every 6 months and yearly) to
 * Inkvoice's frequency and interval. Schedules that run more than once a day
 * become daily; anything else unreadable is null.
 */
export function mapCronFrequency(expr: string): {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  subdaily: boolean;
} | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dom, month, dow] = parts;
  const single = /^\d+$/;
  const step = /^\*\/(\d+)$/;
  const subdaily = !(single.test(minute) && single.test(hour));

  if (dom === "*" && month === "*" && dow === "*")
    return { frequency: "daily", interval: 1, subdaily };
  if (dom === "*" && month === "*" && dow !== "*") {
    return single.test(dow) ? { frequency: "weekly", interval: 1, subdaily } : null;
  }
  const domStep = step.exec(dom);
  if (domStep && month === "*" && dow === "*") {
    return { frequency: "daily", interval: Math.max(1, +domStep[1]), subdaily };
  }
  if (single.test(dom) && dow === "*") {
    if (month === "*") return { frequency: "monthly", interval: 1, subdaily };
    const monthStep = step.exec(month);
    if (monthStep) {
      const n = Math.max(1, +monthStep[1]);
      return n === 12
        ? { frequency: "yearly", interval: 1, subdaily }
        : { frequency: "monthly", interval: n, subdaily };
    }
    if (single.test(month)) return { frequency: "yearly", interval: 1, subdaily };
  }
  return null;
}

/**
 * The date of the last of `runs` invoices when the first is made on `from`, to
 * stand in for a limit on their number. Null when that is over 1,000 years
 * away, which is no limit at all.
 */
export function lastRunDate(
  from: string,
  { frequency, interval }: SourceFrequency,
  runs: number,
): string | null {
  const perYear = { daily: 365, weekly: 52, monthly: 12, yearly: 1 }[frequency];
  const steps = interval * (runs - 1);
  if (steps > perYear * 1000) return null;
  return recurringService.advanceDate(from, frequency, steps);
}

/**
 * How far rounding alone can take two totals apart: a cent for each line, or
 * half a unit in a currency without decimals.
 */
function mostRounding(currency: string, lineCount: number): number {
  const halfUnit = 0.5 * 10 ** -currencyDecimals(currency);
  return Math.max(0.01 * Math.max(1, lineCount), halfUnit) + 1e-9;
}

/**
 * When a schedule goes on and when it ends. Inkvoice ends one on a date, not
 * after a number of runs, so a number becomes the date of the last run. A
 * schedule with none left is done, as the source app would mark it on its next run.
 */
function scheduleDates(
  s: {
    nextRun: string | null;
    endDate: string | null;
    runsLeft: number | null;
    completed: boolean;
  },
  every: SourceFrequency,
): { endDate: string | null; completed: boolean; nextRun: string } {
  const today = todayIso();
  const from = s.nextRun && s.nextRun > today ? s.nextRun : today;
  const endDate = s.runsLeft ? lastRunDate(from, every, s.runsLeft) : s.endDate;
  const completed = s.completed || s.runsLeft === 0 || (endDate !== null && endDate < from);
  return { endDate, completed, nextRun: s.nextRun && !completed ? s.nextRun : today };
}

function addressLines(a: NonNullable<SourceCustomer["shipping"]>): string[] {
  const cityLine = [a.postalCode, a.city].filter(Boolean).join(" ");
  return [a.name, a.line1, a.line2, cityLine, a.state, a.countryName ?? a.country].filter(
    (v): v is string => !!v,
  );
}

/** Everything about a customer Inkvoice has no field for, kept in its notes. */
export function customerNotes(c: SourceCustomer, fields: string[]): string | null {
  const blocks: string[] = [];
  if (c.companyName && c.companyName !== c.name) blocks.push(`Company: ${c.companyName}`);
  if (c.website) blocks.push(`Website: ${c.website}`);
  if (c.shipping) blocks.push(["Shipping address:", ...addressLines(c.shipping)].join("\n"));
  if (fields.length > 0) blocks.push(fields.join("\n"));
  blocks.push(...(c.notes ?? []));
  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

function withFields(notes: string | null, fields: string[]): string | null {
  const parts = [notes, fields.length > 0 ? fields.join("\n") : null].filter(Boolean);
  return parts.length > 0 ? parts.join("\n\n") : null;
}

function lineDescription(line: SourceLine): string {
  return line.description ? `${line.name}\n${line.description}` : line.name;
}

/** Records Inkvoice has no custom fields for keep theirs in the notes. */
const fieldLines = (fields: ForeignValue[]) => fields.map((f) => `${f.label}: ${f.text}`);

const sameRate = (a: number, b: number) => Math.abs(a - b) < 0.0005;

// ---- The import --------------------------------------------------------------

interface Outcome {
  inkvoice: Counts;
  will_create: BackupPreview["will_create"];
  existing: BackupPreview["existing"];
  totals: Map<string, CurrencyTotals>;
  differences: Difference[];
  warnings: ImportWarning[];
  rounding_adjusted: number;
}

class ImportRun {
  private readonly db = getDb();
  readonly out: Outcome = {
    inkvoice: zeroCounts(),
    will_create: { ...zeroCounts(), taxes: 0, custom_fields: 0 },
    existing: zeroExisting(),
    totals: new Map(),
    differences: [],
    warnings: [],
    rounding_adjusted: 0,
  };
  private readonly customerIds = new Map<string, string>();
  /** Source invoice id to Inkvoice invoice id, so credit notes find their invoice. */
  private readonly invoiceIds = new Map<string, string>();
  /** What the source's credit notes take off each source invoice. */
  private readonly sourceCredited = new Map<string, number>();
  /** Invoice checks wait until the credit notes against them are in. */
  private readonly compareLater: (() => void)[] = [];
  private readonly productIds = new Map<string, string>();
  /** Invoices this run made and took out of draft. */
  private readonly issuedIds: string[] = [];
  private readonly taxIds = new Map<string, string>();
  private readonly units = new Set<string>();
  /** Money on account, by source customer, as "75.00 USD (0006, 2026-10-12)". */
  private readonly onAccount = new Map<string, string[]>();
  private readonly baseCurrency: string;

  constructor(
    private readonly backup: OpenedBackup,
    private readonly data: SourceCompanyData,
  ) {
    this.baseCurrency = getBaseCurrency().toUpperCase();
  }

  /** One warning per code; its detail names the first few rows it is about. */
  private warn(code: ImportWarning["code"], detail?: string, atMost = 5): void {
    let found = this.out.warnings.find((w) => w.code === code);
    if (!found) {
      found = { code, count: 0 };
      this.out.warnings.push(found);
    }
    found.count++;
    if (!detail) return;
    const items = found.detail ? found.detail.split(", ") : [];
    if (items.includes(detail)) return;
    if (items.length < atMost) found.detail = [...items, detail].join(", ");
    else if (!found.detail?.endsWith("…")) found.detail = `${found.detail}, …`;
  }

  private currencyOf(code: string | null): string {
    return (code ?? this.data.company.currency ?? this.baseCurrency).toUpperCase();
  }

  private totalsFor(currency: string): CurrencyTotals {
    let t = this.out.totals.get(currency);
    if (!t) {
      t = { currency, source_revenue: 0, inkvoice_revenue: 0, source_open: 0, inkvoice_open: 0 };
      this.out.totals.set(currency, t);
    }
    return t;
  }

  /** The exchange rate of a document as far as the source is sure of it. */
  private rateOf(doc: SourceInvoice | SourceRecurring): number | undefined {
    if (!doc.rateUnsure) return doc.exchangeRate || undefined;
    const currency = this.currencyOf(doc.currency);
    if (currency === this.baseCurrency) return 1;
    const known = knownRate(currency);
    const given = doc.exchangeRate;
    if (known && given > 0 && given !== 1) {
      const near = [given, 1 / given].find((rate) => Math.abs(rate / known - 1) < 0.3);
      if (near) return near;
    }
    this.warn(known ? "rate_today" : "rate_unknown", currency);
    return known ?? undefined;
  }

  run(): Outcome {
    this.out.warnings.push(...this.data.warnings);
    const sourceCurrency = this.data.company.currency?.toUpperCase();
    if (sourceCurrency && sourceCurrency !== this.baseCurrency) {
      this.warn("base_currency", `${sourceCurrency}>${this.baseCurrency}`);
    }

    const fieldsBefore = listCustomFields().length;
    for (const field of this.data.customFields) importField(field.place, field);
    this.listDeposits();
    this.importCustomers();
    this.importProducts();
    for (const note of this.data.invoices) {
      if (!note.isCreditNote || !note.creditFor || note.status === "void") continue;
      const credited = this.sourceCredited.get(note.creditFor) ?? 0;
      this.sourceCredited.set(note.creditFor, credited + Math.abs(note.total));
    }
    const invoicesFirst = [...this.data.invoices].sort(
      (a, b) => Number(a.isCreditNote) - Number(b.isCreditNote),
    );
    for (const invoice of invoicesFirst) this.importInvoice(invoice);
    // Only now, as a credit note can take all that was open on an invoice.
    for (const id of this.issuedIds) invoiceService.markImportedOverdue(id);
    for (const compare of this.compareLater) compare();
    this.compareCredit();
    for (const quote of this.data.quotes) this.importQuote(quote);
    for (const schedule of this.data.recurring) this.importRecurring(schedule);
    this.importExpenses();
    this.importRecurringExpenses();
    this.out.will_create.custom_fields = listCustomFields().length - fieldsBefore;

    for (const t of this.out.totals.values()) {
      for (const key of [
        "source_revenue",
        "inkvoice_revenue",
        "source_open",
        "inkvoice_open",
      ] as const) {
        t[key] = round2(t[key]);
      }
    }
    return this.out;
  }

  // ---- Taxes

  private findOrCreateTax({ name, percent: rate, category }: SourceTax): string {
    const key = `${name.toLowerCase()}|${rate}`;
    const known = this.taxIds.get(key);
    if (known) return known;
    const rows = this.db
      .query(
        "SELECT id, rate, is_active FROM tax_definitions WHERE lower(name) = lower(?) ORDER BY is_active DESC",
      )
      .all(name) as { id: string; rate: number; is_active: number }[];
    const single = rows.find(
      (r) => sameRate(r.rate, rate) && taxService.getTaxComponents(r.id).length === 0,
    );
    let taxId = single?.id;
    if (!taxId) {
      // A tax of that name with another rate: keep both apart by the rate.
      const label = rows.length > 0 ? `${name} (${rate}%)` : name;
      const again = rows.length > 0 ? this.findExactTax(label, rate) : null;
      taxId =
        again ??
        taxService.createTaxDefinition({
          name: label,
          rate,
          category_code: rate === 0 ? (category ?? "Z") : "S",
        }).id;
      if (!again) this.out.will_create.taxes++;
    }
    this.taxIds.set(key, taxId);
    return taxId;
  }

  private findExactTax(name: string, rate: number): string | null {
    const row = this.db
      .query("SELECT id, rate FROM tax_definitions WHERE lower(name) = lower(?)")
      .all(name) as { id: string; rate: number }[];
    return row.find((r) => sameRate(r.rate, rate))?.id ?? null;
  }

  /** The tax definition for a line's taxes: one tax, or a combined tax of several. */
  private taxFor(taxes: SourceTax[]): { tax_id: string | null; problem: DifferenceReason | null } {
    if (taxes.length === 0) return { tax_id: null, problem: null };
    const problem: DifferenceReason | null =
      taxes.some((t) => t.compound) && taxes.length > 1 ? "compound_tax" : null;
    const ids = taxes.map((t) => this.findOrCreateTax(t));
    if (ids.length === 1) return { tax_id: ids[0], problem };

    const name = taxes.map((t) => t.name).join(" + ");
    const key = `combined|${[...ids].sort().join(",")}`;
    let groupId = this.taxIds.get(key);
    if (!groupId) {
      const candidates = this.db
        .query("SELECT id FROM tax_definitions WHERE lower(name) = lower(?)")
        .all(name) as { id: string }[];
      groupId = candidates.find((c) => {
        const parts = taxService.getTaxComponents(c.id).map((p) => p.id);
        return parts.length === ids.length && parts.every((p) => ids.includes(p));
      })?.id;
      if (!groupId) {
        groupId = taxService.createTaxDefinition({ name, component_ids: ids }).id;
        this.out.will_create.taxes++;
      }
      this.taxIds.set(key, groupId);
    }
    return { tax_id: groupId, problem };
  }

  // ---- Customers and products

  /** What Inkvoice already has, by name. The first of a name counts. */
  private idsByName(table: "customers" | "products"): Map<string, string> {
    const rows = this.db.query(`SELECT id, name FROM ${table} ORDER BY rowid DESC`).all() as {
      id: string;
      name: string;
    }[];
    return new Map(rows.map((r) => [nameKey(r.name), r.id]));
  }

  private importCustomers(): void {
    const existing = this.idsByName("customers");
    const seen = new Map<string, string>();
    for (const c of this.data.customers) {
      const key = nameKey(c.name);
      const already = seen.get(key);
      if (already) {
        // Two source customers with one name become one Inkvoice customer.
        this.customerIds.set(c.id, already);
        this.warn("merged_customers", c.name);
        continue;
      }
      let customerId = existing.get(key);
      if (!customerId) {
        const b = c.billing;
        const { custom_fields, rest } = importValues("customer", c.customFields);
        const deposits = this.onAccount.get(c.id)?.join("; ");
        customerId = customerService.createCustomer({
          name: c.name,
          contact_person: c.contactName,
          email: c.email,
          extra_emails: c.extraEmails?.join(", ") || null,
          phone: c.phone ?? b?.phone ?? null,
          address_line1: b?.line1 ?? null,
          address_line2: b?.line2 ?? null,
          city: b?.city ?? null,
          state: b?.state ?? null,
          postal_code: b?.postalCode ?? null,
          country: b?.country ?? null,
          tax_id: c.taxId,
          currency: c.currency,
          notes: customerNotes(
            deposits ? { ...c, notes: [...(c.notes ?? []), `Paid on account: ${deposits}`] } : c,
            rest,
          ),
          custom_fields,
        }).id;
        this.out.will_create.customers++;
      }
      seen.set(key, customerId);
      this.customerIds.set(c.id, customerId);
    }
    this.out.inkvoice.customers = new Set(this.customerIds.values()).size;
  }

  /**
   * Money that is on no invoice has no place here, so the preview names it, and
   * a new customer has it in their notes.
   */
  private listDeposits(): void {
    const names = new Map(this.data.customers.map((c) => [c.id, c.name]));
    for (const { customerId, amount, currency, payment } of this.data.onAccount ?? []) {
      const money = `${amount.toFixed(2)} ${this.currencyOf(currency)}`;
      const list = this.onAccount.get(customerId) ?? [];
      this.onAccount.set(customerId, [...list, `${money} (${payment})`]);
      this.warn("on_account", `${names.get(customerId) ?? customerId} ${money}`, 100);
    }
  }

  private ensureUnit(unit: string | null): string | undefined {
    if (!unit) return undefined;
    const name = unit.trim();
    if (!name) return undefined;
    if (this.units.has(name.toLowerCase())) return name;
    const row = this.db
      .query("SELECT name FROM product_units WHERE lower(name) = lower(?)")
      .get(name) as { name: string } | null;
    if (!row) {
      this.db.run(
        "INSERT INTO product_units (id, name, symbol, is_builtin) VALUES (?, ?, NULL, 0)",
        [crypto.randomBytes(16).toString("hex"), name],
      );
    }
    this.units.add(name.toLowerCase());
    return row?.name ?? name;
  }

  private importProducts(): void {
    const byName = this.idsByName("products");
    for (const p of this.data.products) {
      let productId = byName.get(nameKey(p.name));
      if (!productId) {
        productId = productService.createProduct({
          name: p.name,
          description: p.description,
          unit_price: p.price,
          unit: this.ensureUnit(p.unit) ?? "piece",
          tax_id: this.taxFor(p.taxes.filter((t) => t.fixedAmount === null)).tax_id,
          is_active: p.archived ? 0 : 1,
        }).id;
        byName.set(nameKey(p.name), productId);
        this.out.will_create.products++;
      }
      this.productIds.set(p.id, productId);
    }
    this.out.inkvoice.products = new Set(this.productIds.values()).size;
  }

  // ---- Documents

  /** What createInvoice and createQuote take: the lines, the discount, the notes and the fields. */
  private documentInput(doc: SourceInvoice | SourceQuote | SourceRecurring) {
    let problem: DifferenceReason | null = null;
    // Inkvoice has no fixed amount taxes (an InvoiceShelf "Eco fee"): each one
    // becomes an untaxed line of the amount the source charged.
    const isFixed = (t: SourceTax) => t.fixedAmount !== null;
    const fixedCharges = new Map<string, number>();
    const addFixed = (taxes: SourceTax[]) => {
      for (const t of taxes.filter(isFixed)) {
        fixedCharges.set(t.name, (fixedCharges.get(t.name) ?? 0) + t.amount);
      }
    };
    if (!doc.taxPerItem) addFixed(doc.taxes);
    const items = doc.lines.map((line, n) => {
      addFixed(line.taxes);
      const all = line.taxes.length > 0 ? line.taxes : doc.taxPerItem ? [] : doc.taxes;
      const taxes = all.filter((t) => !isFixed(t));
      const tax = this.taxFor(taxes);
      problem ??= tax.problem;
      // Inkvoice lines carry no discount: a line discount lowers the unit price.
      const unitPrice =
        line.discount !== 0 && line.quantity !== 0
          ? (line.quantity * line.unitPrice - line.discount) / line.quantity
          : line.unitPrice;
      const { custom_fields, rest } = importValues("line_item", line.customFields);
      return {
        ...(line.textOnly && { kind: "text" as const }),
        ...(line.optional && { is_optional: true }),
        product_id: line.productId ? (this.productIds.get(line.productId) ?? null) : null,
        description: [lineDescription(line), ...rest].join("\n"),
        custom_fields,
        quantity: line.quantity,
        unit_price: unitPrice,
        unit: this.ensureUnit(line.unit),
        tax_id: tax.tax_id,
        sort_order: n,
      };
    });

    let discount_type: string | null = null;
    let discount_value = 0;
    if (doc.discount) {
      const taxedLines = items.some((i) => i.tax_id);
      if (doc.taxPerItem && taxedLines && !doc.discountBeforeTax) {
        // With taxes per item the source takes the document discount off
        // after tax, so it lowers no tax. An untaxed discount line does the same.
        items.push({
          product_id: null,
          description: "Discount",
          quantity: 1,
          unit_price: -doc.discount.amount,
          unit: undefined,
          tax_id: null,
          custom_fields: {},
          sort_order: items.length,
        });
      } else {
        discount_type = doc.discount.type;
        discount_value = doc.discount.value;
      }
    }
    for (const [name, amount] of fixedCharges) {
      if (round2(amount) === 0) continue;
      items.push({
        product_id: null,
        description: name,
        quantity: 1,
        unit_price: round2(amount),
        unit: undefined,
        tax_id: null,
        custom_fields: {},
        sort_order: items.length,
      });
      this.warn("fixed_tax_line", name);
    }
    // Always given, so that no document takes over what its customer has.
    const { custom_fields, rest } = importValues("document", doc.customFields);
    const notes = withFields(doc.notes, rest);
    // An item is what makes it a document, also when all it has is a text.
    if (items.every((item) => item.kind === "text")) for (const item of items) delete item.kind;
    return { items, discount_type, discount_value, custom_fields, notes, problem };
  }

  /**
   * Keep the source's total when Inkvoice's differs only by rounding, such as
   * tax the source worked out for the whole document at a time. More than that
   * is a real difference and is left for the preview to show.
   */
  private keepSourceRounding(
    table: "invoices" | "quotes",
    { id, total, currency }: { id: string; total: number; currency: string },
    sourceTotal: number,
    lineCount: number,
  ): number {
    // Some apps keep the thousandths of a dinar. Here an amount has two decimals.
    const source = round2(sourceTotal);
    const diff = round2(source - total);
    if (diff === 0 || Math.abs(diff) > mostRounding(currency, lineCount)) return total;
    this.db.run(
      `UPDATE ${table} SET tax_total = round(tax_total + ?, 2), total = ?, updated_at = datetime('now') WHERE id = ?`,
      [diff, source, id],
    );
    this.out.rounding_adjusted++;
    return source;
  }

  private difference(d: Difference): void {
    this.out.differences.push(d);
  }

  private compareInvoice(inv: SourceInvoice, id: string, problem: DifferenceReason | null): void {
    const row = this.db
      .query(
        `SELECT id, total, tax_total, amount_paid, cash_discount_applied, write_off_kind, written_off_amount,
                status, currency, deleted_at
         FROM invoices WHERE id = ?`,
      )
      .get(id) as Pick<
      Invoice,
      | "id"
      | "total"
      | "tax_total"
      | "amount_paid"
      | "cash_discount_applied"
      | "write_off_kind"
      | "written_off_amount"
      | "status"
      | "currency"
      | "deleted_at"
    >;
    const total = round2(row.total);
    const open = openAmount(row);
    const paid = round2(inv.payments.reduce((s, p) => s + p.amount, 0));
    const credited = this.sourceCredited.get(inv.id) ?? 0;
    const reason =
      problem ??
      (row.deleted_at ? "in_trash" : null) ??
      (!inv.isCreditNote && round2(inv.total - paid - credited) !== round2(inv.dueAmount)
        ? "payments_mismatch"
        : null);

    if (total !== round2(inv.total)) {
      this.difference({
        kind: "invoice",
        currency: this.currencyOf(inv.currency),
        number: inv.number,
        field: "total",
        source: inv.total,
        inkvoice: total,
        reason,
      });
    }
    if (inv.status !== "draft" && open !== round2(inv.dueAmount)) {
      this.difference({
        kind: "invoice",
        currency: this.currencyOf(inv.currency),
        number: inv.number,
        field: "open",
        source: inv.dueAmount,
        inkvoice: open,
        reason,
      });
    }
    if (
      this.backup.info.app === "invoiceninja" &&
      total === round2(inv.total) &&
      Math.abs(row.tax_total - inv.tax) > mostRounding(row.currency, inv.lines.length)
    ) {
      this.warn("tax_differs", inv.number);
    }
    if (inv.status === "draft") return;
    const t = this.totalsFor(this.currencyOf(inv.currency));
    if (inv.status !== "void") {
      t.source_revenue += inv.total;
      t.source_open += inv.dueAmount;
    }
    if (row.status !== "draft" && row.status !== "voided") {
      t.inkvoice_revenue += row.total;
      t.inkvoice_open += open;
    }
  }

  /** What each customer can still use of their credit notes, there and here. */
  private compareCredit(): void {
    const left = new Map<string, { name: string; amount: number; notes: number }>();
    for (const note of this.data.invoices) {
      const customerId = note.customerId && this.customerIds.get(note.customerId);
      const id = this.invoiceIds.get(note.id);
      if (note.creditLeft === undefined || !customerId || !id) continue;
      const { exchange_rate: rate } = this.db
        .query("SELECT exchange_rate FROM invoices WHERE id = ?")
        .get(id) as { exchange_rate: number | null };
      const name = this.data.customers.find((c) => c.id === note.customerId)!.name;
      const entry = left.get(customerId) ?? { name, amount: 0, notes: 0 };
      entry.amount += note.creditLeft * (rate ?? 1);
      entry.notes++;
      left.set(customerId, entry);
    }
    for (const [customerId, { name, amount, notes }] of left) {
      const here = freeCredit(customerId, "9999-12-31");
      if (Math.abs(here - amount) > 0.01 * notes + 1e-9) this.warn("credit_differs", name);
    }
  }

  private importInvoice(inv: SourceInvoice): void {
    const existing = this.db
      .query("SELECT id, customer_id FROM invoices WHERE invoice_number = ?")
      .get(inv.number) as { id: string; customer_id: string } | null;
    const customerId = inv.customerId ? this.customerIds.get(inv.customerId) : undefined;

    if (existing) {
      this.out.existing.invoices++;
      this.out.inkvoice.invoices++;
      this.out.inkvoice.payments += this.paymentCount(existing.id);
      this.invoiceIds.set(inv.id, existing.id);
      const sameCustomer = !customerId || existing.customer_id === customerId;
      this.compareLater.push(() => this.compareExisting(inv, existing.id, sameCustomer));
      return;
    }
    if (!customerId) {
      this.difference({
        kind: "invoice",
        currency: this.currencyOf(inv.currency),
        number: inv.number,
        field: "missing",
        source: inv.total,
        inkvoice: null,
        reason: "no_customer",
      });
      return;
    }

    const { items, discount_type, discount_value, custom_fields, notes, problem } =
      this.documentInput(inv);
    const currency = this.currencyOf(inv.currency);
    const created = invoiceService.createInvoice({
      customer_id: customerId,
      invoice_number: inv.number,
      type: inv.isCreditNote ? "credit_note" : "invoice",
      reference_invoice_id: inv.creditFor ? (this.invoiceIds.get(inv.creditFor) ?? null) : null,
      issue_date: inv.date,
      due_date: inv.dueDate,
      currency,
      exchange_rate: this.rateOf(inv),
      notes,
      payment_terms: inv.paymentTerms,
      custom_fields,
      discount_type,
      discount_value,
      prices_include_tax: inv.taxIncluded,
      tax_rounding: inv.taxPerItem ? "line" : "rate",
      items,
    });
    this.invoiceIds.set(inv.id, created.id);
    this.keepSourceRounding("invoices", created, inv.total, items.length);
    // A fee for lateness in the other app is not ours to add.
    this.db.run("UPDATE invoices SET late_fee_blocked = 1 WHERE id = ?", [created.id]);
    this.markIssued(inv, created.id);
    this.out.will_create.invoices++;
    this.out.inkvoice.invoices++;
    this.out.inkvoice.payments += this.paymentCount(created.id);
    this.compareLater.push(() => this.compareInvoice(inv, created.id, problem));
  }

  /** An invoice whose number is already in Inkvoice: compare, never overwrite. */
  private compareExisting(inv: SourceInvoice, id: string, sameCustomer: boolean): void {
    this.compareInvoice(inv, id, sameCustomer ? null : "number_taken");
    if (!sameCustomer && !this.out.differences.some((d) => d.number === inv.number)) {
      this.difference({
        kind: "invoice",
        currency: this.currencyOf(inv.currency),
        number: inv.number,
        field: "missing",
        source: inv.total,
        inkvoice: null,
        reason: "number_taken",
      });
    }
  }

  /**
   * Takes a new invoice out of draft by hand rather than markSent, which would
   * also start a PEPPOL transmission, and records its payments. A credit note
   * can settle its invoice. Nothing is emailed or announced.
   */
  private markIssued(inv: SourceInvoice, id: string): void {
    let status = inv.status;
    if (status === "draft" && inv.payments.length > 0) {
      status = "sent";
      this.warn("draft_with_payments", inv.number);
    }
    if (status === "draft") return;
    this.db.run("UPDATE invoices SET status = 'sent', updated_at = datetime('now') WHERE id = ?", [
      id,
    ]);
    // A credit note takes no payment here. Marking it as paid says what went back.
    if (inv.isCreditNote && inv.payments.length > 0) this.warn("credit_note_payments", inv.number);
    for (const p of inv.isCreditNote ? [] : inv.payments) {
      if (p.amount <= 0) continue;
      const paid = paymentService.recordPayment(id, {
        amount: p.amount,
        payment_date: p.date,
        method: mapPaymentMethod(p.method),
        reference: p.number ?? undefined,
        notes: withFields(p.notes, fieldLines(p.customFields)) ?? "Imported",
        imported: true,
      });
      if (!paid.success) {
        // The message is logged, the invoice's number only answered.
        throw new HttpError(400, "A payment could not be imported", {
          payments: [`${inv.number}: ${paid.error}`],
        });
      }
      this.out.will_create.payments++;
    }
    if (status === "void") {
      this.db.run(
        "UPDATE invoices SET status = 'voided', updated_at = datetime('now') WHERE id = ?",
        [id],
      );
    }
    this.issuedIds.push(id);
    const credited = inv.creditFor && this.invoiceIds.get(inv.creditFor);
    if (credited) paymentService.recalculateInvoicePayments(credited);
  }

  private paymentCount(invoiceId: string): number {
    const row = this.db
      .query("SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?")
      .get(invoiceId) as { n: number };
    return row.n;
  }

  private importQuote(q: SourceQuote): void {
    const existing = this.db
      .query("SELECT id, total FROM quotes WHERE quote_number = ?")
      .get(q.number) as { id: string; total: number } | null;
    if (existing) {
      this.out.existing.quotes++;
      this.out.inkvoice.quotes++;
      if (round2(existing.total) !== round2(q.total)) {
        this.difference({
          kind: "quote",
          currency: this.currencyOf(q.currency),
          number: q.number,
          field: "total",
          source: q.total,
          inkvoice: round2(existing.total),
          reason: "number_taken",
        });
      }
      return;
    }
    const customerId = q.customerId ? this.customerIds.get(q.customerId) : undefined;
    if (!customerId) {
      this.difference({
        kind: "quote",
        currency: this.currencyOf(q.currency),
        number: q.number,
        field: "missing",
        source: q.total,
        inkvoice: null,
        reason: "no_customer",
      });
      return;
    }
    const { items, discount_type, discount_value, custom_fields, notes, problem } =
      this.documentInput(q);
    const created = quoteService.createQuote({
      customer_id: customerId,
      quote_number: q.number,
      issue_date: q.date,
      valid_until: q.validUntil,
      currency: this.currencyOf(q.currency),
      notes,
      custom_fields,
      discount_type,
      discount_value,
      prices_include_tax: q.taxIncluded,
      items,
    });
    const total = this.keepSourceRounding("quotes", created, q.total, items.length);
    if (q.status !== "draft") {
      const invoiceId = q.status === "converted" ? this.invoiceIds.get(q.invoiceId ?? "") : null;
      this.db.run(
        `UPDATE quotes SET status = ?, converted_invoice_id = ?, updated_at = datetime('now')
         WHERE id = ?`,
        // The invoice can be one that was left out.
        [
          q.status === "converted" && !invoiceId ? "accepted" : q.status,
          invoiceId ?? null,
          created.id,
        ],
      );
    }
    this.out.will_create.quotes++;
    this.out.inkvoice.quotes++;
    if (round2(total) !== round2(q.total)) {
      this.difference({
        kind: "quote",
        currency: this.currencyOf(q.currency),
        number: q.number,
        field: "total",
        source: q.total,
        inkvoice: round2(total),
        reason: problem,
      });
    }
  }

  /** The draft number that marks a schedule's template, so a re-import finds it. */
  private scheduleMarker(s: SourceRecurring): string {
    return `DRAFT-REC-${this.data.company.key}-${s.id}`;
  }

  private importRecurring(s: SourceRecurring): void {
    const marker = this.scheduleMarker(s);
    const label = typeof s.frequency === "string" ? `#${s.id}` : `#${s.number}`;
    const existing = this.db
      .query("SELECT id FROM invoices WHERE invoice_number = ?")
      .get(marker) as { id: string } | null;
    if (existing) {
      this.out.existing.recurring++;
      this.out.inkvoice.recurring++;
      return;
    }
    const customerId = s.customerId ? this.customerIds.get(s.customerId) : undefined;
    const freq =
      typeof s.frequency === "string"
        ? mapCronFrequency(s.frequency)
        : s.frequency && { ...s.frequency, subdaily: false };
    if (!customerId || !freq) {
      this.difference({
        kind: "recurring",
        currency: this.currencyOf(s.currency),
        number: label,
        field: "missing",
        source: s.total,
        inkvoice: null,
        reason: customerId ? "unsupported_frequency" : "no_customer",
      });
      return;
    }
    if (freq.subdaily) this.warn("subdaily_frequency", label);

    const { items, discount_type, discount_value, custom_fields, notes, problem } =
      this.documentInput(s);
    const template = invoiceService.createInvoice({
      customer_id: customerId,
      invoice_number: marker,
      issue_date: s.date,
      currency: this.currencyOf(s.currency),
      exchange_rate: this.rateOf(s),
      notes,
      payment_terms: s.paymentTerms,
      custom_fields,
      discount_type,
      discount_value,
      prices_include_tax: s.taxIncluded,
      items,
    });
    const total = this.keepSourceRounding("invoices", template, s.total, items.length);
    const { endDate, completed, nextRun } = scheduleDates(
      { ...s, completed: s.status === "completed" },
      freq,
    );
    if (s.runsLeft && endDate && !completed)
      this.warn("recurring_count_limit", `${label} (${endDate})`);
    const schedule = recurringService.createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: freq.frequency,
      interval_value: freq.interval,
      next_run_date: nextRun,
      end_date: endDate && endDate >= nextRun ? endDate : null,
      // Never send on its own after a move: the merchant turns it back on.
      auto_send: false,
      auto_bill: false,
    });
    // Active schedules start paused, so nothing is invoiced twice while the
    // source app still runs; the merchant resumes them.
    const status = completed ? "completed" : "paused";
    this.db.run("UPDATE recurring_invoices SET status = ? WHERE id = ?", [status, schedule.id]);
    this.out.will_create.recurring++;
    this.out.inkvoice.recurring++;
    if (round2(total) !== round2(s.total)) {
      this.difference({
        kind: "recurring",
        currency: this.currencyOf(s.currency),
        number: label,
        field: "total",
        source: s.total,
        inkvoice: round2(total),
        reason: problem,
      });
    }
  }

  // ---- Expenses

  private importExpenses(): void {
    // Expenses have no number to recognise them by on a second import, so
    // each one is matched by its date, amount, currency, category, customer and
    // description, as many times as such an expense already exists.
    const signature = (e: {
      date: string;
      amount: number;
      currency: string;
      category: string | null;
      customer: string | null;
      description: string | null;
    }) =>
      [
        e.date,
        round2(e.amount),
        e.currency,
        e.category ?? "",
        e.customer ?? "",
        e.description ?? "",
      ].join("|");
    const existing = new Map<string, number>();
    const rows = this.db
      .query(
        "SELECT expense_date, amount, currency, category, customer_id, description FROM expenses",
      )
      .all() as {
      expense_date: string;
      amount: number;
      currency: string;
      category: string | null;
      customer_id: string | null;
      description: string | null;
    }[];
    for (const r of rows) {
      const key = signature({
        date: r.expense_date,
        amount: r.amount,
        currency: r.currency.toUpperCase(),
        category: r.category,
        customer: r.customer_id,
        description: r.description,
      });
      existing.set(key, (existing.get(key) ?? 0) + 1);
    }

    for (const e of this.data.expenses) {
      const customerId = e.customerId ? (this.customerIds.get(e.customerId) ?? null) : null;
      const currency = this.currencyOf(e.currency);
      const key = signature({
        date: e.date,
        amount: e.amount,
        currency,
        category: e.category,
        customer: customerId,
        description: e.notes,
      });
      const left = existing.get(key) ?? 0;
      if (left > 0) {
        existing.set(key, left - 1);
        this.out.existing.expenses++;
        this.out.inkvoice.expenses++;
        continue;
      }
      const { tax_id } = this.taxFor(e.taxes ?? []);
      const extra = [
        ...(e.details ?? []),
        e.number ? `Expense number: ${e.number}` : null,
        ...fieldLines(e.customFields),
      ].filter((v): v is string => !!v);
      const created = expenseService.createExpense({
        vendor: e.vendor,
        category: e.category,
        description: e.notes,
        expense_date: e.date,
        amount: e.amount,
        tax_id,
        total: e.total,
        currency,
        exchange_rate: e.exchangeRate || undefined,
        customer_id: customerId,
        is_billable: e.billable && customerId ? 1 : 0,
        notes: extra.length > 0 ? extra.join("\n") : null,
      });
      const billedOn = e.invoiceId && this.invoiceIds.get(e.invoiceId);
      if (billedOn) {
        this.db.run("UPDATE expenses SET billed_invoice_id = ? WHERE id = ?", [
          billedOn,
          created.id,
        ]);
      }
      if (e.receiptPath) {
        const entry = this.backup.zip.file(e.receiptPath);
        let saved = false;
        if (entry && entry.uncompressedSize <= 10 * 1024 * 1024) {
          try {
            const bytes = this.backup.zip.read(entry, 10 * 1024 * 1024);
            saved = expenseService.saveExpenseReceipt(created.id, {
              name: e.receiptName ?? undefined,
              bytes,
            }).success;
          } catch (err) {
            if (!(err instanceof ZipError)) throw err;
          }
        }
        if (!saved) this.warn("receipt_skipped", e.receiptName ?? e.receiptPath);
      }
      this.out.will_create.expenses++;
      this.out.inkvoice.expenses++;
      const total = e.total ?? e.amount;
      if (round2(created.total) !== round2(total)) {
        this.difference({
          kind: "expense",
          currency: this.currencyOf(e.currency),
          number: e.number ?? `#${e.id}`,
          field: "amount",
          source: total,
          inkvoice: round2(created.total),
          reason: null,
        });
      }
    }
  }

  private importRecurringExpenses(): void {
    // They have no number either, and what a schedule says of itself may have
    // changed here since. So one that costs the same for the same is the same.
    const signature = (e: Partial<RecurringExpenseData>) =>
      JSON.stringify([
        e.vendor || null,
        e.category || null,
        e.description || null,
        e.currency,
        round2(e.amount ?? 0),
      ]);
    const existing = listRecurringExpenses().map(signature);
    for (const e of this.data.recurringExpenses ?? []) {
      const currency = this.currencyOf(e.currency);
      const customerId = e.customerId ? (this.customerIds.get(e.customerId) ?? null) : null;
      const data = {
        vendor: e.vendor,
        category: e.category,
        description: e.notes,
        amount: e.amount,
        currency,
      };
      const at = existing.indexOf(signature(data));
      if (at >= 0) {
        existing.splice(at, 1);
        this.out.existing.recurring_expenses++;
        this.out.inkvoice.recurring_expenses++;
        continue;
      }
      const label = e.vendor ?? e.category ?? e.notes ?? `#${e.id}`;
      if (!e.frequency) {
        this.difference({
          kind: "recurring_expense",
          currency,
          number: label,
          field: "missing",
          source: e.amount,
          inkvoice: null,
          reason: "unsupported_frequency",
        });
        continue;
      }
      const { endDate, completed, nextRun } = scheduleDates({ ...e, endDate: null }, e.frequency);
      const schedule = createRecurringExpense({
        ...data,
        tax_id: this.taxFor(e.taxes).tax_id,
        customer_id: customerId,
        is_billable: e.billable && customerId ? 1 : 0,
        notes: e.details.join("\n") || null,
        frequency: e.frequency.frequency,
        interval_value: e.frequency.interval,
        next_run_date: nextRun,
        end_date: endDate && endDate >= nextRun ? endDate : null,
      });
      this.db.run("UPDATE recurring_expenses SET status = ? WHERE id = ?", [
        completed ? "completed" : "paused",
        schedule.id,
      ]);
      this.out.will_create.recurring_expenses++;
      this.out.inkvoice.recurring_expenses++;
    }
  }
}

function sourceCounts(data: SourceCompanyData): Counts {
  return {
    customers: data.customers.length,
    products: data.products.length,
    invoices: data.invoices.length,
    payments: data.invoices.reduce((n, i) => n + i.payments.length, 0),
    quotes: data.quotes.length,
    recurring: data.recurring.length,
    expenses: data.expenses.length,
    recurring_expenses: data.recurringExpenses?.length ?? 0,
  };
}

/**
 * Why a company is too large to import, from what the import would write. A
 * document takes several times as long as a line, so each has a limit.
 */
function tooMany(data: SourceCompanyData): ImportRefusal | null {
  const documents = [...data.invoices, ...data.quotes, ...data.recurring];
  if (limits.documents !== null && documents.length > limits.documents) {
    return {
      error: `The backup holds ${documents.length} invoices, quotes and schedules, up to ${limits.documents} can be imported here`,
      code: "BACKUP_TOO_MANY_DOCUMENTS",
      documents: documents.length,
      limit: limits.documents,
    };
  }
  const records =
    data.customers.length +
    data.products.length +
    data.expenses.length +
    (data.recurringExpenses?.length ?? 0) +
    documents.reduce((n, d) => n + 1 + d.lines.length, 0) +
    data.invoices.reduce((n, i) => n + i.payments.length, 0);
  if (limits.records !== null && records > limits.records) {
    return {
      error: `The backup holds ${records} records, up to ${limits.records} can be imported here`,
      code: "BACKUP_TOO_MANY_RECORDS",
      records,
      limit: limits.records,
    };
  }
  return null;
}

function open(bytes: Uint8Array): OpenedBackup {
  try {
    return openBackup(bytes);
  } catch (err) {
    if (err instanceof BackupError && err.code === "TOO_LARGE")
      throw new HttpError(413, err.message, undefined, "BACKUP_DATABASE_TOO_LARGE");
    if (err instanceof BackupError)
      throw new HttpError(400, err.message, undefined, "BACKUP_UNREADABLE");
    throw err;
  }
}

function emptyPreview(backup: OpenedBackup): BackupPreview {
  return {
    source: {
      app: backup.info.app,
      version: backup.info.version,
      dialect: backup.info.dialect,
      payment_shape: backup.info.paymentShape,
    },
    companies: backup.companies,
    needs_company: true,
    company: null,
    counts: null,
    totals: [],
    differences: [],
    will_create: { ...zeroCounts(), taxes: 0, custom_fields: 0 },
    existing: zeroExisting(),
    rounding_adjusted: 0,
    warnings: [],
    refusal: null,
    can_import: false,
  };
}

/**
 * Run the import inside one transaction. With `commit` false (the preview),
 * or when anything differs from the source or a limit refuses it, it is rolled
 * back.
 */
function runImport(
  bytes: Uint8Array,
  companyId: string | undefined,
  commit: boolean,
): BackupImportResult {
  const backup = open(bytes);
  if (!companyId && backup.companies.length > 1) {
    return { ...emptyPreview(backup), imported: false };
  }
  const company = companyId
    ? backup.companies.find((c) => c.id === companyId)
    : backup.companies[0];
  if (!company)
    throw new HttpError(400, "That company is not in the backup", undefined, "VALIDATION_FAILED");

  let data: SourceCompanyData;
  try {
    data = backup.readCompany(company.id);
  } catch (err) {
    if (err instanceof BackupError)
      throw new HttpError(400, err.message, undefined, "BACKUP_UNREADABLE");
    throw err;
  }

  const tooLarge = tooMany(data);
  if (tooLarge) {
    return {
      ...emptyPreview(backup),
      needs_company: false,
      company,
      refusal: tooLarge,
      refusal_status: 413,
      imported: false,
    };
  }

  let outcome: Outcome | null = null;
  let refused: ReturnType<BackupImportCheck> = null;
  let imported = false;
  try {
    getDb().transaction(() => {
      outcome = new ImportRun(backup, data).run();
      refused = importCheck?.(outcome.will_create) ?? null;
      if (!commit || refused || outcome.differences.length > 0) throw new Rollback();
    })();
    imported = true;
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  const o = outcome as unknown as Outcome;
  const refusal = refused as ReturnType<BackupImportCheck>;
  return {
    ...emptyPreview(backup),
    needs_company: false,
    company,
    counts: { source: sourceCounts(data), inkvoice: o.inkvoice },
    totals: [...o.totals.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
    differences: o.differences,
    will_create: o.will_create,
    existing: o.existing,
    rounding_adjusted: o.rounding_adjusted,
    warnings: o.warnings,
    refusal: refusal?.body ?? null,
    refusal_status: refusal?.status,
    can_import: o.differences.length === 0 && !refusal,
    imported,
  };
}

export function previewBackupImport(bytes: Uint8Array, companyId?: string): BackupPreview {
  const {
    imported: _imported,
    refusal_status: _status,
    ...preview
  } = runImport(bytes, companyId, false);
  return preview;
}

export function runBackupImport(bytes: Uint8Array, companyId?: string): BackupImportResult {
  return runImport(bytes, companyId, true);
}
