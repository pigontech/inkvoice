import { getDb } from "../database/connection";
import { round2 } from "../utils/currency";
import { HttpError } from "../utils/http-error";
import { allocateProportionally } from "../utils/tax-calculator";
import { MONEY_MOVED } from "./accounting-export.service";
import { DATEV_BUCHUNGSSTAPEL_COLUMNS } from "./datev-columns";
import { discountsTaken } from "./discount-taken";
import { getBaseCurrency } from "./exchange-rate.service";
import { getAllSettings } from "./settings.service";

// DATEV Buchungsstapel export (DATEV-Format, EXTF 700, format version 13),
// the file a German Steuerberater imports into DATEV Rechnungswesen.
//
// Format, from DATEV's developer portal (developer.datev.de, DATEV-Format):
// a header line of 31 fields, a line of column names, then one line per
// booking; ";" between fields, text in quotes, decimal comma, CRLF, Windows
// code page 1252. Belegdatum is DDMM, its year comes from the header, so a
// file covers one fiscal year at most.
//
// Bookings follow the usual DATEV practice for an invoicing tool: an invoice
// is booked gross from the debtor account (Soll) against an automatic revenue
// account, which splits off the VAT itself, so no BU-Schlüssel is set. A
// credit note is the same booking on the Haben side. A payment is booked from
// the bank account against the debtor; one by credit is not, since it moves no
// money. Belegfeld 1 carries the invoice number on both, so DATEV can clear the
// open item. The early-payment discount that a payment took is booked next to it
// from an automatic Skonto account, which takes the VAT in it back itself.

export type DatevChart = "03" | "04";
export type DatevDataset = "invoices" | "payments";

export interface DatevOptions {
  consultantNumber: number;
  clientNumber: number;
  chart: DatevChart;
  accountLength: number;
  debtorAccount: number;
  bankAccount: number;
  from: string;
  to: string;
}

const EU = new Set([
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "GR",
  "EL",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
]);

// Revenue accounts, checked against the SKR03 and SKR04 charts in Odoo's
// German localisation (l10n_de).
const ACCOUNTS: Record<DatevChart, Record<string, number>> = {
  "03": {
    r19: 8400,
    r7: 8300,
    small: 8195,
    euReverse: 8336,
    thirdCountry: 8338,
    other: 8200,
    bank: 1200,
  },
  "04": {
    r19: 4400,
    r7: 4300,
    small: 4185,
    euReverse: 4336,
    thirdCountry: 4338,
    other: 4200,
    bank: 1800,
  },
};

// Early-payment discounts (gewährte Skonti), the accounts next to those above
// and from the same charts.
const DISCOUNT_ACCOUNTS: Record<DatevChart, Record<string, number>> = {
  "03": { r19: 8736, r7: 8731, euReverse: 8742, other: 8730 },
  "04": { r19: 4736, r7: 4731, euReverse: 4742, other: 4730 },
};

export function defaultBankAccount(chart: DatevChart): number {
  return ACCOUNTS[chart].bank;
}

/** The name, in ACCOUNTS, of the revenue account a group of lines at one tax rate is booked to. */
function accountKey(
  rate: number,
  customerCountry: string | null,
  kleinunternehmer: boolean,
): string {
  if (Math.abs(rate - 19) < 0.001) return "r19";
  if (Math.abs(rate - 7) < 0.001) return "r7";
  if (rate === 0) {
    const country = (customerCountry ?? "").trim().toUpperCase();
    if (kleinunternehmer) return "small";
    if (country && country !== "DE") return EU.has(country) ? "euReverse" : "thirdCountry";
  }
  // Another rate, or 0 % at home without the small-business flag: a plain
  // revenue account the accountant reassigns.
  return "other";
}

/** The revenue account a group of lines at one tax rate is booked to. */
export function revenueAccount(
  chart: DatevChart,
  rate: number,
  customerCountry: string | null,
  kleinunternehmer: boolean,
): number {
  return ACCOUNTS[chart][accountKey(rate, customerCountry, kleinunternehmer)];
}

/** The account for an early-payment discount on lines that went to `revenueAccount`. */
export function discountAccount(
  chart: DatevChart,
  rate: number,
  customerCountry: string | null,
  kleinunternehmer: boolean,
): number {
  const accounts = DISCOUNT_ACCOUNTS[chart];
  return accounts[accountKey(rate, customerCountry, kleinunternehmer)] ?? accounts.other;
}

// ---- Field formatting ----------------------------------------------------

const amount = (n: number) => n.toFixed(2).replace(".", ",");

function text(value: string | null | undefined, max: number): string {
  // Control characters (line breaks included) would break the record.
  const clean = Array.from(value ?? "", (ch) => (ch.charCodeAt(0) < 0x20 ? " " : ch))
    .join("")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, max);
  return `"${clean.replace(/"/g, '""')}"`;
}

/** Belegfeld 1: up to 36 of A-Z, a-z, 0-9 and $ & % * + - / _ . */
export function belegfeld(invoiceNumber: string): string {
  return `"${invoiceNumber.replace(/[^A-Za-z0-9$&%*+\-/_]/g, "-").slice(0, 36)}"`;
}

const ddmm = (iso: string) => `${iso.slice(8, 10)}${iso.slice(5, 7)}`;
const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;
const yyyymmdd = (iso: string) => iso.replace(/-/g, "");

function timestamp(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`;
}

// Windows-1252: Latin-1 plus these in 0x80-0x9F. Anything else becomes "?".
const CP1252_EXTRA: Record<string, number> = {
  "€": 0x80,
  "‚": 0x82,
  ƒ: 0x83,
  "„": 0x84,
  "…": 0x85,
  "†": 0x86,
  "‡": 0x87,
  ˆ: 0x88,
  "‰": 0x89,
  Š: 0x8a,
  "‹": 0x8b,
  Œ: 0x8c,
  Ž: 0x8e,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "•": 0x95,
  "–": 0x96,
  "—": 0x97,
  "˜": 0x98,
  "™": 0x99,
  š: 0x9a,
  "›": 0x9b,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
};

export function encodeCp1252(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  let n = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0) as number;
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) out[n++] = code;
    else out[n++] = CP1252_EXTRA[ch] ?? 0x3f;
  }
  return out.slice(0, n);
}

// ---- Periods -------------------------------------------------------------

/** Start of the fiscal year that contains `iso`, for a start month 1-12. */
export function fiscalYearStart(iso: string, startMonth: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const year = m >= startMonth ? y : y - 1;
  return `${year}-${String(startMonth).padStart(2, "0")}-01`;
}

// ---- Bookings ------------------------------------------------------------

interface Booking {
  amount: number;
  side: "S" | "H";
  account: number;
  contra: number;
  date: string;
  reference: string;
  text: string;
  serviceDate?: string | null;
  dueDate?: string | null;
}

function invoiceBookings(opts: DatevOptions, kleinunternehmer: boolean): Booking[] {
  const db = getDb();
  const invoices = db
    .query(
      `SELECT i.id, i.invoice_number, i.type, i.issue_date, i.due_date, i.service_date,
              i.service_period_end, i.total, COALESCE(i.exchange_rate, 1) AS rate,
              i.currency, c.name AS customer, c.country
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
       WHERE i.status IN ('sent', 'paid', 'partially_paid', 'overdue', 'written_off', 'complete')
         AND i.deleted_at IS NULL
         AND i.issue_date >= ? AND i.issue_date <= ?
       ORDER BY i.issue_date, i.invoice_number`,
    )
    .all(opts.from, opts.to) as {
    id: string;
    invoice_number: string;
    type: string | null;
    issue_date: string;
    due_date: string | null;
    service_date: string | null;
    service_period_end: string | null;
    total: number;
    rate: number;
    currency: string;
    customer: string | null;
    country: string | null;
  }[];
  const groupsOf = db.prepare(
    `SELECT tax_rate, SUM(line_total) AS net, SUM(tax_amount) AS tax
     FROM invoice_items WHERE invoice_id = ? AND kind = 'item' GROUP BY tax_rate ORDER BY tax_rate DESC`,
  );

  const bookings: Booking[] = [];
  for (const inv of invoices) {
    // Voided invoices and drafts are left out, as in the other accounting
    // exports; a correction to an issued invoice is a credit note.
    const groups = groupsOf.all(inv.id) as { tax_rate: number; net: number; tax: number }[];
    const totalEur = round2(inv.total * inv.rate);
    if (totalEur === 0 || groups.length === 0) continue;
    // Spread the stored total (after any document discount, in EUR) over
    // the tax-rate groups in proportion to their gross amounts.
    const gross = groups.map((g) => g.net + g.tax);
    const grossSum = gross.reduce((s, v) => s + v, 0);
    let left = totalEur;
    groups.forEach((g, i) => {
      const share =
        i === groups.length - 1 ? round2(left) : round2((totalEur * gross[i]) / (grossSum || 1));
      left -= share;
      if (share === 0) return;
      const foreign = inv.currency.toUpperCase() !== "EUR" ? ` (${inv.currency})` : "";
      bookings.push({
        amount: Math.abs(share),
        // Credit notes are stored with a negative total, so they land on
        // the Haben side, reversing the invoice.
        side: share < 0 ? "H" : "S",
        account: opts.debtorAccount,
        contra: revenueAccount(opts.chart, g.tax_rate, inv.country, kleinunternehmer),
        date: inv.issue_date,
        reference: inv.invoice_number,
        text: `${inv.customer ?? ""}${foreign}`,
        serviceDate: inv.service_date ?? inv.service_period_end,
        dueDate: inv.due_date,
      });
    });
  }
  return bookings;
}

/**
 * The early-payment discounts taken, one booking per account. With the payment
 * they come to what was open, so the open item closes. One that a credit note
 * charges again is booked the other way round.
 */
function discountBookings(opts: DatevOptions, kleinunternehmer: boolean): Booking[] {
  return discountsTaken({ date_from: opts.from, date_to: opts.to }).flatMap((taken) => {
    const { paid, amount, exchange_rate: rate } = taken;
    const eur = round2(round2((paid + amount) * rate) - round2(paid * rate));
    const gross = taken.parts.map(({ net, taxes }) =>
      taxes.reduce((sum, tax) => sum + tax.tax_amount, net),
    );
    const accounts = new Map<number, number>();
    allocateProportionally(eur, gross).forEach((share, i) => {
      const { tax_rate } = taken.parts[i];
      const account = discountAccount(
        opts.chart,
        tax_rate,
        taken.customer_country,
        kleinunternehmer,
      );
      accounts.set(account, round2((accounts.get(account) ?? 0) + share));
    });
    return [...accounts]
      .filter(([, share]) => share !== 0)
      .map(([account, share]) => ({
        amount: Math.abs(share),
        side: share > 0 ? "S" : "H",
        account,
        contra: opts.debtorAccount,
        date: taken.date,
        reference: taken.invoice_number,
        text: `Skonto ${taken.customer_name ?? ""}`,
      }));
  });
}

function paymentBookings(opts: DatevOptions, kleinunternehmer: boolean): Booking[] {
  const rows = getDb()
    .query(
      `SELECT amount, payment_date, invoice_number, rate, customer_name FROM (${MONEY_MOVED})
       WHERE payment_date >= ? AND payment_date <= ?
       ORDER BY payment_date, invoice_number`,
    )
    .all(opts.from, opts.to) as {
    amount: number;
    payment_date: string;
    invoice_number: string;
    rate: number;
    customer_name: string | null;
  }[];
  const out: Booking[] = [];
  for (const p of rows) {
    const eur = round2(p.amount * p.rate);
    if (eur === 0) continue;
    out.push({
      amount: Math.abs(eur),
      side: eur > 0 ? "S" : "H",
      account: opts.bankAccount,
      contra: opts.debtorAccount,
      date: p.payment_date,
      reference: p.invoice_number,
      text: p.customer_name ?? "",
    });
  }
  const discounts = discountBookings(opts, kleinunternehmer);
  if (discounts.length === 0) return out;
  // Each right after its payment.
  const key = ({ date, reference }: Booking) => `${date} ${reference}`;
  return [...out, ...discounts].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

// ---- File ----------------------------------------------------------------

export function validateDatevOptions(opts: DatevOptions, fiscalStartMonth: number): void {
  // The app has a text of its own for each problem: reports.datev_problem.
  const bad = (problem: string, msg: string, digits?: number) => {
    throw new HttpError(400, msg, undefined, "DATEV_OPTIONS", { problem, digits });
  };
  if (getBaseCurrency().toUpperCase() !== "EUR") {
    bad("currency", "DATEV export needs EUR as the reporting currency");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.from) || !/^\d{4}-\d{2}-\d{2}$/.test(opts.to)) {
    bad("range", "Choose a date range");
  }
  if (opts.to < opts.from) bad("range_order", "The range ends before it starts");
  if (fiscalYearStart(opts.from, fiscalStartMonth) !== fiscalYearStart(opts.to, fiscalStartMonth)) {
    bad("fiscal_year", "A DATEV file covers one fiscal year: choose a range inside one");
  }
  if (!(opts.consultantNumber >= 1001 && opts.consultantNumber <= 9999999)) {
    bad("consultant", "Beraternummer must be between 1001 and 9999999");
  }
  if (!(opts.clientNumber >= 1 && opts.clientNumber <= 99999)) {
    bad("client", "Mandantennummer must be between 1 and 99999");
  }
  if (!(opts.accountLength >= 4 && opts.accountLength <= 8)) {
    bad("length", "Sachkontenlänge must be between 4 and 8");
  }
  if (String(opts.debtorAccount).length !== opts.accountLength + 1) {
    const digits = opts.accountLength + 1;
    bad("debtor", `The debtor account needs ${digits} digits`, digits);
  }
  if (String(opts.bankAccount).length > opts.accountLength) {
    const digits = opts.accountLength;
    bad("bank", `The bank account can have at most ${digits} digits`, digits);
  }
}

export function buildDatevFile(
  dataset: DatevDataset,
  opts: DatevOptions,
  now = new Date(),
): { body: Uint8Array; filename: string; bookings: number } {
  const settings = getAllSettings();
  const startMonth = Math.min(12, Math.max(1, Number(settings.fiscal_year_start_month) || 1));
  validateDatevOptions(opts, startMonth);

  const kleinunternehmer = settings.einvoice_kleinunternehmer === "true";
  const bookings =
    dataset === "payments"
      ? paymentBookings(opts, kleinunternehmer)
      : invoiceBookings(opts, kleinunternehmer);

  const label = dataset === "payments" ? "Inkvoice Zahlungen" : "Inkvoice Rechnungen";
  const header = [
    '"EXTF"',
    "700",
    "21",
    '"Buchungsstapel"',
    "13",
    timestamp(now),
    "",
    '"RE"',
    '"Inkvoice"',
    '""',
    String(opts.consultantNumber),
    String(opts.clientNumber),
    yyyymmdd(fiscalYearStart(opts.from, startMonth)),
    String(opts.accountLength),
    yyyymmdd(opts.from),
    yyyymmdd(opts.to),
    `"${label}"`,
    '""',
    "1",
    "0",
    // Festschreibung 0: the accountant can still correct the bookings.
    "0",
    '"EUR"',
    "",
    '""',
    "",
    "",
    `"${opts.chart}"`,
    "",
    "",
    '""',
    '""',
  ];

  const width = DATEV_BUCHUNGSSTAPEL_COLUMNS.length;
  const lines = [header.join(";"), DATEV_BUCHUNGSSTAPEL_COLUMNS.join(";")];
  for (const b of bookings) {
    const f: string[] = new Array(width).fill("");
    f[0] = amount(b.amount);
    f[1] = `"${b.side}"`;
    f[2] = '"EUR"';
    f[6] = String(b.account);
    f[7] = String(b.contra);
    f[9] = ddmm(b.date);
    f[10] = belegfeld(b.reference);
    f[13] = text(b.text, 60);
    if (b.serviceDate) {
      // Leistungsdatum needs Datum Zuord. Steuerperiode next to it.
      f[114] = ddmmyyyy(b.serviceDate);
      f[115] = ddmmyyyy(b.date);
    }
    if (b.dueDate) f[116] = ddmmyyyy(b.dueDate);
    lines.push(f.join(";"));
  }

  return {
    body: encodeCp1252(`${lines.join("\r\n")}\r\n`),
    filename: `EXTF_Buchungsstapel_${dataset === "payments" ? "Zahlungen" : "Rechnungen"}_${yyyymmdd(opts.from)}_${yyyymmdd(opts.to)}.csv`,
    bookings: bookings.length,
  };
}
