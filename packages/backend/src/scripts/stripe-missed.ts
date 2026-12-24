/**
 * Lists the payments on Stripe's page that Inkvoice has no payment for, and
 * records them with --record:
 *
 *   bun run packages/backend/src/scripts/stripe-missed.ts [--record]
 *
 * It works while the app runs, and reads DATABASE_PATH and STRIPE_SECRET_KEY on
 * its own, like backup.ts, because it needs none of the app's other secrets.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Stripe from "stripe";
import { dbStorage } from "../database/connection";
import {
  clearFailedDebit,
  findMissedPayments,
  type HangingDebit,
  type MissedPayment,
  recordMissedPayment,
} from "../services/stripe-missed";
import { currencyDecimals } from "../utils/currency";

const money = (amount: number, currency: string) =>
  `${amount.toFixed(currencyDecimals(currency))} ${currency.toUpperCase()}`;
const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** Why a payment stays out, in words that don't say whose mistake it was. */
function whyLeftAlone(p: MissedPayment): string {
  const byHand = p.entered_by_hand ? ", probably recorded by hand" : "";
  switch (p.left_alone) {
    case "in_trash":
      return "the invoice is in the trash";
    case "closed":
      return `the invoice is ${p.invoice.status}`;
    case "refunded":
      return "money went back to the customer on Stripe";
    case "currency":
      return `the invoice is in ${p.invoice.currency}`;
    case "less_open":
      return `less open than this: ${money(p.open, p.currency)}${byHand}`;
    default:
      return `nothing open${byHand}`;
  }
}

function paymentLine(p: MissedPayment, record: boolean): string {
  const start = `${p.day}  ${money(p.amount, p.currency)}  ${p.invoice.invoice_number}  `;
  if (p.left_alone) return `${start}${record ? "not recorded, " : ""}${whyLeftAlone(p)}`;
  const rest = p.rest
    ? `, still open${record ? "" : " after it"}: ${money(p.rest, p.currency)}${p.rest_is_late_fee ? ", a late fee" : ""}`
    : "";
  return `${start}${record ? "recorded" : `open now: ${money(p.open, p.currency)}`}${rest}`;
}

const DEBIT = {
  failed: "failed on Stripe",
  processing: "still processing on Stripe",
  unknown: "Stripe did not say how it ended",
};

function debitLine({ debit, invoice_number, state }: HangingDebit, record: boolean): string {
  const amount = money(debit.amount, debit.currency);
  const cleared = record && state === "failed" ? ", the customer can pay again" : "";
  return `${debit.created_at.slice(0, 10)}  ${amount}  ${invoice_number}  bank debit, ${DEBIT[state]}${cleared}`;
}

/** Looks, records when asked to, and says what it found. */
export async function run(
  stripe: Stripe,
  record: boolean,
  print: (line: string) => void,
): Promise<void> {
  const { payments, debits, wanted_to_save } = await findMissedPayments(stripe);
  let recorded = 0;
  for (const payment of payments) {
    const done = record && recordMissedPayment(payment) !== null;
    if (done) recorded++;
    const late = record && !done && !payment.left_alone;
    print(
      late ? `${paymentLine(payment, false)}, changed meanwhile` : paymentLine(payment, record),
    );
  }
  for (const debit of debits) {
    if (record && debit.state === "failed") clearFailedDebit(debit);
    print(debitLine(debit, record));
  }
  if (payments.length + debits.length) print("");

  const fits = payments.filter((p) => !p.left_alone).length;
  const failed = debits.filter((d) => d.state === "failed").length;
  if (!payments.length) print("Every payment on Stripe's page is recorded here.");
  else if (record) {
    print(`Recorded ${recorded} of ${count(payments.length, "payment")}. No emails were sent.`);
  } else {
    print(
      `${count(payments.length, "payment")} on Stripe's page ${payments.length === 1 ? "is" : "are"} not recorded here, ${fits} can be.`,
    );
  }
  if (!record && fits + failed) {
    const what = [
      ...(fits ? ["record them"] : []),
      ...(failed ? ["take failed debits off their invoices"] : []),
    ].join(" and to ");
    print(`Nothing was changed. Run the command again with --record at the end to ${what}.`);
  }
  if (wanted_to_save) {
    print(
      `${count(wanted_to_save, "customer")} wanted to save a card or bank account with it, which is not brought back: they can save it with their next payment.`,
    );
  }
}

/** What went wrong, without Stripe's own words where they quote a part of the key. */
export function problem(err: unknown): string {
  if (err instanceof Stripe.errors.StripePermissionError) {
    return "This Stripe key may not read payments. Give it read access to Checkout Sessions, PaymentIntents and Charges in the Stripe Dashboard, or use the secret key.";
  }
  if (err instanceof Stripe.errors.StripeAuthenticationError) {
    return "Stripe does not accept the key in STRIPE_SECRET_KEY.";
  }
  if (err instanceof Stripe.errors.StripeError) return `Stripe could not answer: ${err.message}`;
  throw err;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--record")) {
    fail("Usage: bun run packages/backend/src/scripts/stripe-missed.ts [--record]");
  }
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) fail("Stripe is not set up here: STRIPE_SECRET_KEY is empty.");
  const path = resolve(process.env.DATABASE_PATH || "./data/invoice.db");
  if (!existsSync(path)) {
    fail(`There is no database at ${path}. Set DATABASE_PATH to the one the app uses.`);
  }
  const db = new Database(path, { readwrite: true, create: false });
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    await dbStorage.run({ db }, () => run(new Stripe(key), args.length > 0, console.log));
  } catch (err) {
    fail(problem(err));
  } finally {
    db.close();
  }
}
