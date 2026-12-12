// A customer that is a company has a contact person next to its name: stored
// through the API, kept by clients that do not know the field, and printed
// under the name on invoices, quotes and statements.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice } from "../services/invoice.service";
import { renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import { createQuote } from "../services/quote.service";
import { renderStatementHtml } from "../services/statement.service";
import { listTemplates } from "../services/template.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-customer-contact-person.db";
let app: Hono;
let token: string;

async function authed(path: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${token}`,
  };
  if (opts.method && opts.method !== "GET") headers["Content-Type"] = "application/json";
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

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

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await res.json()) as any).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("customer contact person: API", () => {
  let id: string;

  test("is stored on create and returned", async () => {
    const res = await authed("/api/v1/customers", {
      method: "POST",
      body: JSON.stringify({ name: "Bakkerij De Graaff B.V.", contact_person: "Rick de Graaff" }),
    });
    expect(res.status).toBe(201);
    const created = ((await res.json()) as any).data;
    expect(created.contact_person).toBe("Rick de Graaff");
    id = created.id;

    const got = ((await (await authed(`/api/v1/customers/${id}`)).json()) as any).data;
    expect(got.name).toBe("Bakkerij De Graaff B.V.");
    expect(got.contact_person).toBe("Rick de Graaff");
  });

  test("an update that leaves it out keeps it, an empty one clears it", async () => {
    const kept = await authed(`/api/v1/customers/${id}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Bakkerij De Graaff B.V.", phone: "+31 20 555 0100" }),
    });
    expect(((await kept.json()) as any).data.contact_person).toBe("Rick de Graaff");

    const renamed = await authed(`/api/v1/customers/${id}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Bakkerij De Graaff B.V.", contact_person: "Sanne Visser" }),
    });
    expect(((await renamed.json()) as any).data.contact_person).toBe("Sanne Visser");

    const cleared = await authed(`/api/v1/customers/${id}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Bakkerij De Graaff B.V.", contact_person: "" }),
    });
    expect(((await cleared.json()) as any).data.contact_person).toBeNull();
  });

  test("the list search and the CSV export know it", async () => {
    await authed(`/api/v1/customers/${id}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Bakkerij De Graaff B.V.", contact_person: "Sanne Visser" }),
    });
    const found = ((await (await authed("/api/v1/customers?search=visser")).json()) as any).data;
    expect(found.items.map((c: any) => c.id)).toEqual([id]);

    const csv = await (await authed("/api/v1/customers/export/csv")).text();
    const [header, ...rows] = csv.trim().split("\n");
    expect(header.split(",")[1]).toBe("Contact Person");
    expect(rows.some((row) => row.includes("Sanne Visser"))).toBe(true);
  });

  test("rejects one longer than 255 characters", async () => {
    const res = await authed("/api/v1/customers", {
      method: "POST",
      body: JSON.stringify({ name: "Too long", contact_person: "x".repeat(256) }),
    });
    expect(res.status).toBe(400);
  });

  test("a CSV import maps a contact person column", async () => {
    const res = await authed("/api/v1/customers/import", {
      method: "POST",
      body: JSON.stringify({
        csv: "name,contact_person\nImportfirma GmbH,Anna Schmidt\n",
        mapping: { "0": "name", "1": "contact_person" },
      }),
    });
    expect(((await res.json()) as any).data.created).toBe(1);
    const found = ((await (await authed("/api/v1/customers?search=Importfirma")).json()) as any)
      .data.items[0];
    expect(found.contact_person).toBe("Anna Schmidt");
  });
});

describe("customer contact person: documents", () => {
  const items = [{ description: "Work", quantity: 1, unit_price: 100 }];

  test("every built-in template prints it under the name, on invoices and quotes", () => {
    const customer = createCustomer({ name: "Acme Corp", contact_person: "Dana Whitfield" });
    const templates = listTemplates().filter((t) => t.type === "builtin");
    expect(templates).toHaveLength(5);

    for (const template of templates) {
      const invoice = createInvoice({
        customer_id: customer.id,
        issue_date: "2026-01-01",
        template_id: template.id,
        items,
      });
      const quote = createQuote({
        customer_id: customer.id,
        issue_date: "2026-01-01",
        template_id: template.id,
        items,
      });
      for (const html of [renderInvoiceHtml(invoice.id)!, renderQuoteHtml(quote.id)!]) {
        const name = html.indexOf("Acme Corp</");
        const person = html.indexOf(">Dana Whitfield<");
        expect(name).toBeGreaterThan(-1);
        // Under the name, before anything else of the address.
        expect(person).toBeGreaterThan(name);
        expect(person - name).toBeLessThan(120);
      }
    }
  });

  test("a customer without one gets no empty line, and the value is escaped", () => {
    const plain = createCustomer({ name: "Solo Freelancer" });
    const invoice = createInvoice({ customer_id: plain.id, issue_date: "2026-01-01", items });
    expect(renderInvoiceHtml(invoice.id)!).not.toMatch(/<p>\s*<\/p>/);

    const nasty = createCustomer({ name: "Nasty Ltd", contact_person: "<img src=x onerror=1>" });
    const html = renderInvoiceHtml(
      createInvoice({ customer_id: nasty.id, issue_date: "2026-01-01", items }).id,
    )!;
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("<p>&lt;img src");
  });

  test("the account statement prints it too", () => {
    const customer = createCustomer({ name: "Statement Co", contact_person: "Jo Ledger" });
    const html = renderStatementHtml(customer.id, "2026-01-01", "2026-12-31")!;
    expect(html).toContain("Statement Co");
    expect(html).toContain("Jo Ledger");
  });
});
