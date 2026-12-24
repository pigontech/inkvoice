// Expenses that come back: one per period on its own date, also after a break,
// and each like one that was typed in.

import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer, deleteCustomer } from "../services/customer.service";
import { getExpense, listExpenses } from "../services/expense.service";
import { claimRun } from "../services/recurring.service";
import {
  createRecurringExpense,
  getRecurringExpense,
  processRecurringExpenses,
  type RecurringExpenseData,
  updateRecurringExpense,
} from "../services/recurring-expense.service";
import { createTaxDefinition, deleteTaxDefinition } from "../services/tax.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-recurring-expenses.db";
let app: Hono;
let token: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
});

afterEach(() => {
  setSystemTime();
  getDb().exec("DELETE FROM expenses; DELETE FROM recurring_expenses; DELETE FROM activity_log;");
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

/** The scheduler, and every request, sees this day. */
async function on(day: string) {
  setSystemTime(new Date(`${day}T10:00:00Z`));
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await res.json()) as any).data.token;
}

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  return { status: res.status, ...json };
}

const rent = (over: Partial<RecurringExpenseData> = {}) =>
  createRecurringExpense({
    vendor: "Landlord",
    category: "Rent",
    amount: 900,
    currency: "EUR",
    frequency: "monthly",
    next_run_date: "2027-01-31",
    ...over,
  }).id;

const dates = () =>
  listExpenses({ page: 1, limit: 100 })
    .items.map((expense) => expense.expense_date)
    .sort();

const log = () =>
  getDb()
    .query(
      "SELECT action, metadata FROM activity_log WHERE resource_type = 'expense' ORDER BY rowid",
    )
    .all() as { action: string; metadata: string }[];

test("a schedule on the 31st takes the last day of a shorter month and is back on the 31st", async () => {
  const id = rent();
  for (const day of ["2027-01-30", "2027-01-31", "2027-02-27", "2027-02-28", "2027-03-30"]) {
    await on(day);
    processRecurringExpenses();
  }
  expect(dates()).toEqual(["2027-01-31", "2027-02-28"]);
  expect(getRecurringExpense(id)).toMatchObject({ next_run_date: "2027-03-31", run_day: 31 });
  await on("2027-05-01");
  processRecurringExpenses();
  expect(dates()).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
});

test("weekly runs that become monthly go on from their next date, monthly ones made yearly keep the 31st", async () => {
  const id = rent({ frequency: "weekly" });
  await on("2027-02-14");
  processRecurringExpenses();
  expect(getRecurringExpense(id)).toMatchObject({ next_run_date: "2027-02-21", run_day: 31 });
  updateRecurringExpense(id, { frequency: "monthly", next_run_date: "2027-02-21" });
  await on("2027-04-01");
  processRecurringExpenses();
  expect(getRecurringExpense(id)).toMatchObject({ next_run_date: "2027-04-21", run_day: 21 });
  expect(dates().slice(-2)).toEqual(["2027-02-21", "2027-03-21"]);

  await on("2027-02-01");
  const other = rent();
  processRecurringExpenses();
  expect(getRecurringExpense(other)!.next_run_date).toBe("2027-02-28");
  expect(updateRecurringExpense(other, { frequency: "yearly" })!.run_day).toBe(31);
});

test("two ticks at once add one expense per period", async () => {
  await on("2027-02-01");
  const id = rent();
  // Both read the same schedule before either of them writes.
  const seen = getRecurringExpense(id)!;
  expect(claimRun("recurring_expenses", seen)).toBe(true);
  expect(claimRun("recurring_expenses", seen)).toBe(false);
  expect(getRecurringExpense(id)!.total_generated).toBe(1);

  const other = rent({ vendor: "Host" });
  expect(processRecurringExpenses()).toEqual({ generated: 1, errors: 0 });
  expect(processRecurringExpenses()).toEqual({ generated: 0, errors: 0 });
  expect(getRecurringExpense(other)!.total_generated).toBe(1);
});

test("three missed months become three expenses, each on its own date", async () => {
  await on("2027-04-10");
  rent({ next_run_date: "2027-01-15" });
  expect(processRecurringExpenses().generated).toBe(3);
  expect(dates()).toEqual(["2027-01-15", "2027-02-15", "2027-03-15"]);
  expect(log().map((entry) => entry.action)).toEqual([
    "created",
    "created",
    "created",
    "caught_up",
  ]);
  expect(JSON.parse(log()[3].metadata)).toEqual({ vendor: "Landlord", count: 3 });
});

test("a run adds twelve at most, and the next one goes on from there", async () => {
  await on("2027-06-20");
  rent({ next_run_date: "2026-01-01" });
  expect(processRecurringExpenses().generated).toBe(12);
  expect(log().at(-1)?.action).toBe("caught_up_partly");
  expect(processRecurringExpenses().generated).toBe(6);
  expect(log().at(-1)?.action).toBe("caught_up");
  expect(dates()).toHaveLength(18);
  expect(dates().at(-1)).toBe("2027-06-01");
  expect(processRecurringExpenses().generated).toBe(0);
});

test("the last expense is the one on or before the end date", async () => {
  await on("2027-12-01");
  const id = rent({ next_run_date: "2027-01-15", end_date: "2027-03-15" });
  processRecurringExpenses();
  expect(dates()).toEqual(["2027-01-15", "2027-02-15", "2027-03-15"]);
  expect(getRecurringExpense(id)!.status).toBe("completed");
});

test("a pause is not made up for, and the day of the schedule stays", async () => {
  await on("2027-01-31");
  const id = rent();
  processRecurringExpenses();
  expect((await call("POST", `/recurring-expenses/${id}/pause`)).data.status).toBe("paused");
  expect((await call("POST", `/recurring-expenses/${id}/pause`)).status).toBe(400);

  await on("2027-04-10");
  expect(processRecurringExpenses().generated).toBe(0);
  const resumed = await call("POST", `/recurring-expenses/${id}/resume`);
  expect(resumed.data).toMatchObject({ status: "active", next_run_date: "2027-04-30" });
  expect(dates()).toEqual(["2027-01-31"]);

  // Paused until after its end, it is over.
  await call("PUT", `/recurring-expenses/${id}`, { end_date: "2027-05-15" });
  await call("POST", `/recurring-expenses/${id}/pause`);
  await on("2027-06-10");
  expect((await call("POST", `/recurring-expenses/${id}/resume`)).data.status).toBe("completed");
});

test("the entry is what a typed one would be: tax, total, currency and customer", async () => {
  await on("2027-01-31");
  const tax_id = createTaxDefinition({ name: "VAT", rate: 19 }).id;
  const customer_id = createCustomer({ name: "Tenant" }).id;
  const fields = {
    vendor: "Host",
    category: "Software",
    description: "Server",
    amount: 33.33,
    tax_id,
    currency: "GBP",
    customer_id,
    is_billable: 1,
    notes: "Yearly contract",
  };
  const typed = (await call("POST", "/expenses", { ...fields, expense_date: "2027-01-31" })).data;
  const { data: schedule } = await call("POST", "/recurring-expenses", {
    ...fields,
    frequency: "monthly",
    next_run_date: "2027-01-31",
  });
  // What is due is there at once.
  expect(schedule).toMatchObject({ total: 39.66, total_generated: 1, customer_name: "Tenant" });

  const made = listExpenses({ page: 1, limit: 10 }).items.find((e) => e.recurring_expense_id)!;
  const own = { id: 0, recurring_expense_id: 0, created_at: 0, updated_at: 0 };
  expect({ ...getDb().query("SELECT * FROM expenses WHERE id = ?").get(made.id)!, ...own }).toEqual(
    { ...typed, ...own },
  );
  expect(getExpense(made.id)?.recurring).toMatchObject({
    id: schedule.id,
    frequency: "monthly",
    status: "active",
  });
  // It is billed like any other.
  expect((await call("POST", `/expenses/${made.id}/rebill`)).status).toBe(200);

  expect(deleteTaxDefinition(tax_id).success).toBe(false);
});

test("an expense that is repeated is the first of its schedule, its receipt stays its own", async () => {
  await on("2027-01-31");
  const { data: first } = await call("POST", "/expenses", {
    vendor: "Insurer",
    amount: 50,
    expense_date: "2027-01-31",
    receipt_reference: "R-1",
    notes: "Policy 7",
  });
  const { status, data: schedule } = await call("POST", "/recurring-expenses", {
    expense_id: first.id,
    frequency: "monthly",
  });
  expect(status).toBe(201);
  expect(schedule).toMatchObject({
    vendor: "Insurer",
    amount: 50,
    notes: "Policy 7",
    next_run_date: "2027-02-28",
    run_day: 31,
    total_generated: 0,
  });
  expect(getExpense(first.id)?.recurring?.id).toBe(schedule.id);
  const again = { expense_id: first.id, frequency: "weekly" };
  expect((await call("POST", "/recurring-expenses", again)).status).toBe(400);
  expect((await call("POST", "/recurring-expenses", { ...again, expense_id: "none" })).status).toBe(
    404,
  );

  await on("2027-03-31");
  processRecurringExpenses();
  expect(dates()).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
  const later = listExpenses({ page: 1, limit: 10 }).items.filter((e) => e.id !== first.id);
  expect(later.map((e) => [e.receipt_reference, e.has_receipt])).toEqual([
    [null, 0],
    [null, 0],
  ]);
});

test("a change goes for the expenses to come, and leaves out what it does not name", async () => {
  await on("2027-02-28");
  const id = rent({ next_run_date: "2027-01-31", notes: "Office" });
  processRecurringExpenses();
  const { data } = await call("PUT", `/recurring-expenses/${id}`, {
    amount: 950,
    // The form sends the date back as it got it.
    next_run_date: "2027-03-31",
  });
  expect(data).toMatchObject({ amount: 950, notes: "Office", vendor: "Landlord", run_day: 31 });
  await on("2027-04-30");
  processRecurringExpenses();
  const amounts = listExpenses({ page: 1, limit: 10 }).items.map((e) => [e.expense_date, e.amount]);
  expect(amounts).toEqual([
    ["2027-04-30", 950],
    ["2027-03-31", 950],
    ["2027-02-28", 900],
    ["2027-01-31", 900],
  ]);

  const moved = await call("PUT", `/recurring-expenses/${id}`, { next_run_date: "2027-05-10" });
  expect(moved.data).toMatchObject({ next_run_date: "2027-05-10", run_day: 10 });
  const wrong = [
    { end_date: "2027-05-01" },
    { is_billable: 1 },
    { customer_id: "nobody" },
    { tax_id: "none" },
    { amount: 0 },
    { frequency: "hourly" },
    { currency: "XYZ" },
  ];
  for (const body of wrong) {
    expect([body, (await call("PUT", `/recurring-expenses/${id}`, body)).status]).toEqual([
      body,
      400,
    ]);
  }
  expect((await call("PUT", "/recurring-expenses/none", { amount: 1 })).status).toBe(404);
});

test("an older client that saves an expense keeps its link to the schedule", async () => {
  await on("2027-01-31");
  const id = rent();
  processRecurringExpenses();
  const [made] = listExpenses({ page: 1, limit: 10 }).items;
  await call("PUT", `/expenses/${made.id}`, { amount: 910, expense_date: "2027-01-31" });
  expect(getExpense(made.id)).toMatchObject({ amount: 910, recurring_expense_id: id });
});

test("deleting a schedule or its customer leaves the expenses", async () => {
  await on("2027-01-31");
  const customer_id = createCustomer({ name: "Gone" }).id;
  const id = rent({ customer_id, is_billable: 1 });
  processRecurringExpenses();
  expect(deleteCustomer(customer_id).success).toBe(true);
  expect(getRecurringExpense(id)).toMatchObject({ customer_id: null, is_billable: 0 });

  expect((await call("DELETE", `/recurring-expenses/${id}`)).status).toBe(200);
  expect((await call("DELETE", `/recurring-expenses/${id}`)).status).toBe(404);
  expect((await call("GET", `/recurring-expenses/${id}`)).status).toBe(404);
  const [made] = listExpenses({ page: 1, limit: 10 }).items;
  expect(getExpense(made.id)).toMatchObject({ recurring_expense_id: null, recurring: null });
});
