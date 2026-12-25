import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createExpense } from "../services/expense.service";
import { buildInvoiceContext } from "../services/pdf.service";
import { runRecurringExpense } from "../services/recurring-expense.service";
import { round2 } from "../utils/currency";
import { resetEnvCache } from "../utils/env";
import { sniffUploadType } from "../utils/uploaded-file";
import { buildXmlInvoiceData } from "../xml/build-data";
import { getProfile } from "../xml/profile-registry";

const TEST_DB = "./data/test-expenses.db";
let app: Hono;
let token: string;

async function authed(path: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${token}`,
  };
  if (!(opts.body instanceof FormData) && opts.method && opts.method !== "GET") {
    headers["Content-Type"] = "application/json";
  }
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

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

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  const data = (await res.json()) as any;
  token = data.data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("Expenses", () => {
  let expenseId: string;
  let taxId: string;
  let customerId: string;

  test("setup: tax definition + customer exist", async () => {
    const taxRes = await authed("/api/v1/tax-definitions");
    const taxData = (await taxRes.json()) as any;
    expect(taxData.success).toBe(true);
    expect(taxData.data.length).toBeGreaterThan(0);
    taxId = taxData.data[0].id;

    const custRes = await authed("/api/v1/customers", {
      method: "POST",
      body: JSON.stringify({ name: "Expense Client", email: "ec@example.com" }),
    });
    customerId = ((await custRes.json()) as any).data.id;
  });

  test("create expense computes tax and total", async () => {
    const taxRes = await authed(`/api/v1/tax-definitions`);
    const rate = ((await taxRes.json()) as any).data.find((t: any) => t.id === taxId).rate;

    const res = await authed("/api/v1/expenses", {
      method: "POST",
      body: JSON.stringify({
        vendor: "Acme Supplies",
        category: "Office",
        expense_date: "2026-05-01",
        amount: 100,
        tax_id: taxId,
        currency: "USD",
      }),
    });
    expect(res.status).toBe(201);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expenseId = data.data.id;
    expect(data.data.tax_rate).toBe(rate);
    expect(data.data.tax_amount).toBeCloseTo((100 * rate) / 100, 2);
    expect(data.data.total).toBeCloseTo(100 + (100 * rate) / 100, 2);
  });

  test("list and filter by billable", async () => {
    const all = await authed("/api/v1/expenses");
    const allData = (await all.json()) as any;
    expect(allData.data.total).toBe(1);

    const billable = await authed("/api/v1/expenses?billable=true");
    expect(((await billable.json()) as any).data.total).toBe(0);
  });

  test("update expense to billable + linked customer", async () => {
    const res = await authed(`/api/v1/expenses/${expenseId}`, {
      method: "PUT",
      body: JSON.stringify({
        vendor: "Acme Supplies",
        category: "Office",
        expense_date: "2026-05-01",
        amount: 100,
        tax_id: taxId,
        currency: "USD",
        customer_id: customerId,
        is_billable: 1,
      }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.data.is_billable).toBe(1);
    expect(data.data.customer_id).toBe(customerId);
  });

  test("rebill creates an invoice and stamps the expense", async () => {
    const res = await authed(`/api/v1/expenses/${expenseId}/rebill`, { method: "POST" });
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    const invoiceId = data.data.invoice_id;
    expect(invoiceId).toBeTruthy();

    const inv = await authed(`/api/v1/invoices/${invoiceId}`);
    const invData = (await inv.json()) as any;
    expect(invData.data.customer_id).toBe(customerId);
    expect(invData.data.items.length).toBe(1);
    expect(invData.data.items[0].unit_price).toBe(100);
    expect(invData.data.items[0].description).toBe("Acme Supplies: Office");

    // Second rebill must fail (already billed).
    const again = await authed(`/api/v1/expenses/${expenseId}/rebill`, { method: "POST" });
    expect(again.status).toBe(409);
  });

  test("expenses-by-category report", async () => {
    const res = await authed("/api/v1/reports/expenses-by-category");
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    const office = data.data.rows.find((r: any) => r.category === "Office");
    expect(office).toBeTruthy();
    expect(office.count).toBe(1);
    expect(data.data.total).toBeGreaterThan(0);
  });

  test("profit-loss report subtracts expenses from revenue", async () => {
    const res = await authed("/api/v1/reports/profit-loss");
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.data.expenses).toBeGreaterThan(0);
    expect(data.data.net).toBe(data.data.revenue - data.data.expenses);
  });

  test("dashboard stats expose total_expenses and net_income", async () => {
    const res = await authed("/api/v1/dashboard/stats");
    const data = (await res.json()) as any;
    expect(data.data.total_expenses).toBeGreaterThan(0);
    expect(data.data.net_income).toBe(data.data.total_revenue - data.data.total_expenses);
  });

  test("CSV export includes the expense", async () => {
    const res = await authed("/api/v1/expenses/export/csv");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Acme Supplies");
  });

  test("delete expense", async () => {
    const res = await authed(`/api/v1/expenses/${expenseId}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const after = await authed("/api/v1/expenses");
    expect(((await after.json()) as any).data.total).toBe(0);
  });
});

describe("Expense receipts", () => {
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const PDF = new TextEncoder().encode("%PDF-1.4\n%receipt\n");

  async function newExpense(): Promise<string> {
    const res = await authed("/api/v1/expenses", {
      method: "POST",
      body: JSON.stringify({ vendor: "Receipt Shop", expense_date: "2026-05-01", amount: 12 }),
    });
    return ((await res.json()) as any).data.id;
  }

  function upload(
    id: string,
    bytes: Uint8Array<ArrayBuffer>,
    name: string,
    type: string,
    field = "file",
  ) {
    const form = new FormData();
    form.append(field, new File([bytes], name, { type }));
    return authed(`/api/v1/expenses/${id}/receipt`, { method: "POST", body: form });
  }

  test("uploads, serves, replaces and deletes a receipt", async () => {
    const id = await newExpense();

    const up = await upload(id, PNG, "lunch.png", "image/png");
    expect(up.status).toBe(201);
    const upData = ((await up.json()) as any).data;
    expect(upData.id).toBe(id);
    expect(upData.receipt_reference).toBe("lunch.png");
    expect(upData.has_receipt).toBe(1);
    expect(upData.receipt).toMatchObject({
      file_name: "lunch.png",
      content_type: "image/png",
      size: PNG.length,
    });

    const list = await authed("/api/v1/expenses?search=Receipt%20Shop");
    const row = ((await list.json()) as any).data.items.find((e: any) => e.id === id);
    expect(row.has_receipt).toBe(1);

    const get = await authed(`/api/v1/expenses/${id}/receipt`);
    expect(get.status).toBe(200);
    expect(get.headers.get("content-type")).toBe("image/png");
    expect(get.headers.get("x-content-type-options")).toBe("nosniff");
    expect(get.headers.get("content-disposition")).toContain("inline");
    expect(get.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(PNG);

    const dl = await authed(`/api/v1/expenses/${id}/receipt?download=1`);
    expect(dl.headers.get("content-disposition")).toContain("attachment");

    // Replace with a PDF; the type comes from the bytes, not the label.
    const re = await upload(id, PDF, "invoice.pdf", "application/octet-stream", "receipt");
    expect(re.status).toBe(201);
    const reData = ((await re.json()) as any).data;
    expect(reData.receipt.content_type).toBe("application/pdf");
    expect(reData.receipt_reference).toBe("invoice.pdf");

    // A browser's PDF viewer shows nothing in a sandboxed document, so an
    // inline PDF is the one response without `sandbox`.
    const pdf = await authed(`/api/v1/expenses/${id}/receipt`);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("x-content-type-options")).toBe("nosniff");
    expect(pdf.headers.get("content-security-policy")).toBe("default-src 'none'");
    const pdfDl = await authed(`/api/v1/expenses/${id}/receipt?download=1`);
    expect(pdfDl.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    const del = await authed(`/api/v1/expenses/${id}/receipt`, { method: "DELETE" });
    expect(del.status).toBe(200);
    const delData = ((await del.json()) as any).data;
    expect(delData.receipt).toBeNull();
    expect(delData.has_receipt).toBe(0);
    expect(delData.receipt_reference).toBeNull();

    expect((await authed(`/api/v1/expenses/${id}/receipt`)).status).toBe(404);
    expect((await authed(`/api/v1/expenses/${id}/receipt`, { method: "DELETE" })).status).toBe(404);
  });

  test("an expense edit that omits receipt_reference keeps it", async () => {
    const id = await newExpense();
    await upload(id, PNG, "kept.png", "image/png");
    const put = await authed(`/api/v1/expenses/${id}`, {
      method: "PUT",
      body: JSON.stringify({ vendor: "Renamed", expense_date: "2026-05-02", amount: 15 }),
    });
    const data = ((await put.json()) as any).data;
    expect(data.vendor).toBe("Renamed");
    expect(data.receipt_reference).toBe("kept.png");
  });

  test("deleting a receipt keeps a hand-typed reference", async () => {
    const id = await newExpense();
    await upload(id, PNG, "scan.png", "image/png");
    await authed(`/api/v1/expenses/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        expense_date: "2026-05-01",
        amount: 12,
        receipt_reference: "Box 4, folder 2",
      }),
    });
    await authed(`/api/v1/expenses/${id}/receipt`, { method: "DELETE" });
    const get = await authed(`/api/v1/expenses/${id}`);
    expect(((await get.json()) as any).data.receipt_reference).toBe("Box 4, folder 2");
  });

  test("rejects files that are not JPEG, PNG, HEIC or PDF", async () => {
    const id = await newExpense();
    const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    const res = await upload(id, html, "evil.png", "image/png");
    expect(res.status).toBe(400);
    expect((await authed(`/api/v1/expenses/${id}/receipt`)).status).toBe(404);
  });

  test("rejects a missing file, an empty file and an oversized file", async () => {
    const id = await newExpense();
    const none = await authed(`/api/v1/expenses/${id}/receipt`, {
      method: "POST",
      body: new FormData(),
    });
    expect(none.status).toBe(400);

    expect((await upload(id, new Uint8Array(0), "empty.png", "image/png")).status).toBe(400);

    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PNG);
    expect((await upload(id, big, "big.png", "image/png")).status).toBe(413);
  });

  test("returns 404 for an unknown expense", async () => {
    const res = await upload("does-not-exist", PNG, "x.png", "image/png");
    expect(res.status).toBe(404);
    expect((await authed("/api/v1/expenses/does-not-exist/receipt")).status).toBe(404);
  });

  test("requires authentication", async () => {
    const id = await newExpense();
    const res = await app.request(`/api/v1/expenses/${id}/receipt`);
    expect(res.status).toBe(401);
  });

  test("deleting the expense removes its receipt", async () => {
    const id = await newExpense();
    await upload(id, PNG, "gone.png", "image/png");
    const del = await authed(`/api/v1/expenses/${id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    const row = getDb()
      .query("SELECT COUNT(*) as c FROM expense_receipts WHERE expense_id = ?")
      .get(id) as { c: number };
    expect(row.c).toBe(0);
  });

  test("sniffUploadType recognises each accepted format", () => {
    expect(sniffUploadType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffUploadType(PNG)).toBe("image/png");
    expect(sniffUploadType(PDF)).toBe("application/pdf");
    const heic = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode("ftypheic")]);
    expect(sniffUploadType(heic)).toBe("image/heic");
    const mp4 = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode("ftypisom")]);
    expect(sniffUploadType(mp4)).toBeNull();
    expect(sniffUploadType(new TextEncoder().encode("GIF89a"))).toBeNull();
  });
});

describe("Expense rules and suggestions", () => {
  const post = (body: Record<string, unknown>) =>
    authed("/api/v1/expenses", { method: "POST", body: JSON.stringify(body) });

  test("an amount of 0 is refused", async () => {
    const res = await post({ vendor: "Zero", expense_date: "2026-05-01", amount: 0 });
    expect(res.status).toBe(400);
  });

  test("a billable expense needs a customer", async () => {
    const res = await post({
      vendor: "Nobody",
      expense_date: "2026-05-01",
      amount: 10,
      is_billable: 1,
    });
    expect(res.status).toBe(400);
  });

  test("what was paid is kept to the cent, also through later edits", async () => {
    const vat = getDb()
      .query("INSERT INTO tax_definitions (name, rate) VALUES ('MwSt.', 19) RETURNING id")
      .get() as { id: string };
    const bill = { vendor: "Fuel", expense_date: "2026-05-01", amount: 8.45, tax_id: vat.id };
    const send = async (method: string, path: string, body: object) => {
      const res = await authed(`/api/v1/expenses${path}`, { method, body: JSON.stringify(body) });
      expect(res.ok).toBe(true);
      const { id, amount, tax_amount, total } = ((await res.json()) as any).data;
      return { id, sum: [amount, tax_amount, total] };
    };
    const worked = [8.45, 1.61, 10.06];
    const paid = [8.45, 1.6, 10.05];
    // Without it, further off, no number, or for an expense without a tax: as ever.
    for (const total of [undefined, 10.04, 12, -10.06, "10.05", null]) {
      expect((await send("POST", "", { ...bill, total })).sum).toEqual(worked);
    }
    const untaxed = await send("POST", "", { ...bill, tax_id: null, total: 8.46 });
    expect(untaxed.sum).toEqual([8.45, 0, 8.45]);

    const { id, sum } = await send("POST", "", { ...bill, total: 10.05 });
    expect(sum).toEqual(paid);
    const put = async (body: object) => (await send("PUT", `/${id}`, { ...bill, ...body })).sum;
    expect(await put({ notes: "Sent by the app, which knows no total" })).toEqual(paid);
    expect(await put({ total: 12 })).toEqual(paid);
    expect(await put({ amount: 100 })).toEqual([100, 19, 119]);
    expect(await put({})).toEqual(worked);
    expect(await put({ total: 10.05 })).toEqual(paid);
    expect(await put({ tax_id: null })).toEqual([8.45, 0, 8.45]);
    // Another rate for the same tax is another tax.
    await put({ total: 10.05 });
    getDb().run("UPDATE tax_definitions SET rate = 20 WHERE id = ?", [vat.id]);
    expect(await put({})).toEqual([8.45, 1.69, 10.14]);
  });

  test("every total up to 300 comes out as it was paid", () => {
    for (const rate of [5.5, 7, 8.1, 19, 20, 21]) {
      const { id: tax_id } = getDb()
        .query("INSERT INTO tax_definitions (name, rate) VALUES ('Any', ?) RETURNING id")
        .get(rate) as { id: string };
      getDb().run("BEGIN");
      for (let cents = 1; cents <= 30_000; cents += 7) {
        const total = cents / 100;
        const amount = round2(total / (1 + rate / 100));
        const made = createExpense({ expense_date: "2026-05-01", amount, tax_id, total });
        expect([made.total, round2(made.amount + made.tax_amount)]).toEqual([total, total]);
      }
      getDb().run("ROLLBACK");
    }
  });

  test("suggests categories and vendors used before, most used first, one per spelling", async () => {
    for (const [vendor, category] of [
      ["Hetzner", "Hosting"],
      ["hetzner", "hosting"],
      ["Hetzner", "Hosting"],
      ["Deutsche Bahn", "Travel"],
      ["  ", ""],
      ["İnşaat A.Ş.", ""],
      ["inşaat a.ş.", ""],
      ["İnşaat A.Ş.", ""],
    ]) {
      const res = await post({ vendor, category, expense_date: "2026-06-01", amount: 5 });
      expect(res.status).toBe(201);
    }
    const res = await authed("/api/v1/expenses/suggestions");
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as {
      data: { categories: string[]; vendors: string[] };
    };
    expect(data.categories.filter((c) => c.toLowerCase() === "hosting")).toEqual(["Hosting"]);
    expect(data.categories.indexOf("Hosting")).toBeLessThan(data.categories.indexOf("Travel"));
    expect(data.vendors.filter((v) => v.toLowerCase() === "hetzner")).toEqual(["Hetzner"]);
    expect(data.vendors.filter((v) => v.endsWith("ş.") || v.endsWith("Ş."))).toEqual([
      "İnşaat A.Ş.",
    ]);
    expect(data.vendors).toContain("Deutsche Bahn");
    expect(data.vendors).not.toContain("");
  });
});

describe("Mileage", () => {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await authed(`/api/v1${path}`, { method, body: JSON.stringify(body) });
    return { status: res.status, ...((await res.json()) as any) };
  };
  const drive = { vendor: "Own car", description: "Izmir to Manisa", expense_date: "2026-12-01" };
  const add = (body: Record<string, unknown>) => call("POST", "/expenses", { ...drive, ...body });
  const mileage = (e: any) => [e.amount, e.distance, e.distance_unit, e.distance_rate];

  test("the server works out the amount, rounded like a line of an invoice", async () => {
    const { data } = await add({ distance: 12.7, distance_unit: "km", distance_rate: 0.38 });
    expect(mileage(data)).toEqual([4.83, 12.7, "km", 0.38]);
    expect(data.total).toBe(4.83);
    // Half a cent goes up: 12.5 x 0.3004 = 3.755.
    const half = await add({ distance: 12.5, distance_unit: "mi", distance_rate: 0.3004 });
    expect(mileage(half.data)).toEqual([3.76, 12.5, "mi", 0.3004]);
    // The amount can be there too, when it is the right one.
    expect((await add({ distance: 10, distance_rate: 0.3, amount: 3 })).status).toBe(201);
    expect(await add({ distance: 10, distance_rate: 0.3, amount: 4 })).toMatchObject({
      status: 400,
      errors: { amount: ["Distance times rate is 3, not 4"] },
    });
  });

  test("a distance or a rate that makes no amount is refused", async () => {
    for (const body of [
      { distance: 0, distance_rate: 0.3 },
      { distance: -5, distance_rate: 0.3 },
      { distance: 5, distance_rate: 0 },
      { distance: 0.01, distance_rate: 0.1 },
      { distance: 5, distance_unit: "league", distance_rate: 0.3 },
      { distance_rate: 0.3 },
      {},
    ]) {
      expect((await add(body)).status).toBe(400);
    }
  });

  test("the unit and the rate are those of Settings when they are left out", async () => {
    expect((await add({ distance: 100 })).errors.distance_rate).toHaveLength(1);
    await call("PUT", "/settings", { mileage_unit: "mi", mileage_rate: "0.7" });
    const { data } = await add({ distance: 100 });
    expect(mileage(data)).toEqual([70, 100, "mi", 0.7]);
    // It is in the business currency, and says nothing about another one.
    expect((await add({ distance: 100, currency: "CHF" })).status).toBe(400);
    // A default that changes later changes no expense, also when that one is edited.
    await call("PUT", "/settings", { mileage_unit: "km", mileage_rate: "0.4" });
    const edited = await call("PUT", `/expenses/${data.id}`, { ...drive, distance: 200 });
    expect(mileage(edited.data)).toEqual([140, 200, "mi", 0.7]);
    await call("PUT", "/settings", { mileage_unit: "", mileage_rate: "" });
  });

  test("a client that knows no mileage keeps it, until it changes the amount", async () => {
    const { data } = await add({ distance: 120, distance_unit: "km", distance_rate: 0.3 });
    const put = (body: Record<string, unknown>) =>
      call("PUT", `/expenses/${data.id}`, { ...drive, ...body });
    expect(mileage((await put({ amount: 36, notes: "Read" })).data)).toEqual([36, 120, "km", 0.3]);
    expect(mileage((await put({ amount: 40 })).data)).toEqual([40, null, null, null]);
    // And back, and out of it on purpose.
    const again = await put({ distance: 120, distance_unit: "km", distance_rate: 0.3 });
    expect(mileage(again.data)).toEqual([36, 120, "km", 0.3]);
    // What GET returns can be sent back.
    const sent = await call("PUT", `/expenses/${data.id}`, again.data);
    expect(mileage(sent.data)).toEqual([36, 120, "km", 0.3]);
    expect(mileage((await put({ distance: null, amount: 36 })).data)).toEqual([
      36,
      null,
      null,
      null,
    ]);
    expect((await put({ distance: null })).status).toBe(400);
  });

  test("billing makes a line of the distance at the rate, in the language of the invoice", async () => {
    const customer = await call("POST", "/customers", { name: "Kunde", language: "de-DE" });
    const billed = async (body: Record<string, unknown>) => {
      const { data } = await add({ customer_id: customer.data.id, is_billable: 1, ...body });
      const { data: rebilled } = await call("POST", `/expenses/${data.id}/rebill`);
      const { data: invoice } = await call("GET", `/invoices/${rebilled.invoice_id}`);
      expect(invoice.total).toBe(data.total);
      const [{ quantity, unit, unit_price, description }] = invoice.items;
      const [line] = buildInvoiceContext(invoice.id)!.items;
      const codes = ["ubl-peppol", "facturx-zugferd"].map(
        (id) =>
          getProfile(id)!
            .generateXml(buildXmlInvoiceData(invoice.id))
            .match(/unitCode="(\w+)"/)?.[1],
      );
      return { line: [quantity, unit, unit_price, description], printed: line.unit, codes };
    };
    expect(await billed({ distance: 120, distance_unit: "km", distance_rate: 0.3 })).toEqual({
      line: [120, "distance_km", 0.3, "Own car: Izmir to Manisa"],
      printed: "km",
      codes: ["KMT", "KMT"],
    });
    expect(await billed({ distance: 12.5, distance_unit: "mi", distance_rate: 0.3004 })).toEqual({
      line: [12.5, "distance_mi", 0.3004, "Own car: Izmir to Manisa"],
      printed: "Meile",
      codes: ["SMI", "SMI"],
    });
  });

  test("a schedule made from one copies the amount only", async () => {
    const { data } = await add({ distance: 10, distance_unit: "km", distance_rate: 0.3 });
    const first = await call("POST", "/recurring-expenses", {
      expense_id: data.id,
      frequency: "yearly",
    });
    expect(first.data).toMatchObject({ amount: 3 });
    expect(first.data).not.toHaveProperty("distance");
    getDb().run("UPDATE recurring_expenses SET next_run_date = '2026-12-02'");
    runRecurringExpense(first.data.id);
    const [made] = getDb()
      .query("SELECT * FROM expenses WHERE expense_date = '2026-12-02'")
      .all() as any[];
    expect(mileage(made)).toEqual([3, null, null, null]);
    expect(mileage((await call("GET", `/expenses/${data.id}`)).data)).toEqual([3, 10, "km", 0.3]);
  });

  test("the CSV export has the distance", async () => {
    const csv = await (await authed("/api/v1/expenses/export/csv?search=Own")).text();
    expect(csv.split("\n")[0].trim()).toEndWith("Receipt,Distance,Distance Unit,Distance Rate");
    expect(csv).toContain(",12.7,km,0.38");
  });
});
