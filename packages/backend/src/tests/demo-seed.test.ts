import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed, seedDemoData, seedDemoDataIfEmpty } from "../database/seed";
import "../plugins"; // registers official plugins so their migrations exist
import { listTransactions } from "../plugins/camt-import/transactions";
import { runPluginMigrations } from "../plugins/runner";
import { isPluginEnabled } from "../plugins/settings";
import { getQuote, listQuotes } from "../services/quote.service";
import { advanceDate } from "../services/recurring.service";
import { listRecurringExpenses } from "../services/recurring-expense.service";
import { resetDemoData } from "../services/scheduler";
import { getAllSettings, updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-demo-seed.db";

function removeDb(): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

/** Re-read the env with DEMO_MODE set as given. */
function setDemoMode(on: boolean): void {
  if (on) process.env.DEMO_MODE = "true";
  else delete process.env.DEMO_MODE;
  resetEnvCache();
}

/** Boot a brand-new database the way the standalone entry point does. */
async function bootFresh(demo: boolean): Promise<void> {
  closeDatabase();
  removeDb();
  setDemoMode(demo);
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
}

function counts(): { customers: number; products: number; invoices: number } {
  const db = getDb();
  const rowCount = (table: string) =>
    (db.query(`SELECT COUNT(*) as count FROM ${table}`).get() as { count: number }).count;
  return {
    customers: rowCount("customers"),
    products: rowCount("products"),
    invoices: rowCount("invoices"),
  };
}

beforeAll(() => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "demoseedtestpass";
});

afterAll(() => {
  delete process.env.DEMO_MODE;
  delete process.env.ADMIN_USER;
  delete process.env.ADMIN_PASS;
  resetEnvCache();
  closeDatabase();
  removeDb();
});

describe("seed() company profile", () => {
  test("leaves the stock placeholder profile alone on a self-hosted install", async () => {
    await bootFresh(false);
    const settings = getAllSettings();
    // An unconfigured install must still get the first-run wizard.
    expect(settings.onboarding_completed).toBeUndefined();
    expect(settings.company_name).toBe("My Company");
    expect(settings.company_address).toBe("");
    expect(settings.company_country).toBe("");
  });

  test("marks onboarding complete and fills in the demo company when DEMO_MODE is on", async () => {
    await bootFresh(true);
    const settings = getAllSettings();
    // Without this the demo's first screen is the setup wizard.
    expect(settings.onboarding_completed).toBe("true");
    expect(settings.company_name).not.toBe("My Company");
    for (const key of [
      "company_name",
      "company_email",
      "company_phone",
      "company_street",
      "company_postal_code",
      "company_city",
      "company_tax_id",
    ]) {
      expect(settings[key]).toBeTruthy();
    }
    // Documents print the address fields, not typed text.
    expect(settings.company_address).toBe("");
    expect(settings.company_country).toBe("US");
    // The demo invoices are USD, so the profile must not drift from them.
    expect(settings.currency).toBe("USD");
    expect(settings.base_currency).toBe("USD");
    expect(settings.locale).toBe("en-US");
  });

  test("keeps the generic 'No Tax' definition for the US demo company", async () => {
    await bootFresh(true);
    const rows = getDb().query("SELECT name FROM tax_definitions").all() as { name: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("No Tax");
  });

  test("restores the demo profile on the next boot after a visitor edits it", async () => {
    await bootFresh(true);
    updateSettings({ company_name: "Visitor Renamed Co", onboarding_completed: "false" });
    expect(getAllSettings().company_name).toBe("Visitor Renamed Co");

    await seed(); // restart, same database
    const settings = getAllSettings();
    expect(settings.company_name).toBe("Northwind Studio");
    expect(settings.onboarding_completed).toBe("true");
  });

  test("upgrades a database first seeded before DEMO_MODE was switched on", async () => {
    await bootFresh(false);
    expect(getAllSettings().company_name).toBe("My Company");

    setDemoMode(true);
    await seed();
    const settings = getAllSettings();
    expect(settings.onboarding_completed).toBe("true");
    expect(settings.company_name).toBe("Northwind Studio");
  });
});

describe("seedDemoDataIfEmpty()", () => {
  test("populates an empty demo database at boot", async () => {
    await bootFresh(true);
    expect(counts()).toEqual({ customers: 0, products: 0, invoices: 0 });

    expect(seedDemoDataIfEmpty()).toBe(true);
    const after = counts();
    expect(after.customers).toBe(10);
    expect(after.products).toBe(11);
    // 12 months of history so the revenue chart has something to draw.
    expect(after.invoices).toBeGreaterThanOrEqual(40);
  });

  test("does nothing on a second boot so a restart cannot duplicate the dataset", async () => {
    await bootFresh(true);
    expect(seedDemoDataIfEmpty()).toBe(true);
    const after = counts();

    expect(seedDemoDataIfEmpty()).toBe(false);
    expect(counts()).toEqual(after);
  });

  test("does nothing when only customers exist", async () => {
    await bootFresh(true);
    getDb().run("INSERT INTO customers (id, name) VALUES ('cust-1', 'Real Customer')");

    expect(seedDemoDataIfEmpty()).toBe(false);
    expect(counts()).toEqual({ customers: 1, products: 0, invoices: 0 });
  });

  test("does nothing on a self-hosted install, even with an empty database", async () => {
    await bootFresh(false);
    expect(seedDemoDataIfEmpty()).toBe(false);
    expect(counts()).toEqual({ customers: 0, products: 0, invoices: 0 });
  });
});

describe("demo time tracking seed", () => {
  test("demo seed creates time tracking data", async () => {
    await bootFresh(true);
    expect(seedDemoDataIfEmpty()).toBe(true);
    const db = getDb();
    const projects = (
      db.query("SELECT COUNT(*) as count FROM tt_projects").get() as { count: number }
    ).count;
    const entries = (
      db.query("SELECT COUNT(*) as count FROM tt_time_entries").get() as { count: number }
    ).count;
    const running = (
      db.query("SELECT COUNT(*) as count FROM tt_time_entries WHERE ended_at IS NULL").get() as {
        count: number;
      }
    ).count;
    expect(projects).toBeGreaterThanOrEqual(2);
    expect(entries).toBeGreaterThanOrEqual(15);
    expect(running).toBe(0);
  });
});

describe("what only the public demo shows", () => {
  const n = (sql: string) => (getDb().query(sql).get() as { n: number }).n;

  test("a quote with options, a field, a repeating expense, a trip and a bank file", async () => {
    await bootFresh(true);
    expect(seedDemoDataIfEmpty()).toBe(true);

    const acme = listQuotes({ page: 1, limit: 100 }).items.find(
      (q) => q.customer_name === "Acme Corp" && q.status === "sent",
    )!;
    const quote = getQuote(acme.id)!;
    expect(quote.items.map((item) => item.kind)).toEqual([
      "heading",
      "item",
      "subtotal",
      "heading",
      "item",
      "subtotal",
      "heading",
      "item",
      "item",
    ]);
    const options = quote.items.filter((item) => item.is_optional);
    expect(options).toHaveLength(2);
    const fixed = quote.items.filter((item) => !item.is_optional);
    expect(quote.total).toBe(fixed.reduce((sum, i) => sum + i.quantity * i.unit_price, 0));
    expect(quote.notes).toContain("**What is included**");
    expect(quote.share_token).toBeTruthy();

    const { custom_values } = getDb()
      .query(
        `SELECT i.custom_values FROM invoices i JOIN invoice_comments c ON c.invoice_id = i.id
         WHERE c.body LIKE '%PO-2026-118%' AND c.author_type = 'customer'`,
      )
      .get() as { custom_values: string };
    expect(custom_values).toContain("PO-2026-118");

    const [rent, ...others] = listRecurringExpenses();
    expect(others).toHaveLength(0);
    expect(rent).toMatchObject({ description: "Studio rent", frequency: "monthly" });
    expect(rent.next_run_date > new Date().toISOString().slice(0, 10)).toBe(true);
    expect(
      getDb()
        .query("SELECT distance_unit, distance_rate, amount FROM expenses WHERE distance = 64")
        .get(),
    ).toEqual({ distance_unit: "mi", distance_rate: 0.725, amount: 46.4 });

    expect(isPluginEnabled("camt-import")).toBe(true);
    const bank = listTransactions({ page: 1, limit: 100 });
    expect(bank.open).toEqual({ in: 3, out: 3 });
    const reasons = bank.items
      .filter((b) => b.amount > 0)
      .map((b) => [b.name, b.suggestion?.reason ?? null]);
    expect(Object.fromEntries(reasons)).toEqual({
      "TechStart Inc": "customer",
      "Tokyo Digital Co": "number",
      "Acme Corp": null,
    });

    expect(
      n("SELECT COUNT(*) AS n FROM customers WHERE created_at > datetime('now', '-1 day')"),
    ).toBe(0);
    expect(
      n(`SELECT COUNT(*) AS n FROM customers c WHERE EXISTS (
           SELECT 1 FROM invoices i WHERE i.customer_id = c.id AND i.issue_date < c.created_at)`),
    ).toBe(0);
  });

  test("the sample data of a normal installation has none of it", async () => {
    await bootFresh(false);
    const before = getAllSettings();
    seedDemoData();
    for (const table of ["custom_fields", "recurring_expenses", "bank_transactions"]) {
      expect([table, n(`SELECT COUNT(*) AS n FROM ${table}`)]).toEqual([table, 0]);
    }
    expect(n("SELECT COUNT(*) AS n FROM quote_items WHERE kind != 'item' OR is_optional = 1")).toBe(
      0,
    );
    expect(n("SELECT COUNT(*) AS n FROM expenses WHERE distance IS NOT NULL")).toBe(0);
    expect(getAllSettings()).toEqual(before);
  });

  test("the reset gives the same data every time", async () => {
    await bootFresh(true);
    seedDemoDataIfEmpty();
    const tables = [
      "customers",
      "invoices",
      "quotes",
      "expenses",
      "custom_fields",
      "bank_transactions",
    ];
    const rows = () => tables.map((table) => n(`SELECT COUNT(*) AS n FROM ${table}`));
    const first = rows();
    for (let i = 0; i < 2; i++) {
      await resetDemoData();
      expect(rows()).toEqual(first);
    }
  });
});

describe("demo dataset coverage", () => {
  test("a visitor can save every sample customer as it is", async () => {
    await bootFresh(true);
    seedDemoDataIfEmpty();
    const app = createApp();
    const api = (method: string, path: string, body?: unknown, token = "") =>
      app.request(`/api/v1${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: body ? JSON.stringify(body) : undefined,
      });
    const login = await api("POST", "/auth/login", {
      username: "admin",
      password: "demoseedtestpass",
    });
    const { token } = ((await login.json()) as { data: { token: string } }).data;
    const ids = getDb().query("SELECT id, name FROM customers").all() as {
      id: string;
      name: string;
    }[];
    for (const { id, name } of ids) {
      const { data } = (await (await api("GET", `/customers/${id}`, undefined, token)).json()) as {
        data: unknown;
      };
      const saved = await api("PUT", `/customers/${id}`, data, token);
      expect({ name, status: saved.status }).toEqual({ name, status: 200 });
    }
  });

  test("puts something on every screen", async () => {
    await bootFresh(true);
    expect(seedDemoDataIfEmpty()).toBe(true);
    const db = getDb();
    const one = (sql: string) => (db.query(sql).get() as { n: number }).n;

    const statuses = (
      db.query("SELECT DISTINCT status FROM invoices WHERE type = 'invoice'").all() as {
        status: string;
      }[]
    ).map((r) => r.status);
    for (const s of ["draft", "sent", "paid", "partially_paid", "overdue", "voided", "complete"]) {
      expect(statuses).toContain(s);
    }
    const quoteStatuses = (
      db.query("SELECT DISTINCT status FROM quotes").all() as { status: string }[]
    ).map((r) => r.status);
    for (const s of ["draft", "sent", "accepted", "rejected", "expired", "converted"]) {
      expect(quoteStatuses).toContain(s);
    }

    expect(one("SELECT COUNT(*) AS n FROM invoices WHERE type = 'credit_note'")).toBe(1);
    expect(one("SELECT COUNT(*) AS n FROM quote_instalments")).toBe(2);
    expect(one("SELECT COUNT(*) AS n FROM invoices WHERE cash_discount_applied > 0")).toBe(1);
    // One payment that covers two invoices, on one day.
    expect(
      db
        .query(
          `SELECT COUNT(*) AS rows, COUNT(DISTINCT payment_group_id || payment_date) AS payments
           FROM payments WHERE payment_group_id IS NOT NULL`,
        )
        .get(),
    ).toEqual({ rows: 2, payments: 1 });
    expect(one("SELECT COUNT(DISTINCT currency) AS n FROM invoices")).toBe(4);
    expect(one("SELECT COUNT(*) AS n FROM recurring_invoices")).toBe(4);
    // With a frequency the scheduler doesn't know, the next run never moves and
    // every pass bills the customer again.
    const schedules = db
      .query("SELECT frequency, interval_value, next_run_date FROM recurring_invoices")
      .all() as { frequency: string; interval_value: number; next_run_date: string }[];
    for (const s of schedules) {
      expect(advanceDate(s.next_run_date, s.frequency, s.interval_value) > s.next_run_date).toBe(
        true,
      );
    }
    expect(one("SELECT COUNT(DISTINCT view_condition) AS n FROM reminder_rules")).toBe(3);
    expect(one("SELECT COUNT(*) AS n FROM reminder_log")).toBeGreaterThan(0);
    expect(one("SELECT COUNT(*) AS n FROM expenses")).toBeGreaterThanOrEqual(15);
    expect(one("SELECT COUNT(*) AS n FROM expense_receipts")).toBeGreaterThan(0);
    // One file for the customer, where all three places show it: an open
    // invoice with a share link, of a customer with a portal.
    expect(
      one(
        `SELECT COUNT(*) AS n FROM document_attachments a
           JOIN invoices i ON i.id = a.document_id
           JOIN customers c ON c.id = i.customer_id
         WHERE a.for_customer = 1 AND i.status = 'sent' AND i.is_published = 1
           AND c.portal_enabled = 1`,
      ),
    ).toBe(1);
    expect(one("SELECT COUNT(*) AS n FROM document_attachments")).toBe(1);
    expect(one("SELECT COUNT(*) AS n FROM item_tags")).toBeGreaterThan(0);
    expect(one("SELECT COUNT(*) AS n FROM invoice_comments")).toBe(2);
    // The Québec customer is billed GST and QST as one combined tax, each on
    // its own row.
    expect(one("SELECT COUNT(*) AS n FROM tax_group_components")).toBe(2);
    expect(one("SELECT COUNT(*) AS n FROM invoice_item_taxes")).toBeGreaterThan(0);
    expect(one("SELECT COUNT(*) AS n FROM quote_item_taxes")).toBeGreaterThan(0);
    expect(one("SELECT COUNT(*) AS n FROM customers WHERE leitweg_id IS NOT NULL")).toBe(1);
    expect(one("SELECT COUNT(*) AS n FROM customers WHERE portal_enabled = 1")).toBe(2);
    expect(one("SELECT COUNT(*) AS n FROM users WHERE role = 'ExternalAccountant'")).toBe(1);
    expect(one("SELECT COUNT(*) AS n FROM tt_time_entries WHERE is_billed = 1")).toBeGreaterThan(0);
    // Reminder and delivery mail can never reach a real inbox.
    expect(one("SELECT COUNT(*) AS n FROM customers WHERE email NOT LIKE '%.example'")).toBe(0);

    // Stored totals agree with the payments behind them.
    const mismatched = one(
      `SELECT COUNT(*) AS n FROM invoices i WHERE ABS(i.amount_paid -
         (SELECT COALESCE(SUM(amount), 0) FROM payments p WHERE p.invoice_id = i.id)) > 0.005`,
    );
    expect(mismatched).toBe(0);
    const unsettledPaid = one(
      "SELECT COUNT(*) AS n FROM invoices WHERE status IN ('paid', 'complete') AND ABS(total - amount_paid - cash_discount_applied) > 0.005",
    );
    expect(unsettledPaid).toBe(0);
  });
});
