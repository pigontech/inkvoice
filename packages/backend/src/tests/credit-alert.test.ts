import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer, getCustomer } from "../services/customer.service";
import { createCreditNote, createInvoice, markSent } from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-credit-alert.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("customer available credit", () => {
  test("exposes zero credit when none exists", () => {
    const customer = createCustomer({ name: "Noa" });
    expect(getCustomer(customer.id)!.available_credit).toBe(0);
  });

  test("is a credit note the invoice did not need, once it is issued", () => {
    const customer = createCustomer({ name: "Acme" });
    const credited = (paid: boolean) => {
      const inv = createInvoice({
        customer_id: customer.id,
        issue_date: "2026-01-01",
        items: [{ description: "Work", quantity: 1, unit_price: 100 }],
      });
      markSent(inv.id);
      if (paid) recordPayment(inv.id, { amount: 100, payment_date: "2026-01-02" });
      const res = createCreditNote(inv.id);
      if (!res.success) throw new Error(res.error);
      return () => markSent(res.data.id);
    };
    const available = () => getCustomer(customer.id)!.available_credit;

    // Nothing was paid, so the credit note only closes its invoice.
    credited(false)();
    expect(available()).toBe(0);
    const issue = credited(true);
    expect(available()).toBe(0);
    issue();
    expect(available()).toBe(100);
  });
});
