// Several ticked expenses are billed in one go: one draft per customer and
// currency, and either all of them or none.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createExpense, getExpense, rebillExpense } from "../services/expense.service";
import { getInvoice } from "../services/invoice.service";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-expenses-rebill.db";
let app: Hono;
let token: string;
let acme: string;
let beta: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "expensesrebillpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "expensesrebillpass" }),
  });
  token = ((await res.json()) as any).data.token;
  acme = createCustomer({ name: "Acme Rebill" }).id;
  beta = createCustomer({ name: "Beta Rebill" }).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function billable(data: Record<string, unknown>) {
  return createExpense({
    vendor: "Host",
    description: "Hosting",
    expense_date: "2026-03-01",
    amount: 30,
    currency: "USD",
    customer_id: acme,
    is_billable: 1,
    ...data,
  }).id;
}

async function rebill(ids: unknown, bearer = token) {
  const res = await app.request("/api/v1/expenses/rebill", {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const invoiceCount = () =>
  (getDb().query("SELECT COUNT(*) AS n FROM invoices").get() as { n: number }).n;
const billedOn = (id: string) => getExpense(id)!.billed_invoice_id;

describe("POST /expenses/rebill", () => {
  test("makes one draft per customer and currency, oldest line first", async () => {
    // Ticked in another order than the expenses' dates.
    const april = billable({ description: "April", expense_date: "2026-04-01", amount: 40 });
    const euro = billable({ description: "Euro", currency: "EUR", amount: 20 });
    const trip = billable({
      vendor: null,
      description: "Trip",
      expense_date: "2026-02-01",
      amount: undefined,
      distance: 120,
      distance_unit: "km",
      distance_rate: 0.3,
    });
    const other = billable({ description: "Other", customer_id: beta, amount: 15 });
    const march = billable({ description: "March" });

    const before = invoiceCount();
    const { status, body } = await rebill([april, euro, trip, other, march, april]);
    expect(status).toBe(200);
    expect(invoiceCount()).toBe(before + 3);
    expect(body.data.invoice_ids).toHaveLength(3);

    const drafts = body.data.invoice_ids.map((id: string) => {
      const invoice = getInvoice(id)!;
      return {
        customer: invoice.customer_id,
        currency: invoice.currency,
        status: invoice.status,
        issued: invoice.issue_date,
        lines: invoice.items.map((i) => [i.description, i.quantity, i.unit_price, i.unit]),
      };
    });
    const draft = { status: "draft", issued: todayIso() };
    // In the order of each draft's oldest expense.
    expect(drafts).toEqual([
      {
        ...draft,
        customer: acme,
        currency: "USD",
        lines: [
          ["Trip", 120, 0.3, "distance_km"],
          ["Host: March", 1, 30, expect.any(String)],
          ["Host: April", 1, 40, expect.any(String)],
        ],
      },
      {
        ...draft,
        customer: acme,
        currency: "EUR",
        lines: [["Host: Euro", 1, 20, expect.any(String)]],
      },
      {
        ...draft,
        customer: beta,
        currency: "USD",
        lines: [["Host: Other", 1, 15, expect.any(String)]],
      },
    ]);

    // Each expense links to the draft its line is on.
    const [usd, eur, betas] = body.data.invoice_ids;
    expect([trip, march, april, euro, other].map(billedOn)).toEqual([usd, usd, usd, eur, betas]);
    const logged = getDb()
      .query("SELECT resource_id FROM activity_log WHERE action = 'rebilled'")
      .all() as { resource_id: string }[];
    expect(logged.map((l) => l.resource_id).sort()).toEqual(
      [trip, march, april, euro, other].sort(),
    );
  });

  test("makes the same line as the button for one expense", async () => {
    const tax = (getDb().query("SELECT id FROM tax_definitions LIMIT 1").get() as { id: string })
      .id;
    const one = billable({ tax_id: tax });
    const several = billable({ tax_id: tax });
    const line = (invoiceId: string) => {
      const {
        id: _id,
        invoice_id: _invoice,
        created_at: _at,
        ...rest
      } = getInvoice(invoiceId)!.items[0]! as unknown as Record<string, unknown>;
      return rest;
    };
    const single = rebillExpense(one).invoice_id!;
    const { body } = await rebill([several]);
    expect(line(body.data.invoice_ids[0])).toEqual(line(single));
  });

  const refusals = [
    ["already_billed", 409, "Expense already re-billed"],
    ["not_billable", 409, "Expense is not billable"],
    ["no_customer", 409, "Expense has no linked customer"],
  ] as const;
  for (const [reason, code, message] of refusals) {
    test(`bills nothing when one is refused as ${reason}, and names it`, async () => {
      const fine = billable({ expense_date: "2026-01-01" });
      const alsoFine = billable({ customer_id: beta });
      const bad = billable({ vendor: "Bad", expense_date: "2026-05-02", amount: 12 });
      if (reason === "already_billed") expect(rebillExpense(bad).success).toBe(true);
      if (reason === "not_billable") {
        getDb().run("UPDATE expenses SET is_billable = 0 WHERE id = ?", [bad]);
      }
      if (reason === "no_customer") {
        getDb().run("UPDATE expenses SET customer_id = NULL WHERE id = ?", [bad]);
      }

      const before = invoiceCount();
      const { status, body } = await rebill([fine, bad, alsoFine]);
      expect(status).toBe(code);
      expect(body.code).toBe("REBILL_REFUSED");
      expect(body.error).toStartWith(`${message}: Bad: Hosting, 2026-05-02, 12 USD`);
      expect(body.data).toMatchObject({ reason, id: bad, name: "Bad: Hosting" });
      expect(invoiceCount()).toBe(before);
      expect([billedOn(fine), billedOn(alsoFine)]).toEqual([null, null]);
    });
  }

  test("bills nothing when one is gone", async () => {
    const fine = billable({});
    const before = invoiceCount();
    const { status, body } = await rebill([fine, "gone"]);
    expect(status).toBe(404);
    expect(body.data).toEqual({ reason: "not_found", id: "gone" });
    expect(invoiceCount()).toBe(before);
    expect(billedOn(fine)).toBeNull();
  });

  test("needs a list of ids", async () => {
    for (const ids of [[], undefined, "abc", [""]]) {
      expect((await rebill(ids)).status).toBe(400);
    }
  });

  test("needs the permissions that the button for one expense needs", async () => {
    const grants = [
      { user: "biller", may: ["expenses update", "invoices create"], status: 200 },
      { user: "no-invoices", may: ["expenses update", "expenses delete"], status: 403 },
      { user: "no-expenses", may: ["invoices create"], status: 403 },
    ];
    const db = getDb();
    for (const { user, may, status } of grants) {
      db.run(
        "INSERT INTO users (id, username, email, password_hash, is_admin, is_active, role) VALUES (?, ?, ?, 'x', 0, 1, NULL)",
        [user, user, `${user}@example.com`],
      );
      for (const grant of may) {
        const [resource, action] = grant.split(" ");
        db.run("INSERT INTO user_permissions (id, user_id, resource, action) VALUES (?, ?, ?, ?)", [
          `${user} ${grant}`,
          user,
          resource!,
          action!,
        ]);
      }
      const bearer = await signToken({ sub: user, username: user, is_admin: false });
      const expense = billable({});
      expect({ user, status: (await rebill([expense], bearer)).status }).toEqual({ user, status });
      expect(billedOn(expense) === null).toBe(status !== 200);
    }
  });
});
