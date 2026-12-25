// Bank statements: reads the bookings of a file, records those that settle an
// invoice without a doubt, and keeps the others until somebody says what they
// are for. A booking that was read before, from the same file or from one that
// overlaps, is not taken again.

import crypto from "node:crypto";
import { getDb } from "../../database/connection";
import { recordPayment } from "../../services/payment.service";
import {
  BY_SYSTEM,
  type FollowUpOptions,
  type PaidBy,
  type PaymentMade,
  paymentMade,
} from "../../services/payment-follow-up.service";
import { getAllSettings } from "../../services/settings.service";
import { countryCode } from "../../utils/country";
import { round2 } from "../../utils/currency";
import { lookAt, type OpenedFile, openFile, readFile } from "./bank-file";
import type { CsvLayout, CsvLook } from "./csv-statement";
import {
  type InvoicesByNumber,
  namedInvoices,
  type PayableInvoice,
  payableInvoices,
  settles,
  takesDiscount,
} from "./matching";
import { type StatementFormat, type StatementLine, StatementRefused } from "./statement";

// ---- The file ------------------------------------------------------------

export interface FileLook {
  format: StatementFormat;
  /** Only for a CSV: how it would be read, and what it leaves open. */
  csv: (CsvLook & { remembered: boolean; sample: Sample }) | null;
}

/** What comes out of a CSV with the layout as it is. */
interface Sample {
  lines: Pick<StatementLine, "date" | "amount" | "currency" | "name" | "refs">[];
  total: number;
  /** The first lines of the file with something that can't be read. */
  unreadable: { position: number; problem: string }[];
}

const SAMPLE_LINES = 5;

/** Looks at a file without taking anything in. */
export function lookAtFile(bytes: Uint8Array, chosen?: Partial<CsvLayout>): FileLook {
  const { file, look, remembered } = open(bytes, chosen);
  if (!look) {
    readFile(file);
    return { format: file.format, csv: null };
  }
  const { layout, questions } = look;
  // Until everything is said, either order and no currency show how it reads.
  const { date_order, currency } = layout;
  const lines = questions.some((question) => question === "columns" || question === "decimal")
    ? []
    : readFile(file, {
        ...layout,
        date_order: date_order ?? "dmy",
        currency: currency ?? "",
      } as CsvLayout).lines;
  const unreadable = lines.filter(({ problem }) => problem && (currency || problem !== "currency"));
  return {
    format: "csv",
    csv: {
      ...look,
      remembered,
      sample: {
        lines: lines.slice(0, SAMPLE_LINES).map(({ date, amount, currency, name, refs }) => ({
          date,
          amount,
          currency,
          name,
          refs,
        })),
        total: lines.length,
        unreadable: unreadable
          .slice(0, SAMPLE_LINES)
          .map(({ position, problem }) => ({ position, problem: problem! })),
      },
    },
  };
}

/**
 * Opens a file, and for a CSV says how it is read: as somebody chose, or else
 * as the last file with the same header row was, or else as it looks.
 */
function open(
  bytes: Uint8Array,
  chosen?: Partial<CsvLayout>,
): { file: OpenedFile; look: CsvLook | null; signature: string | null; remembered: boolean } {
  const { company_country, locale } = getAllSettings();
  const turkish = countryCode(company_country ?? "") === "TR" || !!locale?.startsWith("tr");
  const file = openFile(bytes, { turkish });
  const plain = lookAt(file);
  if (!plain) return { file, look: null, signature: null, remembered: false };
  const { signature } = plain;

  const again = (encoding = file.encoding) =>
    encoding === file.encoding ? file : openFile(bytes, { encoding });
  if (chosen) {
    const read = again(chosen.encoding);
    return { file: read, look: lookAt(read, chosen), signature, remembered: false };
  }
  const known = rememberedLayout(signature);
  if (!known) return { file, look: plain, signature, remembered: false };
  // What the file itself proves counts more than what was right for the last one.
  const { encoding, date_order, decimal, ...rest } = known;
  const read = file.encoding.startsWith("windows") ? again(encoding) : file;
  const look = lookAt(read, rest)!;
  look.layout.date_order ??= date_order;
  look.layout.decimal ??= decimal;
  look.questions = [];
  return { file: read, look, signature, remembered: true };
}

function rememberedLayout(signature: string): CsvLayout | null {
  const row = getDb()
    .query(
      `SELECT layout FROM bank_files WHERE signature = ? AND layout IS NOT NULL
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(signature) as { layout: string } | null;
  return row && JSON.parse(row.layout);
}

// ---- The import ----------------------------------------------------------

export type ImportRowStatus =
  | "paid"
  | "duplicate"
  | "no_invoice"
  | "ambiguous"
  | "amount_mismatch"
  | "currency_mismatch"
  | "invalid";

export interface ImportRow {
  status: ImportRowStatus;
  /** The booking in the list, or null for one that can't be read. */
  transaction_id: string | null;
  /** The line of a CSV file, or which booking of the file it is. */
  position: number;
  reference: string | null;
  amount: number | null;
  currency: string | null;
  date: string | null;
  invoice_number: string | null;
  /** What the named invoice has left open, when the amount differs from it. */
  open_amount: number | null;
  reason: string | null;
}

export interface ImportResult {
  format: StatementFormat;
  /** The money that came in, one row for each booking. */
  rows: ImportRow[];
  paid: number;
  /** Bookings that no file had before, with those that went out if they were asked for. */
  added: number;
  /** Bookings the bank has only noted so far. They stay out until they are booked. */
  pending: number;
  /** Bookings of money that went out, taken in or not. */
  outgoing: number;
  /** Those of them that another file had already, if they were asked for. */
  known_outgoing: number;
}

export interface ImportOptions {
  /** The name of the file, to tell it apart in the list. */
  name?: string;
  /** How a CSV is read. Left out, as the last one with the same header row was. */
  layout?: Partial<CsvLayout>;
  /** Whether to keep the bookings of money that went out as well. */
  outgoing?: boolean;
  by?: PaidBy;
  followUp?: FollowUpOptions;
}

export const newId = () => crypto.randomBytes(16).toString("hex");

export function importFile(
  bytes: Uint8Array,
  { name = "", layout: chosen, outgoing = false, by = BY_SYSTEM, followUp }: ImportOptions = {},
): ImportResult {
  const { file, look, signature, remembered } = open(bytes, chosen);
  if (look && ((!chosen && !remembered) || look.questions.length)) {
    throw new StatementRefused(
      "BAD_COLUMNS",
      "Say how this CSV file is read: its columns, date order, decimal sign and currency",
    );
  }
  const layout = (look?.layout ?? null) as CsvLayout | null;
  const { format, lines, pending } = readFile(file, layout ?? undefined);

  const db = getDb();
  const result: ImportResult = {
    format,
    rows: [],
    paid: 0,
    added: 0,
    pending,
    outgoing: 0,
    known_outgoing: 0,
  };
  const made: PaymentMade[] = [];
  db.transaction(() => {
    const fileId = newId();
    const accounts = new Set(lines.map((line) => line.own));
    db.run(
      "INSERT INTO bank_files (id, name, format, account, signature, layout) VALUES (?, ?, ?, ?, ?, ?)",
      [
        fileId,
        name.slice(0, 200),
        format,
        accounts.size === 1 ? shortAccount(lines[0].own) : null,
        signature,
        layout && JSON.stringify(layout),
      ],
    );
    const importing = { fileId, format, invoices: payableInvoices(), made };
    const keyOf = lineKeys();
    for (const line of lines) {
      const out = line.amount < 0;
      if (out) result.outgoing++;
      if (out && (!outgoing || line.problem)) continue;
      if (line.problem) {
        result.rows.push(unreadable(line));
        continue;
      }
      const { transaction, isNew } = keep(line, keyOf(line), fileId);
      if (isNew) result.added++;
      else if (out) result.known_outgoing++;
      if (!out) result.rows.push(match(line, transaction, importing));
    }
    forgetEmptyFile(fileId, signature, layout);
  })();
  result.paid = made.length;
  paymentMade(made, by, followUp);
  return result;
}

/** A file that only had known bookings leaves nothing but how it was read. */
function forgetEmptyFile(fileId: string, signature: string | null, layout: CsvLayout | null) {
  const db = getDb();
  if (db.query("SELECT 1 FROM bank_transactions WHERE file_id = ? LIMIT 1").get(fileId)) return;
  if (layout) {
    const earlier = db
      .query(
        `SELECT id FROM bank_files WHERE signature = ? AND id != ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(signature, fileId) as { id: string } | null;
    // The only one that remembers it. No list shows it, so nobody could delete
    // the name and the account it came from.
    if (!earlier) {
      db.run("UPDATE bank_files SET name = '', account = NULL WHERE id = ?", [fileId]);
      return;
    }
    db.run("UPDATE bank_files SET layout = ? WHERE id = ?", [JSON.stringify(layout), earlier.id]);
  }
  db.run("DELETE FROM bank_files WHERE id = ?", [fileId]);
}

/**
 * What recognises a booking in another file: the bank's own id, or else the
 * day, the amount and the texts, with a number for equal ones within a file,
 * so that two equal payments on one day stay two.
 */
function lineKeys(): (line: StatementLine) => string {
  const seen = new Map<string, number>();
  return ({ own, bankId, date, amount, currency, marks }) => {
    const parts = [own, date, amount, currency, bankId ?? marks];
    const key = crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    return nth === 1 ? key : `${key}-${nth}`;
  };
}

/** An account number as it is kept: enough to recognise it, too little to use it. */
export function shortAccount(account: string | null): string | null {
  const plain = account?.replace(/\s+/g, "");
  if (!plain) return null;
  const country = plain.length > 12 && /^[A-Z]{2}\d{2}/.test(plain) ? plain.slice(0, 4) : "";
  return `${country}…${plain.slice(-4)}`;
}

/** A booking as it is kept. */
export interface BankTransaction {
  id: string;
  file_id: string | null;
  booked_on: string;
  amount: number;
  currency: string;
  name: string | null;
  account: string | null;
  /** A JSON list, or null once they are cleared. */
  texts: string | null;
  payment_id: string | null;
  payment_group_id: string | null;
  expense_id: string | null;
  ignored: number;
}

export type TransactionState = "open" | "booked" | "ignored";

/** SQL for the state of a booking `b`: deleting its payment or expense opens it again. */
export const STATE = `CASE
  WHEN EXISTS (SELECT 1 FROM payments p WHERE p.id = b.payment_id
    OR p.payment_group_id = b.payment_group_id)
    OR EXISTS (SELECT 1 FROM expenses e WHERE e.id = b.expense_id) THEN 'booked'
  WHEN b.ignored = 1 THEN 'ignored' ELSE 'open' END`;

type KnownTransaction = BankTransaction & { state: TransactionState };

/** Keeps a booking, unless another file brought it before. */
function keep(
  line: StatementLine,
  key: string,
  fileId: string,
): { transaction: KnownTransaction; isNew: boolean } {
  const db = getDb();
  const find = () =>
    db
      .query(`SELECT b.*, ${STATE} AS state FROM bank_transactions b WHERE b.line_key = ?`)
      .get(key) as KnownTransaction | null;
  const texts = [line.name, shortAccount(line.account), JSON.stringify(line.refs)];
  const known = find();
  if (!known) {
    db.run(
      `INSERT INTO bank_transactions
         (id, file_id, line_key, booked_on, amount, currency, name, account, texts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId(), fileId, key, line.date, line.amount, line.currency, ...texts],
    );
    return { transaction: find()!, isNew: true };
  }
  // It lost its file and its texts, and then its payment.
  if (known.state === "open" && !known.file_id) {
    db.run(
      `UPDATE bank_transactions
       SET file_id = ?, name = ?, account = ?, texts = ?, created_at = datetime('now') WHERE id = ?`,
      [fileId, ...texts, known.id],
    );
  }
  return { transaction: known, isNew: false };
}

const unreadable = (line: StatementLine): ImportRow => ({
  status: "invalid",
  transaction_id: null,
  position: line.position,
  reference: line.refs[0] ?? null,
  amount: line.problem === "amount" ? null : line.amount,
  currency: line.currency || null,
  date: line.date || null,
  invoice_number: null,
  open_amount: null,
  reason: `The ${line.problem} of this booking can't be read`,
});

// ---- The strict match ----------------------------------------------------

interface Importing {
  format: StatementFormat;
  invoices: InvoicesByNumber;
  made: PaymentMade[];
}

/** Records a booking that settles the invoice it names, or says why it waits. */
function match(
  line: StatementLine,
  transaction: KnownTransaction,
  { format, invoices, made }: Importing,
): ImportRow {
  const { refs, amount, currency, date } = line;
  const row = (
    status: ImportRowStatus,
    reason: string | null,
    invoice?: PayableInvoice,
    open_amount: number | null = null,
  ): ImportRow => ({
    status,
    transaction_id: transaction.id,
    position: line.position,
    reference: refs[0] ?? null,
    amount,
    currency,
    date,
    invoice_number: invoice?.invoice_number ?? null,
    open_amount,
    reason,
  });

  const named = namedInvoices(refs, invoices);
  if (transaction.state !== "open") {
    return row(
      "duplicate",
      transaction.state === "ignored"
        ? "This booking was read before, and is ignored"
        : "This booking is already recorded for the invoice",
      transaction.state === "booked" ? named[0] : undefined,
    );
  }
  // Somebody deleted its payment, so it isn't recorded by itself once more.
  if (transaction.payment_id || transaction.payment_group_id) {
    return row("duplicate", "This booking was recorded before, and its payment was deleted");
  }

  const payment = { texts: refs, name: line.name, amount, currency, date };
  // Before anything else: a booking that an older version recorded must not
  // settle the next invoice a reference names.
  for (const invoice of named) {
    const recorded = recordedPayment(invoice.id, line);
    if (!recorded) continue;
    link(transaction.id, recorded);
    return row("duplicate", "This booking is already recorded for the invoice", invoice);
  }
  const fitting = named.filter((i) => i.currency === currency && settles(i, payment));
  if (fitting.length > 1) {
    return row("ambiguous", "More than one open invoice with this amount is named");
  }
  const invoice = fitting[0] ?? named[0];
  if (!invoice) return row("no_invoice", "No open invoice carries this reference");
  if (currency !== invoice.currency) {
    const reason = `The invoice is in ${invoice.currency}, the payment in ${currency}`;
    return row("currency_mismatch", reason, invoice);
  }
  if (!fitting.length) {
    const reason = `The invoice has ${invoice.balance.toFixed(2)} ${invoice.currency} left open`;
    return row("amount_mismatch", reason, invoice, invoice.balance);
  }

  const discounted = takesDiscount(invoice, payment);
  const result = recordPayment(invoice.id, {
    amount: discounted ? round2(amount) : invoice.balance,
    apply_cash_discount: discounted,
    payment_date: date,
    method: "bank_transfer",
    ...referenceFor([invoice.id], refs[0], format),
  });
  if (!result.success) return row("invalid", result.error, invoice);
  link(transaction.id, { payment_id: result.data.id });
  made.push({ invoiceId: invoice.id, payment: result.data, settled: result.settled });
  invoice.balance = 0;
  return row("paid", null, invoice);
}

const noteFor = (format: StatementFormat) =>
  format === "camt" ? "Imported from a CAMT.053 statement" : "Imported from a bank statement";
const noteWith = (format: StatementFormat, reference: string) =>
  `${noteFor(format)} (reference ${reference})`;

/**
 * The reference and the note of a payment. An invoice has each reference only
 * once, so a second booking with the same one keeps it in its note.
 */
export function referenceFor(
  invoiceIds: string[],
  text: string | undefined,
  format: StatementFormat,
): { reference?: string; notes: string } {
  const reference = text?.slice(0, 255);
  if (!reference) return { notes: noteFor(format) };
  const taken = getDb().query("SELECT 1 FROM payments WHERE invoice_id = ? AND reference = ?");
  return invoiceIds.some((id) => taken.get(id, reference))
    ? { notes: noteWith(format, reference) }
    : { reference, notes: noteFor(format) };
}

/** Says which payment or expense a booking is, so that it is done. */
export function link(
  transactionId: string,
  to: Partial<Pick<BankTransaction, "payment_id" | "payment_group_id" | "expense_id">>,
): void {
  const { payment_id = null, payment_group_id = null, expense_id = null } = to;
  getDb().run(
    `UPDATE bank_transactions SET payment_id = ?, payment_group_id = ?, expense_id = ?,
       ignored = 0, done_at = datetime('now') WHERE id = ?`,
    [payment_group_id ? null : payment_id, payment_group_id, expense_id, transactionId],
  );
}

/** SQL for whether a payment `p` belongs to a booking that is kept. */
export const IS_LINKED = `EXISTS (SELECT 1 FROM bank_transactions l
  WHERE l.payment_id = p.id OR l.payment_group_id = p.payment_group_id)`;

/** The payment that an import before 0.9.0, which kept no bookings, made of this one. */
function recordedPayment(invoiceId: string, line: StatementLine): { payment_id: string } | null {
  for (const ref of line.refs) {
    const row = getDb()
      .query(
        `SELECT p.id AS payment_id FROM payments p
         WHERE p.invoice_id = ? AND (p.reference = ? OR p.notes = ?) AND p.amount = ?
           AND p.payment_date = ? AND NOT ${IS_LINKED} LIMIT 1`,
      )
      .get(invoiceId, ref, noteWith("camt", ref), round2(line.amount), line.date);
    if (row) return row as { payment_id: string };
  }
  return null;
}
