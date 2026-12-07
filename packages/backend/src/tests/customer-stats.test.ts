import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer, getCustomer } from "../services/customer.service";
import { createInvoice, deleteInvoice } from "../services/invoice.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-customer-stats.db";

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

test("customer stats exclude deleted invoices", () => {
  const customer = createCustomer({ name: "Acme" });
  const make = (price: number) =>
    createInvoice({
      customer_id: customer.id,
      issue_date: "2026-01-01",
      items: [{ description: "Work", quantity: 1, unit_price: price }],
    });
  make(100);
  const doomed = make(50);

  const before = getCustomer(customer.id)!;
  expect(before.invoice_count).toBe(2);

  expect(deleteInvoice(doomed.id).success).toBe(true);

  const after = getCustomer(customer.id)!;
  expect(after.invoice_count).toBe(1);
  expect(after.total_revenue).toBe(before.total_revenue - doomed.total);
});
