// The list of bookings: what each may be for, and what somebody does with it.

import { getDb } from "../../database/connection";
import { refuseInTrash } from "../../middleware/not-in-trash";
import {
  logPayment,
  type Payment,
  recordGroupPayment,
  recordPayment,
} from "../../services/payment.service";
import {
  type FollowUpOptions,
  type PaidBy,
  type PaymentMade,
  paymentMade,
} from "../../services/payment-follow-up.service";
import type { PaginatedResponse } from "../../types/common";
import { round2 } from "../../utils/currency";
import { HttpError } from "../../utils/http-error";
import { foldSearch } from "../../utils/search-text";
import { amountOf } from "./csv-statement";
import {
  type InvoicesByNumber,
  type PayableInvoice,
  payableInvoices,
  type SuggestionReason,
  suggestFor,
} from "./matching";
import {
  type BankTransaction,
  IS_LINKED,
  link,
  referenceFor,
  STATE,
  type TransactionState,
} from "./service";
import type { StatementFormat } from "./statement";

export interface InvoiceChoice {
  id: string;
  invoice_number: string;
  customer_id: string;
  customer_name: string | null;
  due_date: string | null;
  currency: string;
  balance: number;
}

export interface ListedTransaction {
  id: string;
  date: string;
  /** Above 0 for money that came in. */
  amount: number;
  currency: string;
  name: string | null;
  account: string | null;
  texts: string[];
  file_id: string | null;
  state: TransactionState;
  /** The invoices a booked one paid, or the expense it is. */
  invoices: { id: string; invoice_number: string; amount: number }[];
  expense: { id: string; label: string | null } | null;
  /** What an open one may be for. */
  suggestion: {
    reason: SuggestionReason;
    invoices: (InvoiceChoice & { amount: number })[];
  } | null;
  /** What may be the same money, entered by hand around the same day. */
  entered: { kind: "payment" | "expense"; id: string; label: string | null; date: string } | null;
}

export interface TransactionList extends PaginatedResponse<ListedTransaction> {
  /** How many are open, money that came in and that went out. */
  open: { in: number; out: number };
}

export interface TransactionFilter {
  state?: TransactionState;
  direction?: "in" | "out";
  file_id?: string;
  page: number;
  limit: number;
}

const DIRECTION = { in: "b.amount > 0", out: "b.amount < 0" };

export function listTransactions(filter: TransactionFilter): TransactionList {
  const db = getDb();
  const { page, limit } = filter;
  const where = ["1 = 1"];
  const values: string[] = [];
  if (filter.file_id) {
    where.push("b.file_id = ?");
    values.push(filter.file_id);
  }
  const { open_in, open_out } = db
    .query(
      `SELECT COUNT(*) FILTER (WHERE ${DIRECTION.in}) AS open_in,
              COUNT(*) FILTER (WHERE ${DIRECTION.out}) AS open_out
       FROM bank_transactions b WHERE ${where.join(" AND ")} AND ${STATE} = 'open'`,
    )
    .get(...values) as { open_in: number; open_out: number };
  if (filter.direction) where.push(DIRECTION[filter.direction]);
  if (filter.state) {
    where.push(`${STATE} = ?`);
    values.push(filter.state);
  }
  const from = `FROM bank_transactions b WHERE ${where.join(" AND ")}`;
  const { total } = db.query(`SELECT COUNT(*) AS total ${from}`).get(...values) as {
    total: number;
  };
  const rows = db
    .query(
      `SELECT b.*, ${STATE} AS state ${from}
       ORDER BY b.booked_on DESC, b.rowid LIMIT ? OFFSET ?`,
    )
    .all(...values, limit, (page - 1) * limit) as (BankTransaction & { state: TransactionState })[];
  const invoices = rows.some((row) => row.state === "open" && row.amount > 0)
    ? payableInvoices()
    : new Map();
  return {
    items: rows.map((row) => listed(row, invoices)),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    open: { in: open_in, out: open_out },
  };
}

function listed(
  row: BankTransaction & { state: TransactionState },
  invoices: InvoicesByNumber,
): ListedTransaction {
  const { id, booked_on: date, amount, currency, name, account, file_id, state } = row;
  const texts: string[] = JSON.parse(row.texts ?? "[]");
  const open = state === "open";
  const suggested =
    open && amount > 0 ? suggestFor({ texts, name, amount, currency, date }, invoices) : null;
  const byId = new Map(suggested && [...invoices.values()].map((i) => [i.id, i] as const));
  return {
    id,
    date,
    amount,
    currency,
    name,
    account,
    texts,
    file_id,
    state,
    invoices: state === "booked" ? paidInvoices(row) : [],
    expense: state === "booked" ? expenseOf(row) : null,
    suggestion: suggested && {
      reason: suggested.reason,
      invoices: suggested.invoices.map((line) => ({
        ...asChoice(byId.get(line.id)!),
        amount: line.amount,
      })),
    },
    entered: open ? enteredByHand(row) : null,
  };
}

const asChoice = (invoice: PayableInvoice): InvoiceChoice => {
  const { id, invoice_number, customer_id, customer_name, due_date, currency, balance } = invoice;
  return { id, invoice_number, customer_id, customer_name, due_date, currency, balance };
};

const paidInvoices = (row: BankTransaction) =>
  getDb()
    .query(
      `SELECT i.id, i.invoice_number, p.amount FROM payments p JOIN invoices i ON i.id = p.invoice_id
       WHERE p.id = ? OR p.payment_group_id = ? ORDER BY p.rowid`,
    )
    .all(row.payment_id, row.payment_group_id) as ListedTransaction["invoices"];

const EXPENSE_LABEL = "COALESCE(NULLIF(e.vendor, ''), e.description)";

const expenseOf = (row: BankTransaction) =>
  getDb()
    .query(`SELECT e.id, ${EXPENSE_LABEL} AS label FROM expenses e WHERE e.id = ?`)
    .get(row.expense_id) as ListedTransaction["expense"];

/** A payment or an expense of the same amount, up to three days before or after. */
function enteredByHand({
  amount,
  currency,
  booked_on,
}: BankTransaction): ListedTransaction["entered"] {
  const near = (day: string) => `ABS(julianday(${day}) - julianday(?)) <= 3
    ORDER BY ABS(julianday(${day}) - julianday(?)) LIMIT 1`;
  const row =
    amount > 0
      ? getDb()
          .query(
            `SELECT 'payment' AS kind, p.id, i.invoice_number AS label, p.payment_date AS date
             FROM payments p JOIN invoices i ON i.id = p.invoice_id
             WHERE i.deleted_at IS NULL AND i.currency = ? AND ABS(p.amount - ?) < 0.005
               AND p.method IS NOT 'credit' AND NOT ${IS_LINKED} AND ${near("p.payment_date")}`,
          )
          .get(currency, amount, booked_on, booked_on)
      : getDb()
          .query(
            `SELECT 'expense' AS kind, e.id, ${EXPENSE_LABEL} AS label, e.expense_date AS date
             FROM expenses e
             WHERE e.currency = ? AND ABS(e.total - ?) < 0.005
               AND NOT EXISTS (SELECT 1 FROM bank_transactions l WHERE l.expense_id = e.id)
               AND ${near("e.expense_date")}`,
          )
          .get(currency, -amount, booked_on, booked_on);
  return row as ListedTransaction["entered"];
}

const MAX_CHOICES = 20;

/** Open invoices in a currency by number, customer or amount, the one due first first. */
export function searchInvoices(currency: string, search: string): InvoiceChoice[] {
  const text = foldSearch(search).trim();
  const amounts = [amountOf(text, "."), amountOf(text, ",")];
  // 477 finds 477.77 while it is typed.
  const digits = /^\d+([.,]\d*)?$/.test(text) ? text.replace(",", ".") : null;
  const has = (value: string | null) => !!value && foldSearch(value).includes(text);
  return [...payableInvoices().values()]
    .filter((invoice) => invoice.currency === currency && invoice.balance > 0)
    .filter(
      (invoice) =>
        !text ||
        has(invoice.invoice_number) ||
        has(invoice.customer_name) ||
        has(invoice.contact_person) ||
        amounts.includes(invoice.balance) ||
        (digits !== null && invoice.balance.toFixed(2).startsWith(digits)),
    )
    .sort((a, b) => (a.due_date ?? a.issue_date).localeCompare(b.due_date ?? b.issue_date))
    .slice(0, MAX_CHOICES)
    .map(asChoice);
}

// ---- What somebody does --------------------------------------------------

type OpenTransaction = BankTransaction & { state: TransactionState; format: StatementFormat };

function getTransaction(id: string): OpenTransaction {
  const row = getDb()
    .query(
      `SELECT b.*, ${STATE} AS state, COALESCE(f.format, 'csv') AS format
       FROM bank_transactions b LEFT JOIN bank_files f ON f.id = b.file_id WHERE b.id = ?`,
    )
    .get(id) as OpenTransaction | null;
  if (!row) throw new HttpError(404, "Booking not found", undefined, "NOT_FOUND");
  return row;
}

function notBooked(transaction: OpenTransaction): OpenTransaction {
  if (transaction.state !== "booked") return transaction;
  throw new HttpError(409, "This booking is recorded already", undefined, "CONFLICT");
}

const refuse = (message: string) => new HttpError(400, message, undefined, "VALIDATION_FAILED");

/**
 * Books money that came in on one invoice or on several of one customer. More
 * than one invoice has open is an overpayment, as with a payment entered by
 * hand. Less than the whole booking can be used, never more.
 */
export function bookTransaction(
  id: string,
  allocations: { invoice_id: string; amount: number }[],
  by: PaidBy,
  followUp: FollowUpOptions,
): Payment[] {
  const db = getDb();
  const payments = db.transaction((): PaymentMade[] => {
    const transaction = notBooked(getTransaction(id));
    if (transaction.amount <= 0) throw refuse("Money that went out can't pay an invoice");
    const used = round2(allocations.reduce((sum, { amount }) => sum + round2(amount), 0));
    if (used > transaction.amount) throw refuse("This is more than the bank booked");
    for (const { invoice_id } of allocations) {
      refuseInTrash("invoices", invoice_id);
      const invoice = db.query("SELECT currency FROM invoices WHERE id = ?").get(invoice_id) as {
        currency: string;
      } | null;
      if (invoice && invoice.currency !== transaction.currency) {
        throw refuse(`The invoice is in ${invoice.currency}, not in ${transaction.currency}`);
      }
    }

    const invoiceIds = allocations.map((line) => line.invoice_id);
    const data = {
      payment_date: transaction.booked_on,
      method: "bank_transfer",
      ...referenceFor(
        invoiceIds,
        (JSON.parse(transaction.texts ?? "[]") as string[])[0],
        transaction.format,
      ),
    };
    if (allocations.length > 1) {
      const result = recordGroupPayment({ ...data, allocations }, by);
      if (!result.success) throw refuse(result.error);
      const { payment_group_id, payments, settled } = result.data;
      link(id, { payment_group_id });
      return payments.map((payment) => ({
        invoiceId: payment.invoice_id,
        payment,
        settled: settled.includes(payment.invoice_id),
      }));
    }
    const [{ invoice_id, amount }] = allocations;
    const result = recordPayment(invoice_id, { ...data, amount: round2(amount) });
    if (!result.success) throw refuse(result.error);
    link(id, { payment_id: result.data.id });
    const invoice = db
      .query("SELECT invoice_number, currency FROM invoices WHERE id = ?")
      .get(invoice_id) as { invoice_number: string; currency: string };
    logPayment("payment_recorded", invoice, result.data, 1, by);
    return [{ invoiceId: invoice_id, payment: result.data, settled: result.settled }];
  })();
  paymentMade(payments, by, followUp);
  return payments.map(({ payment }) => payment!);
}

/** Says that a booking is a payment or an expense that is there already. */
export function linkTransaction(id: string, to: { payment_id: string } | { expense_id: string }) {
  const db = getDb();
  const transaction = notBooked(getTransaction(id));
  if ("expense_id" in to) {
    if (transaction.amount > 0) throw refuse("Money that came in is no expense");
    if (!db.query("SELECT 1 FROM expenses WHERE id = ?").get(to.expense_id)) {
      throw new HttpError(404, "Expense not found", undefined, "NOT_FOUND");
    }
  } else {
    if (transaction.amount < 0) throw refuse("Money that went out can't pay an invoice");
    const free = `SELECT 1 FROM payments p WHERE p.id = ? AND NOT ${IS_LINKED}`;
    if (!db.query(free).get(to.payment_id)) {
      throw new HttpError(404, "Payment not found", undefined, "NOT_FOUND");
    }
  }
  link(id, to);
}

/** Puts a booking aside that no invoice or expense is for, or takes it back. */
export function ignoreTransaction(id: string, ignored: boolean): void {
  notBooked(getTransaction(id));
  getDb().run(
    "UPDATE bank_transactions SET ignored = ?1, done_at = IIF(?1, datetime('now'), NULL) WHERE id = ?2",
    [ignored ? 1 : 0, id],
  );
}

// ---- The files -----------------------------------------------------------

export interface BankFile {
  id: string;
  name: string;
  format: StatementFormat;
  account: string | null;
  created_at: string;
  bookings: number;
  open: number;
  from: string | null;
  to: string | null;
}

export const listFiles = () =>
  getDb()
    .query(
      `SELECT f.id, f.name, f.format, f.account, f.created_at, COUNT(b.id) AS bookings,
              COUNT(b.id) FILTER (WHERE ${STATE} = 'open') AS open,
              MIN(b.booked_on) AS "from", MAX(b.booked_on) AS "to"
       FROM bank_files f JOIN bank_transactions b ON b.file_id = f.id
       GROUP BY f.id ORDER BY f.created_at DESC, f.rowid DESC`,
    )
    .all() as BankFile[];

/** What a booking keeps for good: the day, the amount and what recognises it. */
const CLEARED = "name = NULL, account = NULL, texts = NULL";

/**
 * Deletes a file with its open bookings. The others lose their names, account
 * numbers and texts at once, but stay, so that the same file read again doesn't
 * bring them back. The payments stay as they are.
 */
export function deleteFile(id: string): void {
  const db = getDb();
  if (!db.query("SELECT 1 FROM bank_files WHERE id = ?").get(id)) {
    throw new HttpError(404, "File not found", undefined, "NOT_FOUND");
  }
  db.transaction(() => {
    db.run(
      `DELETE FROM bank_transactions WHERE id IN
         (SELECT b.id FROM bank_transactions b WHERE b.file_id = ? AND ${STATE} = 'open')`,
      [id],
    );
    db.run(`UPDATE bank_transactions SET ${CLEARED}, file_id = NULL WHERE file_id = ?`, [id]);
    db.run("DELETE FROM bank_files WHERE id = ?", [id]);
  })();
}

/** How long names, account numbers and texts stay once a booking is done, and while it is open. */
export const KEEP_DONE = "-90 days";
export const KEEP_OPEN = "-12 months";

/**
 * Clears the names, account numbers and texts that are no longer needed. A
 * booking nobody dealt with in all that time counts as ignored from then on.
 */
export function clearOldTexts(): void {
  const db = getDb();
  const clear = (set: string, states: string, since: string) =>
    db.run(
      `UPDATE bank_transactions SET ${set} WHERE texts IS NOT NULL AND id IN
         (SELECT b.id FROM bank_transactions b WHERE ${STATE} ${states} AND ${since})`,
    );
  clear(CLEARED, "!= 'open'", `b.done_at < datetime('now', '${KEEP_DONE}')`);
  clear(
    `${CLEARED}, ignored = 1, done_at = datetime('now')`,
    "= 'open'",
    `b.created_at < datetime('now', '${KEEP_OPEN}')`,
  );
}
