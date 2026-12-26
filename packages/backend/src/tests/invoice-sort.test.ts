// A click on a column title of the invoice list sorts the whole list, not only the
// page on screen, so the API does the sorting before it cuts the pages.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice } from "../services/invoice.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-invoice-sort.db";
let app: Hono;
let token: string;

// Both in the order the API has to give them, written out by hand.
const NAMES = ["Adams", "Çelik", "de Vries", "Ozan", "Öztürk", "Zimmer"];
const STATUSES = [
  "complete",
  "draft",
  "overdue",
  "paid",
  "partially_paid",
  "sent",
  "voided",
  "written_off",
];

/** 45 invoices, with many values shared and none in the order they were made. */
const specs = Array.from({ length: 45 }, (_, i) => {
  // What the total is worth in the base currency: 100 to 2000.
  const worth = (((i * 13) % 20) + 1) * 100;
  const [currency, rate] = [
    ["USD", 1],
    ["EUR", 2],
    ["CHF", 0.5],
  ][i % 3] as [string, number];
  return {
    i,
    id: "",
    number: ((i * 7) % 45) + 1,
    name: (i * 5) % NAMES.length,
    issued: `2026-0${(i % 9) + 1}-15`,
    due: i % 4 === 0 ? null : `2099-0${((i * 2) % 9) + 1}-10`,
    worth,
    total: worth / rate,
    currency,
    rate,
    status: (i * 3) % STATUSES.length,
  };
});
type Spec = (typeof specs)[number];

const VALUE: Record<string, (spec: Spec) => number | null> = {
  invoice_number: (s) => s.number,
  customer_name: (s) => s.name,
  issue_date: (s) => Date.parse(s.issued),
  due_date: (s) => (s.due ? Date.parse(s.due) : null),
  total: (s) => s.worth,
  status: (s) => s.status,
};

/** The ids as the list has to show them: ties newest first, no value last. */
function expected(column: string, direction: 1 | -1, rows = specs): string[] {
  const value = VALUE[column]!;
  return [...rows]
    .sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      if (x === null || y === null) return Number(x === null) - Number(y === null) || b.i - a.i;
      return direction * (x - y) || b.i - a.i;
    })
    .map((s) => s.id);
}

const get = (query: string) =>
  app.request(`/api/v1/invoices?${query}`, { headers: { Authorization: `Bearer ${token}` } });

async function list(query: string) {
  const res = await get(query);
  expect(res.status).toBe(200);
  return ((await res.json()) as any).data as { items: any[]; total: number };
}

/** The ids on all three pages of 20, one after the other. */
async function allPages(query: string) {
  const pages = [];
  for (const page of [1, 2, 3]) pages.push(await list(`${query}&page=${page}`));
  expect(pages.map((p) => [p.items.length, p.total])).toEqual([
    [20, 45],
    [20, 45],
    [5, 45],
  ]);
  return pages.flatMap((p) => p.items.map((item) => item.id as string));
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "invoicesortpass";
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
    body: JSON.stringify({ username: "admin", password: "invoicesortpass" }),
  });
  token = ((await res.json()) as any).data.token;

  const customers = NAMES.map((name) => createCustomer({ name }).id);
  for (const spec of specs) {
    spec.id = createInvoice({
      customer_id: customers[spec.name]!,
      issue_date: spec.issued,
      due_date: spec.due,
      items: [{ description: "Work", quantity: 1, unit_price: spec.total }],
    }).id;
    // Set by hand: the number, the currency, the status and when it was made.
    getDb().run(
      `UPDATE invoices SET invoice_number = ?, currency = ?, exchange_rate = ?, status = ?,
       created_at = ? WHERE id = ?`,
      [
        `INV-${spec.number}`,
        spec.currency,
        spec.rate,
        STATUSES[spec.status]!,
        `2026-01-01 00:00:${String(spec.i).padStart(2, "0")}`,
        spec.id,
      ],
    );
  }
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

describe("sorting the invoice list", () => {
  for (const column of Object.keys(VALUE)) {
    test(`by ${column}, over all pages, in both directions`, async () => {
      expect(await allPages(`sort=${column}&order=asc`)).toEqual(expected(column, 1));
      expect(await allPages(`sort=${column}&order=desc`)).toEqual(expected(column, -1));
      // Ascending is what a sort without an order means.
      expect(await allPages(`sort=${column}`)).toEqual(expected(column, 1));
    });
  }

  test("compares the numbers in invoice numbers as numbers", async () => {
    const { items } = await list("sort=invoice_number&limit=11");
    expect(items.map((i) => i.invoice_number)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => `INV-${n}`),
    );
  });

  test("keeps the list's filters", async () => {
    const ozan = specs.filter((s) => NAMES[s.name] === "Ozan");
    const { items, total } = await list("sort=total&order=desc&search=Ozan");
    expect(items.map((i) => i.id)).toEqual(expected("total", -1, ozan));
    expect(total).toBe(ozan.length);
  });

  test("answers an empty page past the end, and when nothing matches", async () => {
    expect((await list("sort=total&page=4")).items).toEqual([]);
    expect((await list("sort=total&search=nobody")).items).toEqual([]);
  });

  test("leaves the order as it is without a sort: newest first", async () => {
    const newestFirst = [...specs].reverse().map((s) => s.id);
    expect(await allPages("limit=20")).toEqual(newestFirst);
    expect(await allPages("order=asc")).toEqual(newestFirst);
  });

  test("refuses any other column or direction", async () => {
    for (const query of ["sort=id", "sort=", "sort=total&order=up", "order=DESC"]) {
      const res = await get(query);
      expect({ query, status: res.status }).toEqual({ query, status: 400 });
    }
  });
});
