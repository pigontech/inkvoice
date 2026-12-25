// With PDF_RENDERER_URL set, invoice and quote emails carry the document as a
// PDF that an outside renderer (Gotenberg or Browserless) prints. Here a fake
// renderer stands in for both and records what it was sent.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { documentPdfFileName, rendererHtml } from "../services/html-pdf.service";
import { createInvoice, getInvoice } from "../services/invoice.service";
import { createQuote, getQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { getEnv, resetEnvCache } from "../utils/env";
import { RENDERED_DOCUMENT_CSP } from "../utils/html";

const TEST_DB = "./data/test-pdf-attachments.db";
const FAKE_PDF = new TextEncoder().encode("%PDF-1.7\n% fake invoice\n%%EOF\n");
const sent: OutgoingEmail[] = [];
let app: Hono;
let token: string;
let customerId: string;

interface RendererCall {
  path: string;
  search: string;
  authorization: string | null;
  html: string;
  fields: Record<string, string>;
  json: any;
}
const calls: RendererCall[] = [];
/** What the fake renderer answers: a PDF, an error, or a page that isn't a PDF. */
let rendererReply: "pdf" | "error" | "html" = "pdf";
let renderer: ReturnType<typeof Bun.serve>;

function useRenderer(url: string | null, kind?: "gotenberg" | "browserless") {
  if (url === null) delete process.env.PDF_RENDERER_URL;
  else process.env.PDF_RENDERER_URL = url;
  if (kind) process.env.PDF_RENDERER = kind;
  else delete process.env.PDF_RENDERER;
  resetEnvCache();
}

const post = async (path: string, body: unknown) =>
  app.request(
    new Request(`http://localhost${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    }),
  );

const json = async (res: Response) => (await res.json()) as any;

beforeAll(async () => {
  renderer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const call: RendererCall = {
        path: url.pathname,
        search: url.search,
        authorization: req.headers.get("authorization"),
        html: "",
        fields: {},
        json: null,
      };
      if ((req.headers.get("content-type") || "").startsWith("multipart/form-data")) {
        const form = await req.formData();
        for (const [key, value] of form.entries()) {
          const entry: unknown = value;
          if (entry instanceof Blob) call.html = await entry.text();
          else call.fields[key] = String(entry);
        }
      } else {
        call.json = await req.json();
        call.html = call.json.html;
      }
      calls.push(call);
      if (rendererReply === "error") return new Response("Chromium went away", { status: 503 });
      if (rendererReply === "html") {
        return new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } });
      }
      return new Response(FAKE_PDF, { headers: { "Content-Type": "application/pdf" } });
    },
  });

  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "pdfattachtestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  useRenderer(null);
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "pdfattachtestpass" }),
  });
  token = (await json(res)).data.token;

  customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name, email) VALUES (?, ?, ?)", [
    customerId,
    "Paper Co",
    "billing@paper.test",
  ]);
  updateSettings({ public_url: "https://billing.example.com" });
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

afterEach(() => {
  calls.length = 0;
  sent.length = 0;
  rendererReply = "pdf";
  useRenderer(null);
});

afterAll(() => {
  renderer.stop(true);
  setFallbackMailSender(null);
  useRenderer(null);
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

const gotenbergUrl = () => `http://ink:s%3Acret@127.0.0.1:${renderer.port}/gotenberg/`;

function newInvoice() {
  return createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    due_date: "2026-12-15",
    currency: "EUR",
    items: [{ description: "Printing", quantity: 2, unit_price: 40 }],
  });
}

function newQuote() {
  return createQuote({
    customer_id: customerId,
    issue_date: "2026-12-01",
    valid_until: "2026-12-31",
    currency: "EUR",
    items: [{ description: "Offer", quantity: 1, unit_price: 90 }],
  });
}

const fileNames = (message: OutgoingEmail) => (message.attachments ?? []).map((a) => a.filename);

describe("the document the renderer gets", () => {
  test("declares UTF-8 and the rendered-document policy straight after the doctype", () => {
    const html = rendererHtml("<!DOCTYPE html><html><head><title>x</title></head></html>");
    expect(html).toBe(
      `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${RENDERED_DOCUMENT_CSP}"><html><head><title>x</title></head></html>`,
    );
  });

  test("a template's own http-equiv tags never reach the renderer", () => {
    const tags = [
      '<meta http-equiv="refresh" content="0;url=http://10.0.0.1/">',
      '<META HTTP-EQUIV=REFRESH CONTENT="0;url=http://10.0.0.1/">',
      '<meta content="0;url=http://10.0.0.1/?a>b" http-equiv="refresh">',
      '<meta/http-equiv="refresh" content="0;url=http://10.0.0.1/">',
      '<meta content="0;url=http://10.0.0.1/"http-equiv="refresh">',
      '<meta http-equiv="&#114;efresh" content="0;url=http://10.0.0.1/">',
      `<meta http-equiv="Content-Security-Policy" content="default-src *">`,
    ];
    for (const tag of tags) {
      const html = rendererHtml(`<!doctype html><html><head>${tag}</head><body>Hi</body></html>`);
      expect(html).not.toContain("10.0.0.1");
      expect(html).not.toContain("default-src *");
      expect(html).toContain("<body>Hi</body>");
    }
  });

  test("other meta tags stay", () => {
    const head = '<meta charset="UTF-8"><meta name="viewport" content="width=device-width">';
    expect(rendererHtml(`<html><head>${head}</head></html>`)).toContain(head);
  });

  test("a file name never carries a path or characters mail clients mangle", () => {
    expect(documentPdfFileName("INV-2026-0001")).toBe("INV-2026-0001.pdf");
    expect(documentPdfFileName("2026/001")).toBe("2026-001.pdf");
    expect(documentPdfFileName('A:B*"C"')).toBe("A-B-C-.pdf");
  });
});

describe("without a renderer", () => {
  test("nothing offers or attaches a PDF", async () => {
    const inv = newInvoice();
    const draft = (await json(await post(`/api/v1/invoices/${inv.id}/email-draft`, {}))).data;
    expect(draft.pdf_file).toBeNull();
    const config = await json(await app.request("/api/v1/public/config"));
    expect(config.data.features.pdf_attachments).toBe(false);

    expect((await post(`/api/v1/invoices/${inv.id}/send`, { attach_pdf: true })).status).toBe(200);
    expect(fileNames(sent[0])).toEqual([]);
    expect(calls.length).toBe(0);
  });
});

describe("with Gotenberg", () => {
  test("the email draft and the public config offer the PDF", async () => {
    useRenderer(gotenbergUrl());
    const inv = newInvoice();
    const draft = (await json(await post(`/api/v1/invoices/${inv.id}/email-draft`, {}))).data;
    expect(draft.pdf_file).toEqual({ name: `${draft.number}.pdf` });
    const quote = newQuote();
    const quoteDraft = (await json(await post(`/api/v1/quotes/${quote.id}/email-draft`, {}))).data;
    expect(quoteDraft.pdf_file).toEqual({ name: `${quote.quote_number}.pdf` });
    const config = await json(await app.request("/api/v1/public/config"));
    expect(config.data.features.pdf_attachments).toBe(true);
    expect(calls.length).toBe(0);
  });

  test("an invoice email carries the PDF the renderer printed", async () => {
    useRenderer(gotenbergUrl());
    const inv = newInvoice();
    const res = await post(`/api/v1/invoices/${inv.id}/send`, {});
    expect(res.status).toBe(200);
    const number = getInvoice(inv.id)!.invoice_number;

    expect(calls.length).toBe(1);
    const call = calls[0];
    expect(call.path).toBe("/gotenberg/forms/chromium/convert/html");
    expect(call.authorization).toBe(`Basic ${Buffer.from("ink:s:cret").toString("base64")}`);
    expect(call.fields).toMatchObject({ preferCssPageSize: "true", printBackground: "true" });
    expect(call.html).toContain(number);
    expect(call.html).toContain(RENDERED_DOCUMENT_CSP);

    expect(sent.length).toBe(1);
    const pdf = sent[0].attachments?.find((a) => a.filename === `${number}.pdf`);
    expect(pdf?.contentType).toBe("application/pdf");
    expect(Buffer.from(pdf!.content).equals(Buffer.from(FAKE_PDF))).toBe(true);
  });

  test("attach_pdf: false sends the email without it", async () => {
    useRenderer(gotenbergUrl());
    const inv = newInvoice();
    expect((await post(`/api/v1/invoices/${inv.id}/send`, { attach_pdf: false })).status).toBe(200);
    expect(calls.length).toBe(0);
    expect(fileNames(sent[0])).toEqual([]);
  });

  test("a renderer failure stops a send that asked for the PDF, and nothing goes out", async () => {
    useRenderer(gotenbergUrl());
    rendererReply = "error";
    const inv = newInvoice();
    const res = await post(`/api/v1/invoices/${inv.id}/send`, { attach_pdf: true });
    expect(res.status).toBe(502);
    const body = await json(res);
    expect(body.code).toBe("PDF_RENDER_FAILED");
    expect(body.error).toBe("The invoice PDF could not be made");
    expect(sent.length).toBe(0);
  });

  test("a send that left attach_pdf out still goes out when the renderer fails", async () => {
    useRenderer(gotenbergUrl());
    rendererReply = "error";
    const inv = newInvoice();
    expect((await post(`/api/v1/invoices/${inv.id}/send`, {})).status).toBe(200);
    expect(calls.length).toBe(1);
    expect(fileNames(sent[0])).toEqual([]);
  });

  test("a renderer that isn't there fails the same way", async () => {
    useRenderer("http://127.0.0.1:9/");
    const inv = newInvoice();
    const res = await post(`/api/v1/invoices/${inv.id}/send`, { attach_pdf: true });
    expect(res.status).toBe(502);
    expect((await json(res)).code).toBe("PDF_RENDER_FAILED");
    expect(sent.length).toBe(0);
  });

  test("the ZUGFeRD PDF goes alone unless the sender asks for both", async () => {
    useRenderer(gotenbergUrl());
    updateSettings({ einvoice_enabled: "true" });
    try {
      const first = newInvoice();
      expect((await post(`/api/v1/invoices/${first.id}/send`, {})).status).toBe(200);
      const number = getInvoice(first.id)!.invoice_number;
      expect(fileNames(sent[0])).toEqual([`${number}-zugferd.pdf`]);
      // The hybrid's visible layer goes through the renderer when one is
      // configured; this fake answers with something unloadable, so the
      // built-in layout comes out — but the template was rendered.
      expect(calls.length).toBe(1);
      expect(calls[0].html).toContain(number);

      sent.length = 0;
      const second = newInvoice();
      const res = await post(`/api/v1/invoices/${second.id}/send`, { attach_pdf: true });
      expect(res.status).toBe(200);
      const secondNumber = getInvoice(second.id)!.invoice_number;
      expect(fileNames(sent[0])).toEqual([`${secondNumber}.pdf`, `${secondNumber}-zugferd.pdf`]);
      // The plain PDF and the hybrid's visible layer each went to the renderer.
      expect(calls.length).toBe(3);
    } finally {
      updateSettings({ einvoice_enabled: "false" });
    }
  });

  test("a quote email carries the quote's PDF", async () => {
    useRenderer(gotenbergUrl());
    const quote = newQuote();
    const res = await post(`/api/v1/quotes/${quote.id}/send`, {});
    expect(res.status).toBe(200);
    expect(calls.length).toBe(1);
    expect(calls[0].html).toContain(quote.quote_number);
    expect(fileNames(sent[0])).toEqual([`${quote.quote_number}.pdf`]);

    sent.length = 0;
    const plain = newQuote();
    expect((await post(`/api/v1/quotes/${plain.id}/send`, { attach_pdf: false })).status).toBe(200);
    expect(fileNames(sent[0])).toEqual([]);
  });

  test("a quote send that asked for the PDF stops when it can't be made", async () => {
    useRenderer(gotenbergUrl());
    rendererReply = "error";
    const quote = newQuote();
    const res = await post(`/api/v1/quotes/${quote.id}/send`, { attach_pdf: true });
    expect(res.status).toBe(502);
    expect((await json(res)).code).toBe("PDF_RENDER_FAILED");
    expect(sent.length).toBe(0);
  });
});

describe("PDF downloads", () => {
  const get = (path: string, auth = true) =>
    app.request(path, auth ? { headers: { Authorization: `Bearer ${token}` } } : {});

  test("without a renderer the routes answer 501, so clients print the preview", async () => {
    const inv = newInvoice();
    const res = await get(`/api/v1/invoices/${inv.id}/pdf`);
    expect(res.status).toBe(501);
    expect((await json(res)).code).toBe("PDF_RENDERER_NOT_CONFIGURED");
    const config = await json(await app.request("/api/v1/public/config"));
    expect(config.data.features.pdf_download).toBe(false);
    expect(calls.length).toBe(0);
  });

  test("invoices, quotes and statements come back as the renderer's PDF", async () => {
    useRenderer(gotenbergUrl());
    const config = await json(await app.request("/api/v1/public/config"));
    expect(config.data.features.pdf_download).toBe(true);

    const inv = newInvoice();
    const res = await get(`/api/v1/invoices/${inv.id}/pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain(
      `filename="${inv.invoice_number}.pdf"`,
    );
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(FAKE_PDF))).toBe(true);
    expect(calls[0].html).toContain(inv.invoice_number);
    expect(calls[0].html).toContain(RENDERED_DOCUMENT_CSP);

    const quote = newQuote();
    const quoteRes = await get(`/api/v1/quotes/${quote.id}/pdf`);
    expect(quoteRes.status).toBe(200);
    expect(quoteRes.headers.get("content-disposition")).toContain(`${quote.quote_number}.pdf`);
    expect(calls[1].html).toContain(quote.quote_number);

    const statement = await get(
      `/api/v1/customers/${customerId}/statement/pdf?from=2026-01-01&to=2026-12-31`,
    );
    expect(statement.status).toBe(200);
    expect(statement.headers.get("content-disposition")).toContain(
      'filename="Statement Paper Co 2026-01-01 2026-12-31.pdf"',
    );
    expect(calls[2].html).toContain("Paper Co");
    // In the customer's language, like the statement itself and the file on its email.
    getDb().run("UPDATE customers SET language = 'de' WHERE id = ?", [customerId]);
    const german = await get(
      `/api/v1/customers/${customerId}/statement/pdf?from=2026-01-01&to=2026-12-31`,
    );
    getDb().run("UPDATE customers SET language = NULL WHERE id = ?", [customerId]);
    expect(german.headers.get("content-disposition")).toContain(
      'filename="Kontoauszug Paper Co 2026-01-01 2026-12-31.pdf"',
    );

    expect((await get("/api/v1/invoices/nope/pdf")).status).toBe(404);
    expect((await get(`/api/v1/invoices/${inv.id}/pdf`, false)).status).toBe(401);
  });

  test("share links download the PDF without signing in", async () => {
    useRenderer(gotenbergUrl());
    const inv = newInvoice();
    expect((await post(`/api/v1/invoices/${inv.id}/send`, { attach_pdf: false })).status).toBe(200);
    const shareToken = getInvoice(inv.id)!.share_token!;
    const res = await get(`/api/v1/public/invoices/${shareToken}/pdf`, false);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");

    const quote = newQuote();
    expect((await post(`/api/v1/quotes/${quote.id}/send`, { attach_pdf: false })).status).toBe(200);
    const quoteToken = getQuote(quote.id)!.share_token!;
    expect((await get(`/api/v1/public/quotes/${quoteToken}/pdf`, false)).status).toBe(200);
    expect((await get("/api/v1/public/invoices/not-a-token/pdf", false)).status).toBe(404);
  });

  test("a renderer failure answers 502", async () => {
    useRenderer(gotenbergUrl());
    rendererReply = "error";
    const res = await get(`/api/v1/invoices/${newInvoice().id}/pdf`);
    expect(res.status).toBe(502);
    expect((await json(res)).code).toBe("PDF_RENDER_FAILED");
  });
});

describe("with Browserless", () => {
  test("the renderer gets JSON, with the token kept in the URL", async () => {
    useRenderer(`http://127.0.0.1:${renderer.port}?token=brw-123`, "browserless");
    const inv = newInvoice();
    expect((await post(`/api/v1/invoices/${inv.id}/send`, {})).status).toBe(200);
    const number = getInvoice(inv.id)!.invoice_number;

    expect(calls.length).toBe(1);
    expect(calls[0].path).toBe("/pdf");
    expect(calls[0].search).toBe("?token=brw-123");
    expect(calls[0].authorization).toBeNull();
    expect(calls[0].json.options).toEqual({
      format: "A4",
      preferCSSPageSize: true,
      printBackground: true,
      margin: { top: "10mm", right: "10mm", bottom: "10mm", left: "10mm" },
    });
    expect(calls[0].html).toContain(number);
    expect(fileNames(sent[0])).toEqual([`${number}.pdf`]);
  });

  test("a reply that isn't a PDF counts as a failure", async () => {
    useRenderer(`http://127.0.0.1:${renderer.port}/`, "browserless");
    rendererReply = "html";
    const inv = newInvoice();
    const res = await post(`/api/v1/invoices/${inv.id}/send`, { attach_pdf: true });
    expect(res.status).toBe(502);
    expect(calls.length).toBe(1);
    expect(sent.length).toBe(0);
  });
});

describe("configuration", () => {
  test("a renderer URL that isn't http(s) or a renderer kind we don't know stops the boot", () => {
    useRenderer("ftp://renderer");
    expect(() => getEnv()).toThrow("PDF_RENDERER_URL must use http or https");
    useRenderer("http://renderer:3000", "wkhtmltopdf" as "gotenberg");
    expect(() => getEnv()).toThrow("PDF_RENDERER must be one of gotenberg, browserless");
  });
});
