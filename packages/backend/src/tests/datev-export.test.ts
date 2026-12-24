import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { DATEV_BUCHUNGSSTAPEL_COLUMNS } from "../services/datev-columns";
import { belegfeld, encodeCp1252, revenueAccount } from "../services/datev-export.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-datev-export.db";
let app: Hono;
let token: string;
let scopedToken: string;
let mixedNumber: string;
let creditNumber: string;

async function authed(path: string, opts: RequestInit = {}, bearer = token) {
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}` };
  if (opts.method && opts.method !== "GET") headers["Content-Type"] = "application/json";
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

async function json(res: Response) {
  return ((await res.json()) as any).data;
}

async function customer(name: string, country: string) {
  return (
    await json(
      await authed("/api/v1/customers", {
        method: "POST",
        body: JSON.stringify({ name, country }),
      }),
    )
  ).id as string;
}

/** Create, finalise and return the final invoice number. */
async function invoice(customerId: string, body: Record<string, unknown>) {
  const inv = await json(
    await authed("/api/v1/invoices", {
      method: "POST",
      body: JSON.stringify({ customer_id: customerId, currency: "EUR", ...body }),
    }),
  );
  expect((await authed(`/api/v1/invoices/${inv.id}/mark-sent`, { method: "POST" })).status).toBe(
    200,
  );
  const done = await json(await authed(`/api/v1/invoices/${inv.id}`));
  return { id: inv.id as string, number: done.invoice_number as string };
}

const DECODER = new TextDecoder("windows-1252");

async function datev(query: string, bearer = token) {
  return authed(`/api/v1/reports/accounting-export/datev?${query}`, {}, bearer);
}

async function lines(query: string) {
  const res = await datev(query);
  expect(res.status).toBe(200);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const body = DECODER.decode(bytes);
  expect(body.endsWith("\r\n")).toBe(true);
  return {
    res,
    bytes,
    rows: body
      .slice(0, -2)
      .split("\r\n")
      .map((l) => l.split(";")),
  };
}

const BASE = "consultant_number=29098&client_number=55003&date_from=2026-01-01&date_to=2026-12-31";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }

  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  updateSettings({ base_currency: "EUR", currency: "EUR" });

  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await login.json()) as any).data.token;

  const adminId = (
    getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }
  ).id;
  scopedToken = createToken(adminId, "datev-customers-only", ["customers:read"]).token;

  const de = await customer("Müller GmbH", "DE");
  const at = await customer("Wien KG", "AT");
  const us = await customer("Acme Inc", "US");

  // 19 % and 7 % lines on one invoice: 100 + 19 and 50 + 3.50 = 172.50.
  const mixed = await invoice(de, {
    issue_date: "2026-03-15",
    due_date: "2026-03-29",
    service_date: "2026-03-10",
    items: [
      { description: "Beratung", quantity: 1, unit_price: 100, tax_rate: 19 },
      { description: "Buch", quantity: 1, unit_price: 50, tax_rate: 7 },
    ],
  });
  mixedNumber = mixed.number;
  await authed(`/api/v1/invoices/${mixed.id}/payments`, {
    method: "POST",
    body: JSON.stringify({ amount: 172.5, payment_date: "2026-04-02", method: "bank_transfer" }),
  });

  await invoice(at, {
    issue_date: "2026-05-02",
    items: [{ description: "Service", quantity: 1, unit_price: 300, tax_rate: 0 }],
  });
  await invoice(us, {
    issue_date: "2026-05-03",
    items: [{ description: "Service", quantity: 1, unit_price: 400, tax_rate: 0 }],
  });

  // A credit note for the mixed invoice, then finalised.
  const cn = await json(
    await authed(`/api/v1/invoices/${mixed.id}/credit-note`, { method: "POST" }),
  );
  getDb().run("UPDATE invoices SET issue_date = '2026-06-01' WHERE id = ?", [cn.id]);
  expect((await authed(`/api/v1/invoices/${cn.id}/mark-sent`, { method: "POST" })).status).toBe(
    200,
  );
  creditNumber = (await json(await authed(`/api/v1/invoices/${cn.id}`))).invoice_number;

  // A draft and an invoice from the year before stay out.
  await json(
    await authed("/api/v1/invoices", {
      method: "POST",
      body: JSON.stringify({
        customer_id: de,
        issue_date: "2026-07-01",
        items: [{ description: "Draft", quantity: 1, unit_price: 999, tax_rate: 19 }],
      }),
    }),
  );
  await invoice(de, {
    issue_date: "2025-12-30",
    items: [{ description: "Old", quantity: 1, unit_price: 10, tax_rate: 19 }],
  });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("DATEV file format", () => {
  test("header, column line, file name and content type", async () => {
    const { res, rows } = await lines(BASE);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=windows-1252");
    expect(res.headers.get("Content-Disposition")).toContain(
      'filename="EXTF_Buchungsstapel_Rechnungen_20260101_20261231.csv"',
    );
    const h = rows[0];
    expect(h.length).toBe(31);
    expect(h.slice(0, 5)).toEqual(['"EXTF"', "700", "21", '"Buchungsstapel"', "13"]);
    expect(h[5]).toMatch(/^\d{17}$/);
    expect(h.slice(10, 16)).toEqual(["29098", "55003", "20260101", "4", "20260101", "20261231"]);
    expect(h[21]).toBe('"EUR"');
    expect(h[26]).toBe('"03"');
    expect(rows[1]).toEqual([...DATEV_BUCHUNGSSTAPEL_COLUMNS]);
    expect(rows[1].length).toBe(125);
    for (const r of rows.slice(2)) expect(r.length).toBe(125);
  });

  test("umlauts are single cp1252 bytes", () => {
    expect([...encodeCp1252("Müller €")]).toEqual([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x20, 0x80]);
    expect([...encodeCp1252("日")]).toEqual([0x3f]);
  });

  test("the customer name reaches the file as cp1252", async () => {
    const { bytes } = await lines(BASE);
    const needle = encodeCp1252('"Müller GmbH"');
    const hay = Array.from(bytes).join(",");
    expect(hay).toContain(Array.from(needle).join(","));
  });

  test("Belegfeld 1 keeps DATEV's characters and 36 at most", () => {
    expect(belegfeld("INV 2026.001")).toBe('"INV-2026-001"');
    expect(belegfeld("A".repeat(40))).toBe(`"${"A".repeat(36)}"`);
  });
});

describe("DATEV invoice bookings", () => {
  test("a mixed-rate invoice splits by rate and sums to its total", async () => {
    const { rows } = await lines(BASE);
    const mine = rows.slice(2).filter((r) => r[10] === `"${mixedNumber}"` && r[1] === '"S"');
    expect(mine.map((r) => [r[0], r[6], r[7]])).toEqual([
      ["119,00", "10000", "8400"],
      ["53,50", "10000", "8300"],
    ]);
    const r = mine[0];
    expect(r[2]).toBe('"EUR"');
    expect(r[9]).toBe("1503");
    expect(r[13]).toBe('"Müller GmbH"');
    expect(r[114]).toBe("10032026");
    expect(r[115]).toBe("15032026");
    expect(r[116]).toBe("29032026");
  });

  test("a credit note reverses on the Haben side", async () => {
    const { rows } = await lines(BASE);
    const cn = rows.slice(2).filter((r) => r[10] === `"${creditNumber}"`);
    expect(cn.map((r) => [r[0], r[1], r[7]])).toEqual([
      ["119,00", '"H"', "8400"],
      ["53,50", '"H"', "8300"],
    ]);
    expect(cn[0][9]).toBe("0106");
  });

  test("0 % goes to the EU or third-country account by customer country", async () => {
    const { rows } = await lines(BASE);
    const amounts = rows.slice(2).map((r) => `${r[0]}:${r[7]}`);
    expect(amounts).toContain("300,00:8336");
    expect(amounts).toContain("400,00:8338");
  });

  test("drafts and other fiscal years stay out", async () => {
    const { rows } = await lines(BASE);
    expect(rows.slice(2).some((r) => r[0] === "999,00" || r[0] === "11,90")).toBe(false);
    expect(rows.length - 2).toBe(6);
  });

  test("SKR04 uses the 4xxx revenue accounts", async () => {
    const { rows } = await lines(`${BASE}&chart=04`);
    expect(rows[0][26]).toBe('"04"');
    const accounts = new Set(rows.slice(2).map((r) => r[7]));
    expect([...accounts].sort()).toEqual(["4300", "4336", "4338", "4400"]);
  });

  test("account length 5 widens the debtor default", async () => {
    const { rows } = await lines(`${BASE}&account_length=5`);
    expect(rows[0][13]).toBe("5");
    expect(rows[2][6]).toBe("100000");
  });

  test("revenue account rules", () => {
    expect(revenueAccount("03", 0, "DE", true)).toBe(8195);
    expect(revenueAccount("04", 0, "DE", true)).toBe(4185);
    expect(revenueAccount("03", 0, "DE", false)).toBe(8200);
    expect(revenueAccount("03", 16, "DE", false)).toBe(8200);
    expect(revenueAccount("03", 0, "fr", false)).toBe(8336);
  });
});

describe("DATEV payment bookings", () => {
  test("payments book bank against the debtor with the invoice number", async () => {
    const { res, rows } = await lines(`${BASE}&dataset=payments`);
    expect(res.headers.get("Content-Disposition")).toContain("EXTF_Buchungsstapel_Zahlungen_");
    expect(rows[0][16]).toBe('"Inkvoice Zahlungen"');
    const body = rows.slice(2);
    expect(body.length).toBe(1);
    expect([body[0][0], body[0][1], body[0][6], body[0][7], body[0][9], body[0][10]]).toEqual([
      "172,50",
      '"S"',
      "1200",
      "10000",
      "0204",
      `"${mixedNumber}"`,
    ]);
  });
});

describe("DATEV validation and access", () => {
  test("a range across two fiscal years is refused", async () => {
    const res = await datev(
      "consultant_number=29098&client_number=55003&date_from=2025-12-01&date_to=2026-01-31",
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain("one fiscal year");
  });

  test("a fiscal year starting in July allows July to June", async () => {
    updateSettings({ fiscal_year_start_month: "7" });
    try {
      const ok = await datev(
        "consultant_number=29098&client_number=55003&date_from=2025-07-01&date_to=2026-06-30",
      );
      expect(ok.status).toBe(200);
      const h = DECODER.decode(new Uint8Array(await ok.arrayBuffer())).split(";");
      expect(h[12]).toBe("20250701");
    } finally {
      updateSettings({ fiscal_year_start_month: "1" });
    }
  });

  test("a missing Beraternummer is refused", async () => {
    const res = await datev("client_number=55003&date_from=2026-01-01&date_to=2026-12-31");
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain("Beraternummer");
  });

  test("a debtor account of the wrong length is refused", async () => {
    const res = await datev(`${BASE}&debtor_account=1000`);
    expect(res.status).toBe(400);
  });

  test("a base currency other than EUR is refused", async () => {
    updateSettings({ base_currency: "USD" });
    try {
      const res = await datev(BASE);
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).error).toContain("EUR");
    } finally {
      updateSettings({ base_currency: "EUR" });
    }
  });

  test("every refusal says which option it is about", async () => {
    const problem = async (query: string) => {
      const res = await datev(query);
      expect(res.status).toBe(400);
      const { code, data } = (await res.json()) as any;
      expect(code).toBe("DATEV_OPTIONS");
      return data;
    };
    const year = "date_from=2026-01-01&date_to=2026-12-31";
    const numbers = "consultant_number=29098&client_number=55003";
    expect(await problem(numbers)).toEqual({ problem: "range" });
    expect(await problem(`${numbers}&date_from=2026-02-01&date_to=2026-01-01`)).toEqual({
      problem: "range_order",
    });
    expect(await problem(`${numbers}&date_from=2025-12-01&date_to=2026-01-31`)).toEqual({
      problem: "fiscal_year",
    });
    expect(await problem(`client_number=55003&${year}`)).toEqual({ problem: "consultant" });
    expect(await problem(`consultant_number=29098&${year}`)).toEqual({ problem: "client" });
    expect(await problem(`${BASE}&account_length=9`)).toEqual({ problem: "length" });
    expect(await problem(`${BASE}&debtor_account=1000`)).toEqual({ problem: "debtor", digits: 5 });
    expect(await problem(`${BASE}&bank_account=12000`)).toEqual({ problem: "bank", digits: 4 });
    updateSettings({ base_currency: "USD" });
    try {
      expect(await problem(BASE)).toEqual({ problem: "currency" });
    } finally {
      updateSettings({ base_currency: "EUR" });
    }
  });

  test("a token without invoice export rights is refused", async () => {
    const res = await datev(BASE, scopedToken);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("EXTF");
  });
});
