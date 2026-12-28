// A quote's link and the link of a customer's portal need no sign-in, so whoever
// has one acts as the customer. Only somebody who may do the same in their own
// name is told one: not a Viewer, not the outside accountant, not a token
// without the scopes.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { renderQuoteHtml } from "../services/pdf.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-public-link-access.db";
const TEMPLATE = "<html><body>{{#qr}}QR {{url}}{{/qr}}</body></html>";

let app: Hono;
let ownerId = "";
let customerId = "";
let quoteId = "";
let invoiceId = "";
let quoteLink = "";
let portalLink = "";
const people: Record<string, string> = {};

// Hands the page back instead of printing it, so that a test can read the "PDF".
const renderer = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const page = (await req.formData()).get("files") as File;
    return new Response(`%PDF-1.7\n${await page.text()}`, {
      headers: { "Content-Type": "application/pdf" },
    });
  },
});

const removeDb = () => {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "publiclinkaccesspass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.PDF_RENDERER_URL = `http://127.0.0.1:${renderer.port}`;
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  updateSettings({ pdf_qr_code_enabled: "true", public_url: "https://billing.example" });

  const db = getDb();
  ownerId = (db.query("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id;
  people.owner = await signToken({ sub: ownerId, username: "admin", is_admin: true });
  for (const role of ["Admin", "Accountant", "Viewer", "ExternalAccountant"]) {
    db.run(
      "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES (?, ?, 'x', 0, 1, ?)",
      [role, role, role],
    );
    people[role] = await signToken({ sub: role, username: role, is_admin: false });
  }
  db.run("INSERT INTO templates (id, name, html_content) VALUES ('qr', 'QR', ?)", [TEMPLATE]);

  const created = async (path: string, body: unknown) =>
    (await data(await call(people.owner, "POST", path, body))).id as string;
  customerId = await created("/customers", { name: "Acme" });
  const document = {
    customer_id: customerId,
    issue_date: "2026-11-03",
    template_id: "qr",
    items: [{ description: "Work", quantity: 1, unit_price: 500 }],
  };
  quoteId = await created("/quotes", document);
  invoiceId = await created("/invoices", document);
  quoteLink = (await data(await call(people.owner, "POST", `/quotes/${quoteId}/publish`)))
    .share_token;
  await call(people.owner, "POST", `/invoices/${invoiceId}/mark-sent`);
  await call(people.owner, "POST", `/invoices/${invoiceId}/publish`);
  portalLink = (await data(await call(people.owner, "POST", `/customers/${customerId}/portal`)))
    .token;
  expect(quoteLink).toBeString();
  expect(portalLink).toBeString();
});

afterAll(() => {
  renderer.stop(true);
  delete process.env.PDF_RENDERER_URL;
  resetEnvCache();
  closeDatabase();
  removeDb();
});

function call(bearer: string, method: string, path: string, body?: unknown) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function data(res: Response): Promise<any> {
  expect(res.ok).toBe(true);
  return ((await res.json()) as { data: unknown }).data;
}

/** What a request with this bearer is told of the quote's link, wherever it could be. */
async function quoteLinks(bearer: string) {
  const list = await data(await call(bearer, "GET", "/quotes"));
  const preview = await call(bearer, "GET", `/quotes/${quoteId}/preview`);
  expect(preview.status).toBe(200);
  const pdf = await call(bearer, "GET", `/quotes/${quoteId}/pdf`);
  expect(pdf.status).toBe(200);
  return {
    list: list.items.find((quote: { id: string }) => quote.id === quoteId).share_token,
    one: (await data(await call(bearer, "GET", `/quotes/${quoteId}`))).share_token,
    preview: (await preview.text()).includes(quoteLink),
    pdf: (await pdf.text()).includes(quoteLink),
  };
}

const token = (scopes: string[], userId = ownerId) => createToken(userId, "link", scopes).token;

describe("a quote's link", () => {
  const told = () => ({ list: quoteLink, one: quoteLink, preview: true, pdf: true });
  const untold = { list: null, one: null, preview: false, pdf: false };

  for (const role of ["owner", "Admin", "Accountant"]) {
    test(`goes to: ${role}`, async () => {
      expect(await quoteLinks(people[role])).toEqual(told());
    });
  }

  for (const role of ["Viewer", "ExternalAccountant"]) {
    test(`stays away from: ${role}`, async () => {
      expect(await quoteLinks(people[role])).toEqual(untold);
    });
  }

  test("goes to a token that may change quotes", async () => {
    for (const scopes of [[], ["quotes:write"]]) {
      expect(await quoteLinks(token(scopes))).toEqual(told());
    }
    for (const scopes of [["quotes:read"], ["quotes:read", "invoices:write", "customers:write"]]) {
      expect(await quoteLinks(token(scopes))).toEqual(untold);
    }
    // A token can do what its owner can, and no more.
    expect((await quoteLinks(token([], "Viewer"))).one).toBeNull();
  });

  test("a leftover grant opens it for a Viewer, and not for the outside accountant", async () => {
    const grant = (id: string) =>
      getDb().run(
        "INSERT INTO user_permissions (id, user_id, resource, action) VALUES (?, ?, 'invoices', 'update')",
        [`grant-${id}`, id],
      );
    grant("Viewer");
    grant("ExternalAccountant");
    try {
      expect((await quoteLinks(people.Viewer)).one).toBe(quoteLink);
      expect((await quoteLinks(people.ExternalAccountant)).one).toBeNull();
    } finally {
      getDb().run("DELETE FROM user_permissions WHERE id LIKE 'grant-%'");
    }
  });

  test("the QR code stays on the customer's copies", async () => {
    // What the email attaches, and what the quote's own page shows.
    expect(renderQuoteHtml(quoteId)).toContain(quoteLink);
    const page = await app.request(`/api/v1/public/quotes/${quoteLink}/preview`);
    expect(await page.text()).toContain(quoteLink);
  });

  test("an invoice's link goes to everybody who may read invoices", async () => {
    for (const role of ["Viewer", "ExternalAccountant"]) {
      const invoice = await data(await call(people[role], "GET", `/invoices/${invoiceId}`));
      expect(invoice.share_token).toBeString();
    }
  });
});

describe("the link of a customer's portal", () => {
  const asked = async (bearer: string) => {
    const customer = await data(await call(bearer, "GET", `/customers/${customerId}`));
    // Whether there is a portal is no secret.
    expect(customer.portal_enabled).toBe(1);
    return customer.portal_token;
  };

  test("goes to an owner, an Admin and an Accountant", async () => {
    for (const role of ["owner", "Admin", "Accountant"]) {
      expect(await asked(people[role])).toBe(portalLink);
    }
  });

  test("stays away from a Viewer and the outside accountant", async () => {
    for (const role of ["Viewer", "ExternalAccountant"]) {
      expect(await asked(people[role])).toBeNull();
      expect((await call(people[role], "POST", `/customers/${customerId}/portal`)).status).toBe(
        403,
      );
    }
  });

  test("goes to a token with all three scopes", async () => {
    const all = ["customers:write", "invoices:write", "quotes:write"];
    expect(await asked(token([]))).toBe(portalLink);
    expect(await asked(token(all))).toBe(portalLink);
    for (const scopes of [
      ["customers:read"],
      ["customers:write"],
      ["customers:write", "invoices:write"],
      ["customers:write", "quotes:write"],
      ["customers:read", "invoices:write", "quotes:write"],
    ]) {
      expect(await asked(token(scopes))).toBeNull();
    }
  });

  test("changing the customer answers without it", async () => {
    for (const bearer of [people.owner, token(["customers:write"])]) {
      const res = await call(bearer, "PUT", `/customers/${customerId}`, { name: "Acme" });
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain(portalLink);
    }
  });

  test("turning the portal on takes all three scopes, because the answer has the link", async () => {
    const other = (await data(await call(people.owner, "POST", "/customers", { name: "Beta" }))).id;
    const enable = (...scopes: string[]) =>
      call(token(scopes), "POST", `/customers/${other}/portal`);

    for (const [scopes, missing] of [
      [["customers:write"], "invoices:write"],
      [["customers:write", "invoices:write"], "quotes:write"],
      [["customers:write", "quotes:write", "invoices:read"], "invoices:write"],
    ] as const) {
      const res = await enable(...scopes);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toContain(`'${missing}'`);
    }
    const before = await data(await call(people.owner, "GET", `/customers/${other}`));
    expect(before.portal_enabled).toBe(0);

    const on = await data(await enable("customers:write", "invoices:write", "quotes:write"));
    expect(on.token).toBeString();
    // Turning it off gives nothing away.
    const off = await call(token(["customers:write"]), "DELETE", `/customers/${other}/portal`);
    expect(off.status).toBe(200);
  });
});
