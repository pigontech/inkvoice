import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { suggestCustomerImportMapping } from "../services/customer-import.service";
import { createExpense } from "../services/expense.service";
import { createProduct } from "../services/product.service";
import { updateSettings } from "../services/settings.service";
import { normHeader } from "../utils/csv-mapping";
import { cellAt, csvText, parseCsv } from "../utils/csv-parser";
import {
  amountReader,
  detectDateOrder,
  firstUnprovenDate,
  parseAmount,
  parseDate,
} from "../utils/csv-values";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-csv-import.db";
let app: Hono;
let adminToken: string;

async function login(username: string, password: string): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return ((await res.json()) as { data: { token: string } }).data.token;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "csvtestpass";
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
  adminToken = await login("admin", "csvtestpass");
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

describe("parseCsv", () => {
  test("handles quoted fields with commas and escaped quotes", () => {
    const input = 'name,note\n"Smith, John","He said ""hi"""';
    const parsed = parseCsv(input);
    expect(parsed.headers).toEqual(["name", "note"]);
    expect(parsed.rows).toEqual([["Smith, John", 'He said "hi"']]);
  });

  test("handles CRLF line endings and BOM", () => {
    const input = "﻿a,b\r\n1,2\r\n3,4";
    const parsed = parseCsv(input);
    expect(parsed.headers).toEqual(["a", "b"]);
    expect(parsed.rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  test("skips blank lines", () => {
    const input = "x\n\n1\n\n2\n";
    const parsed = parseCsv(input);
    expect(parsed.rows).toEqual([["1"], ["2"]]);
  });
});

test("the line that tells Excel the separator is none of the file", () => {
  const csv = { headers: ["Name", "City, ZIP"], rows: [["Acme; Co", "Bonn"]] };
  expect(parseCsv('sep=;\r\nName;City, ZIP\r\n"Acme; Co";Bonn\r\n')).toEqual(csv);
  expect(parseCsv('\ufeffSEP=,\nName,"City, ZIP"\nAcme; Co,Bonn')).toEqual(csv);
  expect(parseCsv('"sep=|"\nName|City, ZIP\nAcme; Co|Bonn')).toEqual(csv);
  expect(parseCsv("sep=\t\nName\tCity, ZIP\nAcme; Co\tBonn")).toEqual(csv);
  expect(parseCsv("sep=;note;\n1;2;3").headers).toEqual(["sep=", "note", ""]);
});

describe("POST /customers/import/preview", () => {
  test("returns headers and suggested mapping", async () => {
    const csv = "Name,Email,VAT\nAcme Co,billing@acme.test,GB12345";
    const formData = new FormData();
    formData.append("csv", new Blob([csv], { type: "text/csv" }), "customers.csv");
    const res = await app.request("/api/v1/customers/import/preview", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formData,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: {
        headers: string[];
        suggested_mapping: Record<string, string>;
        total_rows: number;
      };
    };
    expect(body.data.headers).toEqual(["Name", "Email", "VAT"]);
    expect(body.data.suggested_mapping["0"]).toBe("name");
    expect(body.data.suggested_mapping["1"]).toBe("email");
    // VAT → tax_id alias
    expect(body.data.suggested_mapping["2"]).toBe("tax_id");
    expect(body.data.total_rows).toBe(1);
  });
});

describe("POST /customers/import (dry run)", () => {
  test("validates rows without inserting when dry_run=true", async () => {
    const before = (getDb().query("SELECT COUNT(*) as c FROM customers").get() as { c: number }).c;

    const csv = "name,email\nAlice,alice@example.com\nBob,not-an-email\n,missing";
    const res = await app.request("/api/v1/customers/import", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        csv,
        mapping: { "0": "name", "1": "email" },
        dry_run: true,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { dry_run: boolean; would_create: number; errors: { row: number }[] };
    };
    expect(body.data.dry_run).toBe(true);
    expect(body.data.would_create).toBe(1); // Alice
    expect(body.data.errors.length).toBe(2); // Bob (bad email) + missing name

    const after = (getDb().query("SELECT COUNT(*) as c FROM customers").get() as { c: number }).c;
    expect(after).toBe(before);
  });

  test("reports an email no mail server takes as a row error", async () => {
    const long = `${"a".repeat(250)}@example.com`;
    const csv = `name,email\nAlice,alice@example.com\nBob,${long}\nCem,cem@example..com\nDora,<dora@example.com>`;
    const res = await app.request("/api/v1/customers/import", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ csv, mapping: { "0": "name", "1": "email" }, dry_run: true }),
    });
    const body = (await res.json()) as {
      data: { would_create: number; errors: { row: number }[] };
    };
    expect(body.data.would_create).toBe(1);
    expect(body.data.errors.map((e) => e.row)).toEqual([3, 4, 5]);
  });

  test("rejects mapping without name field", async () => {
    const csv = "email\nalice@example.com";
    const res = await app.request("/api/v1/customers/import", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        csv,
        mapping: { "0": "email" },
        dry_run: false,
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe("POST /customers/import (real insert)", () => {
  test("creates customers with the mapped fields", async () => {
    const before = (getDb().query("SELECT COUNT(*) as c FROM customers").get() as { c: number }).c;
    const csv = "name,email,city\nCharlie,charlie@example.com,Boston\nDana,dana@example.com,Berlin";
    const res = await app.request("/api/v1/customers/import", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        csv,
        mapping: { "0": "name", "1": "email", "2": "city" },
        dry_run: false,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { created: number; failed: number } };
    expect(body.data.created).toBe(2);

    const after = (getDb().query("SELECT COUNT(*) as c FROM customers").get() as { c: number }).c;
    expect(after).toBe(before + 2);

    const charlie = getDb()
      .query("SELECT name, email, city FROM customers WHERE name = 'Charlie'")
      .get() as { name: string; email: string; city: string };
    expect(charlie.email).toBe("charlie@example.com");
    expect(charlie.city).toBe("Boston");
  });

  test("a customer in capitals is the one that is there", async () => {
    const send = async (csv: string) => {
      const res = await app.request("/api/v1/customers/import", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ csv, mapping: { "0": "name", "1": "city" }, dry_run: false }),
      });
      return ((await res.json()) as { data: { created: number; updated: number } }).data;
    };
    expect(await send("name,city\nÇelik Yapı,")).toMatchObject({ created: 1, updated: 0 });
    expect(await send("name,city\nÇELİK YAPı,İzmir")).toMatchObject({ created: 0, updated: 1 });
  });
});

describe("POST /products/import", () => {
  test("auto-maps Price → unit_price and inserts on dry_run=false", async () => {
    const csv = "Title,Price,SKU\nWidget,19.99,W-1\nGadget,49.50,G-2";
    // First check the suggested mapping
    const formData = new FormData();
    formData.append("csv", new Blob([csv], { type: "text/csv" }), "products.csv");
    const previewRes = await app.request("/api/v1/products/import/preview", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formData,
    });
    const preview = (await previewRes.json()) as {
      data: { suggested_mapping: Record<string, string> };
    };
    expect(preview.data.suggested_mapping["0"]).toBe("name"); // Title alias
    expect(preview.data.suggested_mapping["1"]).toBe("unit_price"); // Price alias
    expect(preview.data.suggested_mapping["2"]).toBe("sku");

    const before = (getDb().query("SELECT COUNT(*) as c FROM products").get() as { c: number }).c;
    const importRes = await app.request("/api/v1/products/import", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        csv,
        mapping: preview.data.suggested_mapping,
        dry_run: false,
      }),
    });
    expect(importRes.status).toBe(200);

    const after = (getDb().query("SELECT COUNT(*) as c FROM products").get() as { c: number }).c;
    expect(after).toBe(before + 2);

    const widget = getDb()
      .query("SELECT name, unit_price, sku FROM products WHERE name = 'Widget'")
      .get() as { name: string; unit_price: number; sku: string };
    expect(widget.unit_price).toBe(19.99);
    expect(widget.sku).toBe("W-1");
  });
});

interface ImportReport {
  would_create?: number;
  created?: number;
  failed?: number;
  errors: { row: number; reason: string }[];
  first_preview?: Record<string, string | number>[];
  date_read?: { text: string; day: string } | null;
}

async function importCsv(
  resource: "products" | "expenses",
  csv: string,
  mapping: string[],
  dry_run = false,
): Promise<ImportReport> {
  const res = await app.request(`/api/v1/${resource}/import`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ csv, mapping: { ...mapping }, dry_run }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: ImportReport }).data;
}

describe("amounts and dates of other countries", () => {
  const EXPENSE = ["vendor", "expense_date", "amount"];
  const expenses = (vendor: string) =>
    getDb()
      .query(
        "SELECT vendor, expense_date, amount FROM expenses WHERE vendor LIKE ? ORDER BY vendor",
      )
      .values(`${vendor}%`);
  const prices = (name: string) =>
    getDb()
      .query("SELECT name, unit_price FROM products WHERE name LIKE ? ORDER BY name")
      .values(`${name}%`);

  test("expenses with a decimal comma and the day first", async () => {
    const csv = [
      "Lieferant;Datum;Betrag",
      "Komma 1;28.12.2026;12,50",
      "Komma 2;05.03.2026;1.234,56",
      "Komma 3;;1.250",
      "Komma 4;2026-12-24;€ 12,00",
    ].join("\r\n");
    const dry = await importCsv("expenses", csv, EXPENSE, true);
    expect(dry).toMatchObject({ would_create: 4, errors: [] });
    expect(dry.first_preview).toEqual([
      { vendor: "Komma 1", expense_date: "2026-12-28", amount: 12.5 },
      { vendor: "Komma 2", expense_date: "2026-03-05", amount: 1234.56 },
      { vendor: "Komma 3", amount: 1250 },
    ]);
    expect(expenses("Komma")).toEqual([]);

    expect(await importCsv("expenses", csv, EXPENSE)).toMatchObject({ created: 4, failed: 0 });
    expect(expenses("Komma")).toEqual([
      ["Komma 1", "2026-12-28", 12.5],
      ["Komma 2", "2026-03-05", 1234.56],
      ["Komma 3", todayIso(), 1250],
      ["Komma 4", "2026-12-24", 12],
    ]);
  });

  test("expenses with a decimal point and the month first", async () => {
    const csv =
      'Vendor,Date,Amount\nPoint 1,12/03/2026,"1,234.56"\nPoint 2,12/28/2026,"1,250"\nPoint 3,2026-12-28,$7';
    expect(await importCsv("expenses", csv, EXPENSE)).toMatchObject({ created: 3, failed: 0 });
    expect(expenses("Point")).toEqual([
      ["Point 1", "2026-12-03", 1234.56],
      ["Point 2", "2026-12-28", 1250],
      ["Point 3", "2026-12-28", 7],
    ]);
  });

  test("the date format of the workspace decides a file that proves neither order", async () => {
    const format = getDb().query("SELECT value FROM settings WHERE key = 'date_format'").values();
    const setFormat = (value: unknown) =>
      getDb()
        .query("UPDATE settings SET value = ? WHERE key = 'date_format'")
        .run(value as string);
    const csv = "Vendor,Date,Amount\nOrder,12/03/2026,5";
    const day = async () =>
      (await importCsv("expenses", csv, EXPENSE, true)).first_preview?.[0].expense_date;
    setFormat("DD/MM/YYYY");
    expect(await day()).toBe("2026-03-12");
    setFormat("MM/DD/YYYY");
    expect(await day()).toBe("2026-12-03");
    setFormat("D MMMM YYYY");
    expect(await day()).toBe("2026-03-12");
    setFormat("MMM D, YYYY");
    expect(await day()).toBe("2026-12-03");
    setFormat(format[0][0]);
  });

  test("the preview names a date that can be read both ways, and the import saves that day", async () => {
    const locale = getDb().query("SELECT value FROM settings WHERE key = 'locale'").values();
    const setRegion = (value: unknown) =>
      getDb()
        .query("UPDATE settings SET value = ? WHERE key = 'locale'")
        .run(value as string);
    const csv = "Vendor,Date,Amount\nBoth 1,05/05/2026,5\nBoth 2,05/12/2026,5";
    const read = async (text = csv) => (await importCsv("expenses", text, EXPENSE, true)).date_read;
    // The format starts with the year, so the region decides.
    expect(await read()).toEqual({ text: "05/12/2026", day: "2026-05-12" });
    setRegion("fr-FR");
    expect(await read()).toEqual({ text: "05/12/2026", day: "2026-12-05" });

    expect(await read(`${csv}\nBoth 3,28/12/2026,5`)).toBeNull();
    expect(await read(csv.replaceAll("/", "."))).toBeNull();
    expect(await read("Vendor,Date,Amount\nBoth,05/05/2026,5\nBoth,2026-12-05,5")).toBeNull();

    expect(await importCsv("expenses", csv, EXPENSE)).toMatchObject({ created: 2, failed: 0 });
    setRegion(locale[0][0]);
    expect(expenses("Both")).toEqual([
      ["Both 1", "2026-05-05", 5],
      ["Both 2", "2026-12-05", 5],
    ]);
  });

  test("an expense that can't be read is an error of its row, and saves nothing", async () => {
    const csv = [
      "Vendor;Date;Amount",
      "Bad 1;28.12.2026;abc",
      "Bad 2;31.02.2026;12,50",
      "Bad 3;soon;12,50",
      "Bad 4;28.12.2026;",
      "Bad 5;28.12.2026;-3,00",
      "Bad 6;28.12.2026;12 per 100",
      "Bad 7;28.12.2026;3,00",
    ].join("\n");
    const errors = [
      { row: 2, reason: `Can't read the amount "abc"` },
      { row: 3, reason: `Can't read the date "31.02.2026"` },
      { row: 4, reason: `Can't read the date "soon"` },
      { row: 5, reason: "Missing 'amount'" },
      { row: 6, reason: "amount must be above 0" },
      { row: 7, reason: `Can't read the amount "12 per 100"` },
    ];
    expect(await importCsv("expenses", csv, EXPENSE, true)).toMatchObject({
      would_create: 1,
      errors,
    });
    expect(await importCsv("expenses", csv, EXPENSE)).toMatchObject({ created: 1, errors });
    expect(expenses("Bad")).toEqual([["Bad 7", "2026-12-28", 3]]);
  });

  test("product prices", async () => {
    const csv = [
      "Name;Preis",
      "Preis 1;0,035",
      "Preis 2;1.250",
      "Preis 3;€ 12,00",
      "Preis 4;",
      "Preis 5;abc",
      "Preis 6;-1,00",
    ].join("\n");
    const errors = [
      { row: 6, reason: `Can't read the amount "abc"` },
      { row: 7, reason: "unit_price must be >= 0" },
    ];
    const dry = await importCsv("products", csv, ["name", "unit_price"], true);
    expect(dry).toMatchObject({ would_create: 4, errors });
    expect(dry.first_preview?.map((p) => p.unit_price)).toEqual([0.035, 1250, 12]);
    expect(await importCsv("products", csv, ["name", "unit_price"])).toMatchObject({
      created: 4,
      failed: 2,
      errors,
    });
    expect(prices("Preis")).toEqual([
      ["Preis 1", 0.035],
      ["Preis 2", 1250],
      ["Preis 3", 12],
      ["Preis 4", 0],
    ]);
  });

  test("a number that can be read both ways: the column, then the number format", async () => {
    const amounts = async (...cells: string[]) => {
      const csv = ["Name;Amount", ...cells.map((cell) => `X;${cell}`)].join("\n");
      const read = async (resource: "products" | "expenses", mapping: string[], field: string) =>
        (await importCsv(resource, csv, mapping, true)).first_preview?.map((row) => row[field]);
      const prices = await read("products", ["name", "unit_price"], "unit_price");
      expect(await read("expenses", ["vendor", "amount"], "amount")).toEqual(prices);
      return prices;
    };
    expect(await amounts("1.250", "1,000")).toEqual([1.25, 1000]);
    for (const number_format of ["1.000,00", "1 000,00"]) {
      updateSettings({ number_format });
      expect(await amounts("1.250", "1,000")).toEqual([1250, 1]);
      expect(await amounts("1.250", "9.95")).toEqual([1.25, 9.95]);
    }
    updateSettings({ number_format: "1,000.00" });
    expect(await amounts("1.250", "9,95")).toEqual([1250, 9.95]);
  });

  test("a row that fails while saving keeps its number", async () => {
    getDb().run(
      `CREATE TRIGGER refuse_product BEFORE INSERT ON products WHEN NEW.name = 'Refused'
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    const csv = "Name,Price\n,1\nTaken,abc\nRefused,2";
    const { errors } = await importCsv("products", csv, ["name", "unit_price"]);
    getDb().run("DROP TRIGGER refuse_product");
    expect(errors.map((e) => e.row)).toEqual([2, 3, 4]);
    expect(errors[2].reason).toBe("refused");
  });

  test("what Inkvoice exports itself goes in unchanged", async () => {
    const exported = async (resource: string, search: string) => {
      const res = await app.request(`/api/v1/${resource}/export/csv?search=${search}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      return parseCsv(await res.text());
    };
    for (const price of [0.0125, 1.125, 1250, 99.9]) {
      createProduct({ name: `Own ${price}`, unit_price: price });
      createExpense({ vendor: `Own ${price}`, amount: price, expense_date: "2026-12-03" });
    }
    const [products, spent] = [
      await exported("products", "Own"),
      await exported("expenses", "Own"),
    ];
    const [before, beforeSpent] = [prices("Own"), expenses("Own")];
    getDb().run("DELETE FROM products WHERE name LIKE 'Own%'");
    getDb().run("DELETE FROM expenses WHERE vendor LIKE 'Own%'");

    const columns = (csv: typeof products, fields: Record<string, string>) =>
      Object.fromEntries(
        csv.headers.flatMap((h, i) => (fields[h] ? [[String(i), fields[h]]] : [])),
      ) as unknown as string[];
    await importCsv(
      "products",
      csvText(products),
      columns(products, { Name: "name", "Unit Price": "unit_price" }),
    );
    await importCsv(
      "expenses",
      csvText(spent),
      columns(spent, { Vendor: "vendor", Date: "expense_date", Amount: "amount" }),
    );
    expect(before).toHaveLength(4);
    expect(prices("Own")).toEqual(before);
    expect(expenses("Own")).toEqual(beforeSpent);
  });
});

describe("reading the cells of a column", () => {
  const read = (...cells: string[]) => cells.map(amountReader(cells));

  test("the decimal sign belongs to the column", () => {
    expect(read("12,50", "1.250", "3")).toEqual([12.5, 1250, 3]);
    expect(read("12.50", "1,250", "1.250")).toEqual([12.5, 1250, 1.25]);
    // Nothing proves it.
    expect(read("1.250", "1,250")).toEqual([1.25, 1250]);
    // Both are proven: each for itself.
    expect(read("0,035", "12.50", "1.250")).toEqual([0.035, 12.5, 1.25]);
    expect(read("1.250.000", "2.500")).toEqual([1250000, 2500]);
  });

  test("a currency, a minus and what is no amount", () => {
    expect(read("Fr. 12.50", "12.50 Rs.", "kr. 125", "CHF 1'250.00", "12.-")).toEqual([
      12.5, 12.5, 125, 1250, 12,
    ]);
    expect(read("-1,50", "−1,50", "(1,50)", "1,50 TL")).toEqual([-1.5, -1.5, -1.5, 1.5]);
    expect(read("abc", "-", "12 m2", "1.5E+03", `${"1 ".repeat(40)}`)).toEqual(Array(5).fill(null));
    expect(parseAmount("0,035")).toBe(0.035);
  });

  test("one cell, one number", () => {
    const cells: [string, number | null][] = [
      ["12,50 / 14,00", null],
      ["12,50/14,00", null],
      ["12-13", null],
      ["12 per 100", null],
      ["1h30", null],
      ["12,50-", -12.5],
      ["1.234,56 -", -1234.56],
      ["12,50- EUR", -12.5],
      ["12,50 €-", -12.5],
      ["\u201312,50", -12.5],
      ["\u2013 12,50 €", -12.5],
      ["\u221212,50", -12.5],
      ["12,-", 12],
      ["12,--", 12],
      ["12,\u2013", 12],
      ["CHF 12.\u2013", 12],
      ["12,50 EUR - open", 12.5],
      ["6-pack", 6],
      ["1 234,50", 1234.5],
      ["1\u202f234,50 €", 1234.5],
      ["1’234.50", 1234.5],
      ["1'234'567.50", 1234567.5],
      ["(12,50 €)", -12.5],
      ["19 %", 19],
    ];
    for (const [cell, amount] of cells) {
      expect([cell, parseAmount(cell)]).toEqual([cell, amount]);
      expect([cell, ...read(cell)]).toEqual([cell, amount]);
    }
    // Two numbers in a cell prove nothing about the others.
    expect(read("12,50 / 14,00", "1.250")).toEqual([null, 1.25]);
  });

  test("currencies with a slash or a vowel sign, and a dot at the end", () => {
    const cells: [string, number][] = [
      ["S/. 12.50", 12.5],
      ["B/. 1,250.50", 1250.5],
      ["රු. 12.50", 12.5],
      ["12.50.", 12.5],
      ["12,50 €.", 12.5],
      ["1.250.-", 1250],
      ["1.250,-", 1250],
      ["1,250.", 1250],
      ["\u200e(12.50)", -12.5],
    ];
    for (const [cell, amount] of cells) {
      expect([cell, parseAmount(cell)]).toEqual([cell, amount]);
      expect([cell, ...read(cell)]).toEqual([cell, amount]);
    }
    expect([parseAmount("1.250."), parseAmount("1.250.", ",")]).toEqual([1.25, 1250]);
    expect(read("12,50 €.", "1.250")).toEqual([12.5, 1250]);
  });

  test("one cell, one date", () => {
    const cells: [string, string | null][] = [
      ["05.12.2026 10:15", "2026-12-05"],
      ["05.12.2026, 10:15:30", "2026-12-05"],
      ["5/12/26 1:00 PM", "2026-12-05"],
      ["05.12.2026 later", null],
      ["5-Dec-26", "2026-12-05"],
      ["05-Dec-2026", "2026-12-05"],
      ["31-Nov-26", null],
      ["5-Dez-26", "2026-12-05"],
      ["20261205", "2026-12-05"],
      ["19000101", "1900-01-01"],
      ["21001231", "2100-12-31"],
      ["18991231", null],
      ["21010101", null],
      ["20261305", null],
      ["202612055", null],
    ];
    for (const [cell, day] of cells) {
      expect([cell, parseDate(cell, "dmy")]).toEqual([cell, day]);
    }
    // A date with a time counts for the order of the others.
    expect(parseDate("12/05/2026 1:00 PM", "mdy")).toBe("2026-12-05");
    expect(detectDateOrder(["12/05/2026 1:00 PM", "12/28/2026 9:30 AM"], "DD/MM/YYYY")).toBe("mdy");
    expect(detectDateOrder(["05.12.2026 10:15"], "MM/DD/YYYY")).toBe("dmy");
    expect(firstUnprovenDate(["12/05/2026 1:00 PM"], "mdy")?.day).toBe("2026-12-05");
  });

  test("a date with what countries and banks put around it", () => {
    const cells = [
      "5. 12. 2026",
      "05.12.2026.",
      "2026. 12. 5.",
      "2026.12.05",
      "5.12.2026 г.",
      "'05/12/2026",
      "\u200f05/12/2026",
      "14:05, 05/12/2026",
      "05/12/2026-14:05:11",
      "05-12-2026 / 14:05",
      "05.12.2026 14.05.11",
      "2026-12-05-14.05.11.123456",
    ];
    for (const cell of cells) expect([cell, parseDate(cell, "dmy")]).toEqual([cell, "2026-12-05"]);
    for (const cell of ["14:05", "5. 12.", "23.12", "10.12.14.16", "1.250.000", "."]) {
      expect([cell, parseDate(cell, "dmy")]).toEqual([cell, null]);
    }
    expect(detectDateOrder(["5/12/2026-14:05", "28/12/2026-09:00"], "MM/DD/YYYY")).toBe("dmy");
    expect(firstUnprovenDate(["'05/12/2026"], "dmy")).toEqual({
      text: "'05/12/2026",
      day: "2026-12-05",
    });
  });

  test("the name of the month in the app's languages", () => {
    const cells: [string, string | null][] = [
      ["5 déc. 2026", "2026-12-05"],
      ["05-DÉC-26", "2026-12-05"],
      ["05. Dez 26", "2026-12-05"],
      ["05. Mrz 26", "2026-03-05"],
      ["5. MÄRZ 2026", "2026-03-05"],
      ["05.Ara.26", "2026-12-05"],
      ["5 KASIM 2026", "2026-11-05"],
      ["5 de diciembre de 2026", "2026-12-05"],
      ["1er juillet 2026", "2026-07-01"],
      ["Sept. 5, 2026", "2026-09-05"],
      ["5 januari 2026", "2026-01-05"],
      // June or July, November in Finnish, and no month at all.
      ["5 jui 2026", null],
      ["5. marraskuuta 2026", null],
      ["5 per 2026", null],
      ["31 feb 2026", null],
    ];
    for (const [cell, day] of cells) {
      expect([cell, parseDate(cell, "mdy")]).toEqual([cell, day]);
    }
  });

  test("dates", () => {
    expect(parseDate("2026/12/28", "mdy")).toBe("2026-12-28");
    expect(parseDate("31.02.2026", "dmy")).toBeNull();
    // Nobody writes the month first with dots.
    expect(detectDateOrder(["05.03.2026"], "MM/DD/YYYY")).toBe("dmy");
    expect(detectDateOrder(["12.28.2026"])).toBe("mdy");
  });

  test("a file that proves no order: the date format, then the region, then month first", () => {
    const order = (format?: string, region?: string) =>
      detectDateOrder(["05/12/2026"], format, region);
    expect(order("DD/MM/YYYY", "en-US")).toBe("dmy");
    expect(order("MM/DD/YYYY", "fr-FR")).toBe("mdy");
    for (const format of ["YYYY-MM-DD", "", undefined]) {
      expect(order(format, "fr-FR")).toBe("dmy");
      expect(order(format, "en-GB")).toBe("dmy");
      expect(order(format, "sv-SE")).toBe("dmy");
      expect(order(format, "en-US")).toBe("mdy");
      expect(order(format, "not a region")).toBe("mdy");
      expect(order(format, "")).toBe("mdy");
      expect(order(format)).toBe("mdy");
    }
    // The file itself still comes first.
    expect(detectDateOrder(["05/12/2026", "12/28/2026"], "YYYY-MM-DD", "fr-FR")).toBe("mdy");
    expect(detectDateOrder(["05/12/2026", "28/12/2026"], "YYYY-MM-DD", "en-US")).toBe("dmy");
  });

  test("the first date that can be read both ways", () => {
    expect(firstUnprovenDate(["", "2026-12-28", "31/31/2026"], "mdy")).toBeNull();
    expect(firstUnprovenDate(["05/05/2026", " 5-12-26 ", "01/02/2026"], "dmy")).toEqual({
      text: "5-12-26",
      day: "2026-12-05",
    });
    // One date says day first and another month first, so nothing is proven.
    expect(firstUnprovenDate(["28/12/2026", "12/28/2026", "05/12/2026"], "mdy")).toEqual({
      text: "05/12/2026",
      day: "2026-05-12",
    });
  });
});

describe("cellAt", () => {
  test("takes off the apostrophe that exports put before a formula, and no other", () => {
    const cells = ["'=1+1 Trading", " '+49 item ", "'@home", "'-5", "'t Hooft BV", "O'-Neil"];
    expect(cells.map((_, i) => cellAt(cells, i))).toEqual([
      "=1+1 Trading",
      "+49 item",
      "@home",
      "-5",
      "'t Hooft BV",
      "O'-Neil",
    ]);
    expect(cellAt(cells, 9)).toBe("");
  });
});

describe("normHeader", () => {
  test("folds accents, sharp s, and Turkish dotted/dotless i", () => {
    expect(normHeader("Échéance")).toBe("echeance");
    expect(normHeader("Straße")).toBe("strasse");
    expect(normHeader("Fälligkeitsdatum")).toBe("falligkeitsdatum");
    expect(normHeader("Şehir")).toBe("sehir");
    expect(normHeader("Ülke")).toBe("ulke");
    expect(normHeader("İsim / Işık")).toBe("isim isik");
    expect(normHeader("N° TVA")).toBe("n tva");
  });
});

describe("customer CSV header recognition in German, French, Spanish and Turkish", () => {
  const expected = {
    0: "name",
    1: "contact_person",
    2: "email",
    3: "phone",
    4: "address_line1",
    5: "postal_code",
    6: "city",
    7: "country",
    8: "tax_id",
    9: "notes",
  } as const;

  for (const [language, line] of [
    ["German", "Firma;Ansprechpartner;E-Mail;Telefon;Straße;PLZ;Ort;Land;USt-IdNr.;Notizen"],
    ["French", "Société;Contact;E-mail;Téléphone;Adresse;Code postal;Ville;Pays;N° TVA;Notes"],
    [
      "Spanish",
      "Empresa;Contacto;Correo electrónico;Teléfono;Dirección;Código postal;Ciudad;País;NIF;Notas",
    ],
    ["Turkish", "Firma;Yetkili;E-posta;Telefon;Adres;Posta kodu;Şehir;Ülke;Vergi no;Notlar"],
  ] as const) {
    test(`recognizes every ${language} column`, () => {
      expect(suggestCustomerImportMapping(line.split(";"))).toEqual(expected);
    });
  }
});
