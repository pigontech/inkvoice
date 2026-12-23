// The built-in units are stored as keys ("piece", "lump_sum"). Every document
// prints them in its own language, a draft as well as a sent invoice (#66).

import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { buildInvoiceContext, buildQuoteContext, renderInvoiceHtml } from "../services/pdf.service";
import { resetEnvCache } from "../utils/env";
import { localizeUnit } from "../utils/units";

const TEST_DB = "./data/test-document-units.db";
let app: ReturnType<typeof createApp>;
let token = "";
let customerId = "";

// biome-ignore lint/suspicious/noExplicitAny: test helper, loose API payloads
async function post(path: string, body: unknown): Promise<any> {
  const res = await app.request(`http://localhost/api/v1${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return ((await res.json()) as { data: unknown }).data;
}

const units = ["piece", "hour", "day", "kg", "meter", "lump_sum", "Palette"];
const document = (names = units) => ({
  customer_id: customerId,
  issue_date: "2026-12-19",
  items: names.map((unit) => ({ description: "Line", quantity: 2, unit_price: 10, unit })),
});

const german = ["Stück", "Stunde", "Tag", "kg", "Meter", "Pauschale", "Palette"];

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123456";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = (await post("/auth/login", { username: "admin", password: "testpass123456" })).token;
  customerId = (await post("/customers", { name: "Kunde GmbH", language: "de-DE" })).id;
});

afterAll(() => {
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

test("a draft and the sent invoice both print the units in the document's language", async () => {
  const { id } = await post("/invoices", document());
  const printed = () => buildInvoiceContext(id)?.items.map((item) => item.unit);
  expect(printed()).toEqual(german);
  expect(renderInvoiceHtml(id)).toContain("Pauschale");
  await post(`/invoices/${id}/mark-sent`, {});
  expect(printed()).toEqual(german);
});

test("a quote and the invoices inside a consolidated one do too", async () => {
  const quote = await post("/quotes", document());
  expect(buildQuoteContext(quote.id)?.items.map((item) => item.unit)).toEqual(german);

  const hours = await post("/invoices", { ...document(["hour"]), issue_date: "2026-01-31" });
  const pieces = await post("/invoices", document(["piece"]));
  const merged = await post("/invoices/consolidate", {
    customer_id: customerId,
    invoice_ids: [hours.id, pieces.id],
  });
  const sources = buildInvoiceContext(merged.id)?.consolidated?.sources ?? [];
  expect(sources.flatMap((s) => s.items.map((item) => item.unit)).sort()).toEqual([
    "Stunde",
    "Stück",
  ]);
});

test("English and languages without a translation print the English words", () => {
  for (const locale of ["en-US", "it-IT"]) {
    expect(units.map((unit) => localizeUnit(unit, locale))).toEqual([
      "piece",
      "hour",
      "day",
      "kg",
      "meter",
      "lump sum",
      "Palette",
    ]);
  }
});
