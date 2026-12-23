// A customer's own next invoice number (#86): with {CUSTOMER} before {SEQ}
// every customer has a sequence, and each can go on from a number of its own.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createInvoice, getInvoice, markSent } from "../services/invoice.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import {
  generateCreditNoteNumber,
  generateInvoiceNumber,
  generateQuoteNumber,
} from "../utils/invoice-number";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-customer-invoice-number.db";
let app: Hono;
let token = "";

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123456";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const admin = getDb().query("SELECT id FROM users LIMIT 1").get() as { id: string };
  token = await signToken({ sub: admin.id, username: "admin", is_admin: true });
});

beforeEach(() => {
  const db = getDb();
  db.run("DELETE FROM invoices");
  db.run("DELETE FROM customers");
  updateSettings({
    invoice_number_pattern: "{CUSTOMER}-{SEQ}",
    invoice_number_start: "",
    quote_number_pattern: "{CUSTOMER}-{SEQ}",
    credit_note_number_pattern: "CN-{CUSTOMER}-{SEQ}",
  });
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

interface Answer {
  status: number;
  error?: string;
  data: { id: string; invoice_number_start: string | null; next: number; number: string };
}

async function call(method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await app.request(`/api/v1/customers${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as Omit<Answer, "status">) };
}

const add = async (name: string, next?: number | null) =>
  call("POST", "", { name, invoice_number_next: next });
const preview = async (name: string, next?: number) =>
  (
    await call(
      "GET",
      `/number-preview?${new URLSearchParams({ name, ...(next ? { next: String(next) } : {}) })}`,
    )
  ).data;

/** Makes an invoice for the customer and sends it, and returns the number it got. */
function send(customerId: string): string {
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  }) as { id: string };
  markSent(id);
  return (getInvoice(id) as { invoice_number: string }).invoice_number;
}

describe("a customer's next invoice number", () => {
  test("each customer goes on from their own number, new ones start at 1", async () => {
    const acme = await add("Acme Widgets Company", 1274);
    const river = await add("River Lane Works", 1493);
    const other = await add("Beta Ltd");
    expect(acme.data.invoice_number_start).toBe("AWC-1274");
    expect(send(acme.data.id)).toBe("AWC-1274");
    expect(send(river.data.id)).toBe("RLW-1493");
    expect(send(acme.data.id)).toBe("AWC-1275");
    expect(send(other.data.id)).toBe("BL-1");
  });

  test("it can be set on a customer who has invoices, but not to a number in use", async () => {
    const { data } = await add("Acme Widgets");
    expect(send(data.id)).toBe("AW-1");
    expect(send(data.id)).toBe("AW-2");
    const low = await call("PUT", `/${data.id}`, { name: "Acme Widgets", invoice_number_next: 2 });
    expect(low.status).toBe(400);
    expect(low.error).toContain("at least 3");
    await call("PUT", `/${data.id}`, { name: "Acme Widgets", invoice_number_next: 500 });
    expect(send(data.id)).toBe("AW-500");
  });

  test("it is kept when left out, and null forgets it", async () => {
    const { data } = await add("Acme Widgets", 40);
    const kept = await call("PUT", `/${data.id}`, { name: "Acme Widgets", phone: "1" });
    expect(kept.data.invoice_number_start).toBe("AW-40");
    await call("PUT", `/${data.id}`, { name: "Acme Widgets", invoice_number_next: null });
    expect(generateInvoiceNumber("Acme Widgets")).toBe("AW-1");
  });

  test("the number the customer is at anyway is not stored", async () => {
    expect((await add("Acme Widgets", 1)).data.invoice_number_start).toBeNull();
  });

  test("it comes before the Next number of Settings, lower or higher", async () => {
    updateSettings({ invoice_number_start: "{CUSTOMER}-900" });
    await add("Acme Widgets", 40);
    await add("Beta Ltd", 1200);
    expect(generateInvoiceNumber("Acme Widgets")).toBe("AW-40");
    expect(generateInvoiceNumber("Beta Ltd")).toBe("BL-1200");
    expect(generateInvoiceNumber("Gamma Ray")).toBe("GR-900");
  });

  test("customers with the same initials share it, and the last one set counts", async () => {
    const first = await add("Acme Widgets", 300);
    await add("Alpha Works", 200);
    expect(generateInvoiceNumber("Acme Widgets")).toBe("AW-200");
    expect((await call("GET", `/${first.data.id}`)).data.invoice_number_start).toBeNull();
  });

  test("a new name takes a start with it that no invoice has yet", async () => {
    const waiting = await add("Acme Widgets", 300);
    const moved = await call("PUT", `/${waiting.data.id}`, { name: "Beta Ltd" });
    expect(moved.data.invoice_number_start).toBe("BL-300");
    expect(send(waiting.data.id)).toBe("BL-300");
    const renamed = await call("PUT", `/${waiting.data.id}`, { name: "Gamma Ray" });
    expect(renamed.data.invoice_number_start).toBeNull();
    expect(send(waiting.data.id)).toBe("GR-1");
  });

  test("a pattern with the year starts over in the next one", async () => {
    updateSettings({ invoice_number_pattern: "{CUSTOMER}-{YYYY}-{SEQ4}" });
    const year = new Date().getFullYear();
    const { data } = await add("Acme Widgets", 57);
    expect(data.invoice_number_start).toBe(`AW-${year}-0057`);
    getDb().run("UPDATE customers SET invoice_number_start = ?", [`AW-${year - 1}-0057`]);
    expect(generateInvoiceNumber("Acme Widgets")).toBe(`AW-${year}-0001`);
    // Nor does the year pass for a sequence once the pattern has none.
    updateSettings({ invoice_number_pattern: "{CUSTOMER}-{SEQ}" });
    expect(generateInvoiceNumber("Acme Widgets")).toBe("AW-1");
  });

  test("it is for invoices only", async () => {
    await add("Acme Widgets", 300);
    expect(generateQuoteNumber("Acme Widgets")).toBe("AW-1");
    expect(generateCreditNoteNumber("Acme Widgets")).toBe("CN-AW-1");
  });

  test("a pattern without a sequence per customer refuses it", async () => {
    for (const pattern of ["INV-{SEQ4}", "{SEQ4}-{CUSTOMER}", "{CUSTOMER}-{RAND4}-{SEQ}"]) {
      updateSettings({ invoice_number_pattern: pattern });
      const res = await add("Acme Widgets", 300);
      expect(res.status).toBe(400);
      expect(res.error).toContain("{CUSTOMER} before {SEQ}");
      expect(await preview("Acme Widgets")).toBeNull();
    }
    expect(getDb().query("SELECT COUNT(*) AS n FROM customers").get()).toEqual({ n: 0 });
  });

  test("only whole numbers from 1", async () => {
    for (const next of [0, -1, 1.5, "12", 1_000_000_000]) {
      expect((await call("POST", "", { name: "A", invoice_number_next: next })).status).toBe(400);
    }
  });
});

describe("GET /customers/number-preview", () => {
  test("gives the number for a name, before the customer is saved", async () => {
    expect(await preview("Acme Widgets")).toMatchObject({ number: "AW-1", next: 1, min: 1 });
    expect(await preview("Acme Widgets", 1274)).toMatchObject({ number: "AW-1274", next: 1274 });
    const { data } = await add("Acme Widgets", 40);
    send(data.id);
    expect(await preview("Acme Widgets")).toMatchObject({ number: "AW-41", next: 41, min: 41 });
  });

  test("needs a whole number", async () => {
    expect((await call("GET", "/number-preview?name=A&next=x")).status).toBe(400);
  });
});
