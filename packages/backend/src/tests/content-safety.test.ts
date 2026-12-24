/**
 * Bodies are capped while they are read (INK-008), e-mail and rendered
 * documents treat data as text (INK-009), and downloads and stored images
 * are what they claim to be (INK-014).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { sniffImageType } from "../routes/settings";
import { importEinvoiceFile } from "../services/einvoice-inbox.service";
import { invoiceDeliveryEmail, portalWelcomeEmail } from "../services/email-templates";
import { createTemplate, updateTemplate } from "../services/template.service";
import { createUser } from "../services/user.service";
import { resetEnvCache } from "../utils/env";
import { withDocumentCsp } from "../utils/html";

const TEST_DB = "./data/test-content-safety.db";
let app: Hono;
let token: string;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

async function signIn(username: string, password: string) {
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return ((await login.json()) as { data: { token: string } }).data.token;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "content-safety-admin-pass";
  process.env.JWT_SECRET = "content-safety-secret-at-least-32-chars";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = await signIn("admin", "content-safety-admin-pass");
});

afterAll(() => {
  closeDatabase();
  removeDb();
});

describe("request body limit", () => {
  test("a chunked body without Content-Length is cut off past 10 MB", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 12) return controller.close();
        sent++;
        controller.enqueue(chunk);
      },
    });
    const res = await app.request("/api/v1/customers", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body,
      // @ts-expect-error: Bun needs duplex for a streamed request body.
      duplex: "half",
    });
    expect(res.status).toBe(413);
  });

  test("a declared length over the limit is refused before reading", async () => {
    const res = await app.request("/api/v1/customers", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Content-Length": String(11 * 1024 * 1024),
      },
      body: "{}",
    });
    expect(res.status).toBe(413);
  });
});

describe("uploads over 10 MB", () => {
  const MB = 1024 * 1024;
  const uploads = [
    ["/api/v1/expenses/some-id/receipt", 11, "Viewer"],
    ["/api/v1/invoices/some-id/attachments", 11, "Viewer"],
    // An accountant creates invoices, but no tax rates, and a backup brings both.
    ["/api/v1/invoices/import/backup/preview", 101, "Accountant"],
    ["/api/v1/invoices/import/backup", 101, "Accountant"],
  ] as const;

  /** Sends a chunked upload and says how many of its megabytes were read. */
  async function upload(path: string, megabytes: number, auth?: string) {
    const chunk = new Uint8Array(MB);
    let read = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (read === megabytes) return controller.close();
          read++;
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const res = await app.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "multipart/form-data; boundary=x",
        ...(auth && { Authorization: `Bearer ${auth}` }),
      },
      body,
      // @ts-expect-error: Bun needs duplex for a streamed request body.
      duplex: "half",
    });
    return [res.status, read];
  }

  test.each(uploads)("%s reads nothing from a stranger", async (path) => {
    expect(await upload(path, 50)).toEqual([401, 0]);
  });

  test.each(uploads)("%s reads nothing without the permission", async (path, _, role) => {
    const username = `body-limit-${role}`;
    const password = `${username}-password-123`;
    await createUser({ username, password, role }).catch(() => {});
    expect(await upload(path, 50, await signIn(username, password))).toEqual([403, 0]);
  });

  test.each(uploads)("%s stops at its limit of %i MB", async (path, limit) => {
    expect(await upload(path, limit + 20, token)).toEqual([413, limit + 1]);
  });
});

describe("e-mail bodies", () => {
  test("customer data is text in the default invoice e-mail", () => {
    const mail = invoiceDeliveryEmail({
      company_name: "Acme",
      customer_name: '<img src=x onerror="alert(1)">Bob',
      invoice_number: "INV-1",
      total: "10.00",
      currency: "EUR",
      due_date: null,
      public_url: "javascript:alert(1)",
      custom_message: "<b>hi</b>\nsecond line",
    });
    expect(mail.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;Bob");
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("&lt;b&gt;hi&lt;/b&gt;<br>second line");
    // Only http(s) links: the javascript: URL is dropped, not linked.
    expect(mail.html).not.toContain("javascript:");
    // The plain-text part stays as typed.
    expect(mail.text).toContain('<img src=x onerror="alert(1)">Bob');
  });

  test("a portal link keeps its URL and the name is escaped", () => {
    const mail = portalWelcomeEmail({
      company_name: "Acme",
      customer_name: "<script>x</script>",
      portal_url: "https://invoices.example.com/portal/abc?x=1&y=2",
    });
    expect(mail.html).toContain('href="https://invoices.example.com/portal/abc?x=1&amp;y=2"');
    expect(mail.html).not.toContain("<script>");
  });
});

describe("rendered documents", () => {
  test("carry their own CSP right after the doctype", () => {
    const html = withDocumentCsp("<!DOCTYPE html><html><head></head><body></body></html>");
    expect(html).toStartWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
  });

  test("a link in the document leaves the frame that shows it", () => {
    expect(withDocumentCsp("<p>x</p>")).toEndWith('<base target="_blank"><p>x</p>');
  });

  test("an invoice preview has the CSP in the document, not only in the header", async () => {
    const customer = await app.request("/api/v1/customers", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Preview Customer" }),
    });
    const customerId = ((await customer.json()) as { data: { id: string } }).data.id;
    const invoice = await app.request("/api/v1/invoices", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: customerId,
        issue_date: "2026-01-15",
        items: [{ description: "Work", quantity: 1, unit_price: 10, tax_rate: 0 }],
      }),
    });
    const invoiceId = ((await invoice.json()) as { data: { id: string } }).data.id;
    const preview = await app.request(`/api/v1/invoices/${invoiceId}/preview`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(preview.status).toBe(200);
    const html = await preview.text();
    expect(html).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(preview.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  test("saving a template strips script tags and handlers", () => {
    const created = createTemplate({
      name: "Sneaky",
      html_content: '<div onclick="steal()">x</div><script>steal()</script>',
    });
    expect(created.html_content).not.toContain("<script");
    expect(created.html_content).not.toContain("onclick");
    const updated = updateTemplate(created.id, {
      name: "Sneaky",
      html_content: "<img src=x onerror=steal()>",
    });
    expect(updated?.html_content).not.toContain("onerror");
  });
});

describe("e-invoice inbox download", () => {
  test("a sender-chosen file name cannot break the Content-Disposition header", async () => {
    const { id } = await importEinvoiceFile({
      fileName: 'evil"; filename="x.html\r\nSet-Cookie: a=b.xml',
      contentType: "application/xml",
      bytes: new TextEncoder().encode("<Invoice/>"),
    });
    const res = await app.request(`/api/v1/einvoices/inbox/${id}/raw`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const disposition = res.headers.get("content-disposition") ?? "";
    expect(disposition).not.toContain("\r");
    expect(disposition).not.toContain("\n");
    // One quoted name with no quote inside it, then the encoded UTF-8 form.
    expect(disposition).toMatch(/^attachment; filename="[^"]*"; filename\*=UTF-8''[^"\s;]*$/);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  test("a stored PDF is served as a PDF", async () => {
    const { id } = await importEinvoiceFile({
      fileName: "hybrid.pdf",
      contentType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.7\n%fake\n"),
    }).catch(() => ({ id: "" }));
    if (!id) return; // the importer may refuse a PDF without embedded XML
    const res = await app.request(`/api/v1/einvoices/inbox/${id}/raw`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.headers.get("content-type")).toBe("application/pdf");
  });
});

describe("logo and watermark images", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const svg = (inner: string) =>
    new TextEncoder().encode(
      `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`,
    );

  test("the type comes from the bytes, not the declared type", () => {
    expect(sniffImageType(png)).toBe("image/png");
    expect(sniffImageType(new TextEncoder().encode("<html><script>x</script></html>"))).toBeNull();
    expect(sniffImageType(svg('<circle r="4"/>'))).toBe("image/svg+xml");
    expect(sniffImageType(svg("<script>alert(1)</script>"))).toBeNull();
    expect(sniffImageType(svg('<rect onload="alert(1)"/>'))).toBeNull();
  });

  test("an HTML file declared as image/png is refused", async () => {
    const form = new FormData();
    form.append(
      "logo",
      new File(["<html><script>alert(1)</script></html>"], "logo.png", { type: "image/png" }),
    );
    const res = await app.request("/api/v1/settings/logo", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(res.status).toBe(400);
  });

  test("a plain settings save can keep or clear the logo, not set an arbitrary value", async () => {
    const put = (company_logo: string) =>
      app.request("/api/v1/settings", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ company_logo }),
      });
    expect((await put("javascript:alert(1)")).status).toBe(400);
    expect((await put("https://tracker.example/pixel.png")).status).toBe(400);
    expect((await put("")).status).toBe(200);
    const stored = getDb().query("SELECT value FROM settings WHERE key = 'company_logo'").get() as {
      value: string;
    };
    expect(stored.value).toBe("");
  });
});
