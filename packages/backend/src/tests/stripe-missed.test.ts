// Payments on Stripe's page that Inkvoice never heard of. Stripe's own client
// asks a stand-in here, so the pages of a long list are read as they really are.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import Stripe from "stripe";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { problem, run } from "../scripts/stripe-missed";
import { createCustomer } from "../services/customer.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import {
  createInvoice,
  deleteInvoice,
  finaliseForSending,
  getInvoice,
  voidInvoice,
} from "../services/invoice.service";
import { listPayments, recordPayment } from "../services/payment.service";
import {
  getProcessingPayment,
  markPaymentProcessing,
} from "../services/payment-processing.service";
import { updateSettings } from "../services/settings.service";
import { backgroundDone } from "../utils/background";
import { toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-stripe-missed.db";
const SCRIPT = join(import.meta.dir, "../scripts/stripe-missed.ts");
const DAY = 86400;
const NOW = Math.floor(Date.now() / 1000);
const PAID = NOW - 20 * DAY;
const PAID_ON = toIsoDate(new Date(PAID * 1000));

let sessions: any[] = [];
let intents: any[] = [];
let asked: URL[] = [];
let mails: OutgoingEmail[] = [];
let customer_id: string;

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let stripeSays = async (url: URL): Promise<Response> => {
  asked.push(url);
  const intent = /^\/v1\/payment_intents\/(.+)$/.exec(url.pathname);
  if (intent) {
    const found = intents.find((i) => i.id === intent[1]);
    return found ? answer(found) : answer({ error: { type: "invalid_request_error" } }, 404);
  }
  // Two on a page, whatever limit was asked for.
  const from = sessions.findIndex((s) => s.id === url.searchParams.get("starting_after")) + 1;
  const data = sessions.slice(from, from + 2);
  return answer({ object: "list", data, has_more: from + 2 < sessions.length, url: url.pathname });
};
const stripe = new Stripe("sk_test_stand_in", {
  maxNetworkRetries: 0,
  httpClient: Stripe.createFetchHttpClient(((url: string) => stripeSays(new URL(url))) as any),
});

async function command(record = false): Promise<string[]> {
  const lines: string[] = [];
  await run(stripe, record, (line) => lines.push(line));
  await backgroundDone();
  return lines;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  customer_id = createCustomer({ name: "Globex Inc", email: "pay@globex.test" }).id;
  // A payment that comes from Stripe's message would mail the customer.
  updateSettings({ payment_confirmation_enabled: "true" });
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (mail) => {
      mails.push(mail);
      return { success: true };
    },
  });
});

beforeEach(() => {
  sessions = [];
  intents = [];
  asked = [];
  mails = [];
});

afterAll(() => {
  setFallbackMailSender(null);
  closeDatabase();
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

let numbers = 0;
/** A sent invoice, and the session in which its customer paid `paid` on Stripe's page. */
function paidOnStripe(
  total: number,
  { paid = total, currency = "EUR", session = {}, charge = {}, invoice = {} }: any = {},
) {
  const { id } = createInvoice({
    customer_id,
    issue_date: toIsoDate(new Date((PAID - 30 * DAY) * 1000)),
    currency,
    items: [{ description: "Work", quantity: 1, unit_price: total }],
    ...invoice,
  });
  finaliseForSending(id);
  const pi = `pi_${++numbers}`;
  sessions.push({
    id: `cs_${numbers}`,
    object: "checkout.session",
    created: PAID - 600,
    payment_status: "paid",
    amount_total: currency === "JPY" ? paid : Math.round(paid * 100),
    currency: currency.toLowerCase(),
    ...session,
    metadata: { invoice_id: id, ...session.metadata },
    payment_intent: {
      id: pi,
      latest_charge: {
        id: `ch_${numbers}`,
        created: PAID,
        amount_refunded: 0,
        payment_method_details: { type: "card" },
        ...charge,
      },
    },
  });
  return { id, pi, number: getInvoice(id)!.invoice_number };
}

/** A payment somebody entered, on the day after the customer paid. */
function byHand(invoiceId: string, amount: number) {
  const made = recordPayment(invoiceId, { amount, payment_date: PAID_ON });
  if (!made.success) throw new Error(made.error);
  getDb().run("UPDATE payments SET created_at = datetime(?, 'unixepoch') WHERE id = ?", [
    PAID + DAY,
    made.data.id,
  ]);
}

const log = (invoiceId: string) =>
  getDb()
    .query("SELECT action, user_name FROM activity_log WHERE resource_id = ? AND action LIKE 'pa%'")
    .all(invoiceId) as { action: string; user_name: string }[];

describe("payments that are missing", () => {
  test("are listed without a change, and recorded once with --record", async () => {
    const a = paidOnStripe(100);
    const yen = paidOnStripe(5000, { currency: "JPY" });
    const known = paidOnStripe(70);
    recordPayment(known.id, { amount: 70, payment_date: PAID_ON, reference: known.pi });
    // Of another app, of an invoice that is not here, and a debit still on its way.
    paidOnStripe(1, { session: { metadata: { invoice_id: undefined } } });
    paidOnStripe(1, { session: { metadata: { invoice_id: "elsewhere" } } });
    paidOnStripe(1, { session: { payment_status: "unpaid" } });

    expect(await command()).toEqual([
      `${PAID_ON}  100.00 EUR  ${a.number}  open now: 100.00 EUR`,
      `${PAID_ON}  5000 JPY  ${yen.number}  open now: 5000 JPY`,
      "",
      "2 payments on Stripe's page are not recorded here, 2 can be.",
      "Nothing was changed. Run the command again with --record at the end to record them.",
    ]);
    expect(listPayments(a.id)).toEqual([]);
    expect(asked).toHaveLength(3);
    expect(asked[0].searchParams.get("status")).toBe("complete");
    expect(Number(asked[0].searchParams.get("created[gte]"))).toBeLessThan(PAID - 29 * DAY);

    expect(await command(true)).toEqual([
      `${PAID_ON}  100.00 EUR  ${a.number}  recorded`,
      `${PAID_ON}  5000 JPY  ${yen.number}  recorded`,
      "",
      "Recorded 2 of 2 payments. No emails were sent.",
    ]);
    expect(listPayments(a.id)).toMatchObject([
      {
        amount: 100,
        payment_date: PAID_ON,
        method: "card",
        reference: a.pi,
        notes: "Paid via Stripe",
      },
    ]);
    expect(getInvoice(a.id)?.status).toBe("paid");
    expect(getInvoice(yen.id)).toMatchObject({ status: "paid", amount_paid: 5000 });
    expect(log(a.id)).toEqual([{ action: "payment_recorded", user_name: "System" }]);
    expect(mails).toEqual([]);

    expect(await command(true)).toEqual(["Every payment on Stripe's page is recorded here."]);
    expect(listPayments(a.id)).toHaveLength(1);
  });

  test("what does not fit is named and left alone", async () => {
    const hand = paidOnStripe(100);
    byHand(hand.id, 100);
    const part = paidOnStripe(100);
    byHand(part.id, 40);
    const voided = paidOnStripe(100);
    voidInvoice(voided.id);
    const trashed = paidOnStripe(100);
    deleteInvoice(trashed.id);
    const back = paidOnStripe(100, { charge: { amount_refunded: 2500 } });
    const twice = paidOnStripe(100);
    sessions.push({
      ...sessions.at(-1),
      id: "cs_again",
      payment_intent: { id: "pi_again", latest_charge: { created: PAID + 60 } },
    });

    const all = [hand, part, voided, trashed, back, twice];
    const before = all.slice(0, 5).map(({ id }) => getInvoice(id));
    const reasons = [
      `100.00 EUR  ${hand.number}  not recorded, nothing open, probably recorded by hand`,
      `100.00 EUR  ${part.number}  not recorded, less open than this: 60.00 EUR, probably recorded by hand`,
      `100.00 EUR  ${voided.number}  not recorded, the invoice is voided`,
      `100.00 EUR  ${trashed.number}  not recorded, the invoice is in the trash`,
      `100.00 EUR  ${back.number}  not recorded, money went back to the customer on Stripe`,
      `100.00 EUR  ${twice.number}  recorded`,
      `100.00 EUR  ${twice.number}  not recorded, nothing open`,
    ].map((line) => `${PAID_ON}  ${line}`);

    // The list says beforehand which of the two payments fits.
    const listed = await command();
    expect(listed[5]).toEndWith("open now: 100.00 EUR");
    expect(listed[6]).toEndWith("nothing open");
    expect(listed).toContain("7 payments on Stripe's page are not recorded here, 1 can be.");
    expect(await command(true)).toEqual([
      ...reasons,
      "",
      "Recorded 1 of 7 payments. No emails were sent.",
    ]);
    expect(all.slice(0, 5).map(({ id }) => getInvoice(id))).toEqual(before);
    expect(listPayments(twice.id).map((p) => p.reference)).toEqual([twice.pi]);
  });

  test("a late fee stays open and is named, the agreed discount is taken", async () => {
    const late = paidOnStripe(100, {
      paid: 98,
      invoice: { cash_discount_type: "percentage", cash_discount_value: 2, cash_discount_days: 14 },
      session: { metadata: { cash_discount: "2.00", save_card: "1" } },
    });
    getDb().run(
      `INSERT INTO invoice_items (id, invoice_id, description, unit_price, line_total, is_late_fee)
       VALUES ('fee', ?, 'Late fee', 5, 5, 1)`,
      [late.id],
    );
    getDb().run("UPDATE invoices SET total = 105, status = 'overdue' WHERE id = ?", [late.id]);

    expect((await command())[0]).toEndWith(
      "open now: 105.00 EUR, still open after it: 5.00 EUR, a late fee",
    );
    const lines = await command(true);
    expect(lines[0]).toEndWith("recorded, still open: 5.00 EUR, a late fee");
    expect(lines.at(-1)).toStartWith("1 customer wanted to save a card or bank account with it");
    expect(getInvoice(late.id)).toMatchObject({ amount_paid: 98, cash_discount_applied: 2 });
  });
});

test("a bank debit that hangs is recorded or taken off its invoice, as Stripe says", async () => {
  const debit = (state: string | null, days = 9) => {
    const { id, number } = paidOnStripe(80);
    const { payment_intent } = sessions.pop();
    markPaymentProcessing({
      reference: payment_intent.id,
      invoice_id: id,
      gateway: "stripe",
      method_type: "sepa_debit",
      amount: 80,
      currency: "EUR",
      source: "auto_bill",
    });
    getDb().run(
      "UPDATE processing_payments SET created_at = datetime('now', ?) WHERE reference = ?",
      [`-${days} days`, payment_intent.id],
    );
    getDb().run(
      `INSERT INTO auto_bill_attempts (id, invoice_id, attempt_no, status, gateway_reference)
       VALUES (?, ?, 1, 'processing', ?)`,
      [payment_intent.id, id, payment_intent.id],
    );
    if (state) {
      const amount_received = state === "succeeded" ? 8000 : 0;
      intents.push({ ...payment_intent, status: state, amount_received, currency: "eur" });
    }
    return { id, number };
  };
  const paid = debit("succeeded");
  const failed = debit("requires_payment_method");
  const slow = debit("processing");
  const unreadable = debit(null);
  debit("succeeded", 3);
  // One that somebody has marked as paid by hand meanwhile.
  const settled = debit("succeeded");
  byHand(settled.id, 80);

  const listed = await command();
  expect(listed.filter((line) => line.includes("bank debit")).map((l) => l.slice(12))).toEqual([
    `80.00 EUR  ${failed.number}  bank debit, failed on Stripe`,
    `80.00 EUR  ${slow.number}  bank debit, still processing on Stripe`,
    `80.00 EUR  ${unreadable.number}  bank debit, Stripe did not say how it ended`,
  ]);
  expect(listed.at(-1)).toEndWith("to record them and to take failed debits off their invoices.");
  expect(getProcessingPayment(failed.id)).not.toBeNull();

  await command(true);
  expect(listPayments(paid.id)).toMatchObject([
    { amount: 80, method: "direct_debit", payment_date: PAID_ON },
  ]);
  expect(listPayments(settled.id)).toHaveLength(1);
  expect(log(settled.id)).toEqual([{ action: "payment_unrecorded", user_name: "System" }]);
  for (const { id } of [paid, failed, settled]) expect(getProcessingPayment(id)).toBeNull();
  for (const { id } of [slow, unreadable]) expect(getProcessingPayment(id)).not.toBeNull();
  const status = getDb().query(
    "SELECT status, next_retry_at FROM auto_bill_attempts WHERE invoice_id = ?",
  );
  expect(status.get(paid.id)).toEqual({ status: "succeeded", next_retry_at: null });
  expect(status.get(failed.id)).toEqual({ status: "hard_failed", next_retry_at: null });
  expect(getInvoice(failed.id)?.status).toBe("sent");
  expect(mails).toEqual([]);
});

describe("the command", () => {
  function start(args: string[], env: Record<string, string>) {
    const made = Bun.spawnSync([process.execPath, "run", SCRIPT, ...args], {
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    return { code: made.exitCode, out: made.stdout.toString(), err: made.stderr.toString() };
  }
  const DATABASE_PATH = resolve(TEST_DB);

  test("says so without Stripe, without a database and with a word it does not know", () => {
    expect(start([], { DATABASE_PATH })).toEqual({
      code: 1,
      out: "",
      err: "Stripe is not set up here: STRIPE_SECRET_KEY is empty.\n",
    });
    const STRIPE_SECRET_KEY = "sk_test_stand_in";
    const nowhere = start([], { STRIPE_SECRET_KEY, DATABASE_PATH: "/nowhere/invoice.db" });
    expect(nowhere).toMatchObject({ code: 1, err: expect.stringContaining("no database at") });
    const typo = start(["--recrod"], { STRIPE_SECRET_KEY, DATABASE_PATH });
    expect(typo).toMatchObject({ code: 1, err: expect.stringContaining("Usage:") });
  });

  test("a key that may not read payments gets one sentence, without the key in it", async () => {
    const normal = stripeSays;
    for (const [status, words] of [
      [403, "This Stripe key may not read payments."],
      [401, "Stripe does not accept the key in STRIPE_SECRET_KEY."],
    ] as const) {
      stripeSays = async () => answer({ error: { message: "Your key rk_live_***abc" } }, status);
      try {
        const err = await command().catch((e) => e);
        expect(problem(err)).toStartWith(words);
        expect(problem(err)).not.toContain("rk_live");
      } finally {
        stripeSays = normal;
      }
    }
  });
});
