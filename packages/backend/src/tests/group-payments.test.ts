import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getPaymentExportRows } from "../services/accounting-export.service";
import { customerAccount } from "../services/customer-account";
import { discountsTaken } from "../services/discount-taken";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
  markSent,
  permanentlyDeleteInvoice,
  publishInvoice,
} from "../services/invoice.service";
import {
  deletePayment,
  listPayableInvoices,
  listPayments,
  listPaymentsWithGroup,
  recordGroupPayment,
  recordPayment,
} from "../services/payment.service";
import { buildInvoiceContext } from "../services/pdf.service";
import { addDays } from "../utils/cash-discount";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

// One payment (a check, a transfer) that covers several invoices of one customer.

const TEST_DB = "./data/test-group-payments.db";
let adminToken = "";
let customerId: string;
let otherCustomerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "grouppaymentstestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  const login = await createApp().request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "grouppaymentstestpass" }),
  });
  adminToken = ((await login.json()) as { data: { token: string } }).data.token;
  customerId = crypto.randomBytes(16).toString("hex");
  otherCustomerId = crypto.randomBytes(16).toString("hex");
  const db = getDb();
  db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Check Writer"]);
  db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [otherCustomerId, "Someone Else"]);
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function sentInvoice(owner: string, amount: number, currency = "USD"): string {
  const inv = createInvoice({
    customer_id: owner,
    issue_date: "2026-01-10",
    currency,
    items: [{ description: "Work", quantity: 1, unit_price: amount }],
  });
  finaliseForSending(inv.id);
  return inv.id;
}

const pay = (allocations: { invoice_id: string; amount: number }[], extra = {}) =>
  recordGroupPayment({
    payment_date: "2026-01-20",
    method: "check",
    reference: "1042",
    allocations,
    ...extra,
  });

describe("recordGroupPayment", () => {
  test("pays several invoices in full with one reference", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 250.5);
    const result = pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 250.5 },
    ]);
    expect(result.success).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
    expect(getInvoice(b)?.status).toBe("paid");
    const [pa] = listPaymentsWithGroup(a);
    expect(pa.reference).toBe("1042");
    expect(pa.payment_group_id).toBeTruthy();
    expect(pa.group_total).toBe(350.5);
    expect(pa.group_invoices.map((m) => m.id)).toEqual([b]);
  });

  test("a partial amount leaves that invoice partly paid", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    expect(
      pay([
        { invoice_id: a, amount: 100 },
        { invoice_id: b, amount: 40 },
      ]).success,
    ).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
    expect(getInvoice(b)?.status).toBe("partially_paid");
    expect(getInvoice(b)?.amount_paid).toBe(40);
  });

  test("an invoice already part paid can take the rest", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    recordPayment(a, { amount: 30, payment_date: "2026-01-15" });
    expect(
      pay([
        { invoice_id: a, amount: 70 },
        { invoice_id: b, amount: 100 },
      ]).success,
    ).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
  });

  test("refuses invoices of different customers and saves nothing", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(otherCustomerId, 100);
    const result = pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100 },
    ]);
    expect(result.success).toBe(false);
    expect(listPayments(a)).toHaveLength(0);
    expect(getInvoice(a)?.status).toBe("sent");
  });

  test("refuses invoices in different currencies and saves nothing", () => {
    const usd = sentInvoice(customerId, 100);
    const eur = sentInvoice(customerId, 100, "EUR");
    const result = pay([
      { invoice_id: usd, amount: 100 },
      { invoice_id: eur, amount: 100 },
    ]);
    expect(result.success).toBe(false);
    expect(listPayments(usd)).toHaveLength(0);
    expect(listPayments(eur)).toHaveLength(0);
    expect(getInvoice(usd)?.status).toBe("sent");
  });

  test("a credit note lowers what an invoice can take", () => {
    const a = sentInvoice(customerId, 1000);
    const credit = createCreditNote(a, {
      items: [{ item_id: getInvoice(a)?.items[0].id as string, quantity: 0.6 }],
    });
    if (!credit.success) throw new Error(credit.error);
    markSent(credit.data.id);
    expect(listPayableInvoices(customerId).find((i) => i.id === a)?.balance).toBe(400);
    expect(pay([{ invoice_id: a, amount: 1000 }]).success).toBe(false);
    expect(listPayableInvoices(customerId).find((i) => i.id === a)?.balance).toBe(400);
    expect(pay([{ invoice_id: a, amount: 400 }]).success).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
  });

  test("an invoice that is credited in full is not listed", () => {
    const a = sentInvoice(customerId, 100);
    const credit = createCreditNote(a);
    if (!credit.success) throw new Error(credit.error);
    markSent(credit.data.id);
    expect(listPayableInvoices(customerId).some((i) => i.id === a)).toBe(false);
  });

  test("the list can be limited to one currency", () => {
    const usd = sentInvoice(customerId, 10);
    const eur = sentInvoice(customerId, 10, "EUR");
    const ids = (c?: string) => listPayableInvoices(customerId, c).map((i) => i.id);
    expect(ids("EUR")).toContain(eur);
    expect(ids("EUR")).not.toContain(usd);
    expect(ids()).toEqual(expect.arrayContaining([usd, eur]));
  });

  test("refuses more than an invoice's balance, saving nothing", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    const result = pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100.01 },
    ]);
    expect(result.success).toBe(false);
    expect(listPayments(a)).toHaveLength(0);
    expect(getInvoice(a)?.status).toBe("sent");
  });

  test("refuses a paid invoice, a draft, an empty list, a repeat and a zero amount", () => {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100 },
    ]);
    const c = sentInvoice(customerId, 100);
    expect(
      pay([
        { invoice_id: a, amount: 1 },
        { invoice_id: c, amount: 1 },
      ]).success,
    ).toBe(false);
    const draftId = createInvoice({
      customer_id: customerId,
      issue_date: "2026-01-10",
      currency: "USD",
      items: [{ description: "Work", quantity: 1, unit_price: 5 }],
    }).id;
    expect(
      pay([
        { invoice_id: draftId, amount: 1 },
        { invoice_id: c, amount: 1 },
      ]).success,
    ).toBe(false);
    expect(pay([]).success).toBe(false);
    expect(
      pay([
        { invoice_id: c, amount: 1 },
        { invoice_id: c, amount: 1 },
      ]).success,
    ).toBe(false);
    const d = sentInvoice(customerId, 100);
    expect(
      pay([
        { invoice_id: c, amount: 0 },
        { invoice_id: d, amount: 1 },
      ]).success,
    ).toBe(false);
  });
});

describe("a single invoice", () => {
  test("is an ordinary payment, with no group", () => {
    const a = sentInvoice(customerId, 80);
    expect(pay([{ invoice_id: a, amount: 80 }]).success).toBe(true);
    expect(getInvoice(a)?.status).toBe("paid");
    expect(listPayments(a)[0].payment_group_id).toBeNull();
  });
});

describe("deleting a grouped payment", () => {
  function groupOfTwo() {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 100);
    pay([
      { invoice_id: a, amount: 100 },
      { invoice_id: b, amount: 100 },
    ]);
    return { a, b };
  }

  test("deleting any row of a combined payment removes it from every invoice", () => {
    const { a, b } = groupOfTwo();
    deletePayment(a, listPayments(a)[0].id);
    expect(getInvoice(a)?.status).toBe("sent");
    expect(getInvoice(b)?.status).toBe("sent");
    expect(listPayments(b)).toHaveLength(0);
  });
});

const call = (method: string, path: string, body?: unknown) =>
  createApp().request(path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("activity log", () => {
  const entries = (invoiceId: string) =>
    getDb()
      .query(
        "SELECT action, user_name, metadata FROM activity_log WHERE resource_id = ? AND action LIKE 'payment_%' ORDER BY rowid",
      )
      .all(invoiceId) as { action: string; user_name: string | null; metadata: string }[];

  test("recording and deleting a payment are logged with who did it", async () => {
    const a = sentInvoice(customerId, 60);
    const rec = await call("POST", `/api/v1/invoices/${a}/payments`, {
      amount: 60,
      payment_date: "2026-01-20",
    });
    expect(rec.status).toBe(201);
    const id = ((await rec.json()) as { data: { id: string } }).data.id;
    const del = await call("DELETE", `/api/v1/invoices/${a}/payments/${id}`);
    expect(del.status).toBe(200);
    const rows = entries(a);
    expect(rows.map((r) => r.action)).toEqual(["payment_recorded", "payment_deleted"]);
    expect(rows[1].user_name).toBe("admin");
    expect(JSON.parse(rows[1].metadata).amount).toBe(60);
  });

  test("deleting a whole combined payment logs it on every invoice", async () => {
    const a = sentInvoice(customerId, 50);
    const b = sentInvoice(customerId, 70);
    const made = await call("POST", "/api/v1/invoices/group-payments", {
      payment_date: "2026-01-20",
      allocations: [
        { invoice_id: a, amount: 50 },
        { invoice_id: b, amount: 70 },
      ],
    });
    expect(made.status).toBe(201);
    const pid = listPayments(a)[0].id;
    await call("DELETE", `/api/v1/invoices/${a}/payments/${pid}`);
    for (const inv of [a, b]) {
      const actions = entries(inv).map((r) => r.action);
      expect(actions).toEqual(["payment_recorded", "payment_deleted"]);
    }
    expect(JSON.parse(entries(b)[1].metadata).covers_invoices).toBe(2);
  });
});

describe("with an early-payment discount", () => {
  const TODAY = todayIso();
  const UNTIL = addDays(TODAY, 10);

  /** 100.00, or 98.00 within ten days. */
  function offering(): string {
    const invoice = createInvoice({
      customer_id: customerId,
      issue_date: TODAY,
      currency: "USD",
      cash_discount_type: "percentage",
      cash_discount_value: 2,
      cash_discount_days: 10,
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    finaliseForSending(invoice.id);
    return invoice.id;
  }
  const twoAt98 = (a: string, b: string, payment_date: string) =>
    pay(
      [
        { invoice_id: a, amount: 98 },
        { invoice_id: b, amount: 98 },
      ],
      { payment_date },
    );

  test("the list says what settles each invoice, and until when", () => {
    const a = offering();
    const plain = sentInvoice(customerId, 100);
    const list = listPayableInvoices(customerId);
    expect(list.find((i) => i.id === a)).toMatchObject({
      balance: 100,
      reduced: 98,
      reduced_until: UNTIL,
    });
    expect(list.find((i) => i.id === plain)).toMatchObject({ reduced: null, reduced_until: null });
  });

  test("shares of the reduced amounts settle the invoices on the last day", () => {
    const [a, b] = [offering(), offering()];
    const result = twoAt98(a, b, UNTIL);
    expect(result.success && result.data.settled).toEqual([a, b]);
    for (const id of [a, b]) {
      expect(getInvoice(id)).toMatchObject({ status: "paid", cash_discount_applied: 2 });
    }
  });

  test("a day later they are part payments", () => {
    const [a, b] = [offering(), offering()];
    expect(twoAt98(a, b, addDays(UNTIL, 1)).success).toBe(true);
    for (const id of [a, b]) {
      expect(getInvoice(id)).toMatchObject({ status: "partially_paid", cash_discount_applied: 0 });
    }
  });

  test("deleting the payment takes the discount off every invoice", () => {
    const [a, b] = [offering(), offering()];
    twoAt98(a, b, TODAY);
    deletePayment(b, listPayments(b)[0].id);
    for (const id of [a, b]) {
      expect(getInvoice(id)).toMatchObject({
        status: "sent",
        amount_paid: 0,
        cash_discount_applied: 0,
      });
    }
  });

  test("each share has its own discount, in the tax figures and on the customer's account", () => {
    const [a, b] = [offering(), offering()];
    const plain = sentInvoice(customerId, 40);
    pay(
      [
        { invoice_id: a, amount: 98 },
        { invoice_id: b, amount: 50 },
        { invoice_id: plain, amount: 40 },
      ],
      { payment_date: UNTIL },
    );
    expect([a, b, plain].map((id) => listPayments(id)[0].cash_discount)).toEqual([2, 0, 0]);
    const number = (id: string) => getInvoice(id)!.invoice_number;
    const mine = [a, b, plain].map(number);
    expect(
      discountsTaken({ date_from: UNTIL, date_to: UNTIL })
        .filter((d) => mine.includes(d.invoice_number))
        .map((d) => [d.invoice_number, d.amount]),
    ).toEqual([[number(a), 2]]);
    const account = customerAccount(customerId)
      .filter((entry) => entry.date === UNTIL && mine.includes(entry.number))
      .map((entry) => [entry.kind, entry.number, entry.change]);
    expect(account).toEqual([
      ["payment", number(a), -98],
      ["early_payment_discount", number(a), -2],
      ["payment", number(b), -50],
      ["payment", number(plain), -40],
    ]);
  });
});

describe("what the rest of the app makes of it", () => {
  function groupOfTwo() {
    const a = sentInvoice(customerId, 100);
    const b = sentInvoice(customerId, 60);
    pay(
      [
        { invoice_id: a, amount: 100 },
        { invoice_id: b, amount: 60 },
      ],
      { payment_date: "2026-03-03" },
    );
    return { a, b };
  }

  test("the accounting files have a row per invoice that adds up to the payment", () => {
    const { a, b } = groupOfTwo();
    const numbers = [a, b].map((id) => getInvoice(id)!.invoice_number);
    const rows = getPaymentExportRows({ date_from: "2026-03-03", date_to: "2026-03-03" }).filter(
      (row) => numbers.includes(row.invoice_number),
    );
    expect(rows.map((row) => [row.invoice_number, row.amount, row.reference])).toEqual([
      [numbers[0], 100, "1042"],
      [numbers[1], 60, "1042"],
    ]);
  });

  test("the customer's copy of an invoice does not name the others", async () => {
    const { a, b } = groupOfTwo();
    const other = getInvoice(b)!.invoice_number;
    expect(JSON.stringify(buildInvoiceContext(a))).not.toContain(other);
    publishInvoice(a);
    const token = getInvoice(a)!.share_token;
    const link = await createApp().request(`/api/v1/public/invoices/${token}`);
    expect(link.status).toBe(200);
    expect(await link.text()).not.toContain(other);
  });

  test("it stays while one of its invoices is in the trash", async () => {
    const { a, b } = groupOfTwo();
    getDb().run("UPDATE invoices SET deleted_at = datetime('now') WHERE id = ?", [b]);
    const path = `/api/v1/invoices/${a}/payments/${listPayments(a)[0].id}`;
    const refused = await call("DELETE", path);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: "PAYMENT_IN_TRASH",
      data: { invoice_number: getInvoice(b)?.invoice_number ?? expect.any(String) },
    });
    expect([listPayments(a).length, listPayments(b).length]).toEqual([1, 1]);
    getDb().run("UPDATE invoices SET deleted_at = NULL WHERE id = ?", [b]);
    expect((await call("DELETE", path)).status).toBe(200);
    expect([listPayments(a).length, listPayments(b).length]).toEqual([0, 0]);
  });

  test("with the other invoice deleted for good it is an ordinary payment", () => {
    const { a, b } = groupOfTwo();
    getDb().run("UPDATE invoices SET deleted_at = datetime('now') WHERE id = ?", [b]);
    expect(permanentlyDeleteInvoice(b).success).toBe(true);
    expect(listPaymentsWithGroup(a)).toMatchObject([{ group_total: 100, group_invoices: [] }]);
    expect(getInvoice(a)?.status).toBe("paid");
  });
});

describe("the confirmation email", () => {
  const record = (ids: string[], send_confirmation?: boolean) =>
    call("POST", "/api/v1/invoices/group-payments", {
      payment_date: "2026-01-20",
      allocations: ids.map((invoice_id) => ({ invoice_id, amount: 50 })),
      send_confirmation,
    });
  const confirmations = (ids: string[]) =>
    ids.map(
      (id) =>
        getDb()
          .query(
            `SELECT COUNT(*) AS n FROM payment_confirmations
             WHERE payment_id IN (SELECT id FROM payments WHERE invoice_id = ?)`,
          )
          .get(id) as { n: number },
    );

  test("goes out for each invoice when asked for, and not when declined", async () => {
    // Email is not set up here, so a confirmation that was asked for is kept as failed.
    const asked = [sentInvoice(customerId, 50), sentInvoice(customerId, 50)];
    expect((await record(asked, true)).status).toBe(201);
    const declined = [sentInvoice(customerId, 50), sentInvoice(customerId, 50)];
    expect((await record(declined, false)).status).toBe(201);
    await Bun.sleep(50);
    expect(confirmations(asked)).toEqual([{ n: 1 }, { n: 1 }]);
    expect(confirmations(declined)).toEqual([{ n: 0 }, { n: 0 }]);
  });
});
