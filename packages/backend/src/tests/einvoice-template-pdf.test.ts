// The ZUGFeRD hybrid's visible layer: with a PDF renderer configured it is
// the invoice's template rendered through that renderer; the built-in pdf-lib
// layout is the default and the fallback when there is no renderer or it
// fails. A fake renderer stands in for Gotenberg/Browserless and answers with
// a recognisable three-page PDF — the built-in layout for this invoice is one.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { emitEinvoice } from "../services/einvoice.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { renderInvoiceHtml } from "../services/pdf.service";
import { updateSettings } from "../services/settings.service";
import { writeOffInvoice } from "../services/write-off.service";
import { resetEnvCache } from "../utils/env";
import { initXmlProfiles } from "../xml/init";

const TEST_DB = "./data/test-einvoice-template-pdf.db";
/** What the fake renderer answers: a PDF, an error, a page that isn't a PDF, or broken PDF bytes. */
let rendererReply: "pdf" | "error" | "html" | "garbage" = "pdf";
const rendered: string[] = [];
let renderer: ReturnType<typeof Bun.serve>;
let rendererUrl = "";
let fakePdf: Uint8Array;
let invoiceId = "";
let invoiceNumber = "";

function useRenderer(url: string | null) {
  if (url === null) delete process.env.PDF_RENDERER_URL;
  else process.env.PDF_RENDERER_URL = url;
  delete process.env.PDF_RENDERER;
  resetEnvCache();
}

beforeAll(async () => {
  const base = await PDFDocument.create();
  for (let i = 0; i < 3; i++) base.addPage([595.28, 841.89]);
  fakePdf = await base.save();

  renderer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if ((req.headers.get("content-type") || "").startsWith("multipart/form-data")) {
        const form = await req.formData();
        const file = form.get("files");
        if (file instanceof Blob) rendered.push(await file.text());
      }
      if (rendererReply === "error") return new Response("Chromium went away", { status: 503 });
      if (rendererReply === "html") {
        return new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } });
      }
      if (rendererReply === "garbage") {
        return new Response(new TextEncoder().encode("%PDF-1.7\nnot really a PDF\n%%EOF\n"), {
          headers: { "Content-Type": "application/pdf" },
        });
      }
      return new Response(new Uint8Array(fakePdf), {
        headers: { "Content-Type": "application/pdf" },
      });
    },
  });
  rendererUrl = `http://127.0.0.1:${renderer.port}`;

  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "templatepdftestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  useRenderer(null);

  initDatabase();
  runMigrations();
  await seed();
  initXmlProfiles();

  const cid = crypto.randomUUID();
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [cid, "Template Test GmbH"]);
  const draft = createInvoice({
    customer_id: cid,
    issue_date: "2026-12-01",
    due_date: "2026-12-15",
    currency: "EUR",
    items: [{ description: "Beratung", quantity: 2, unit_price: 50 }],
  });
  finaliseForSending(draft.id);
  getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [draft.id]);
  invoiceId = draft.id;
  invoiceNumber = getInvoice(draft.id)!.invoice_number;
});

afterAll(() => {
  renderer.stop(true);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {
      // fresh runs may not have written the sidecars
    }
  }
});

describe("the ZUGFeRD hybrid's visible layer", () => {
  test("with a renderer configured it is the template-rendered invoice", async () => {
    useRenderer(rendererUrl);
    rendererReply = "pdf";
    rendered.length = 0;

    const result = await emitEinvoice(invoiceId);
    expect(result.pdf).toBeTruthy();
    // Three pages: the renderer's answer, not the built-in one-page layout.
    const loaded = await PDFDocument.load(result.pdf!);
    expect(loaded.getPageCount()).toBe(3);
    // The renderer was asked to print this invoice, through its template.
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toContain(invoiceNumber);
    // Stamped as a hybrid: embedded XML, PDF/A output intent and XMP.
    const bytes = new TextDecoder().decode(result.pdf!);
    expect(bytes).toContain("factur-x.xml");
    expect(bytes).toContain("pdfaid:part");
    expect(loaded.catalog.get(PDFName.of("OutputIntents"))).toBeDefined();
    expect(loaded.catalog.get(PDFName.of("Metadata"))).toBeDefined();
  });

  test("a failing renderer falls back to the built-in layout", async () => {
    useRenderer(rendererUrl);
    rendererReply = "error";

    const result = await emitEinvoice(invoiceId);
    expect(result.pdf).toBeTruthy();
    const loaded = await PDFDocument.load(result.pdf!);
    expect(loaded.getPageCount()).toBe(1);
    const bytes = new TextDecoder().decode(result.pdf!);
    expect(bytes).toContain("pdfaid:part");
  });

  test("a renderer answer that is not a PDF falls back", async () => {
    useRenderer(rendererUrl);
    rendererReply = "html";

    const result = await emitEinvoice(invoiceId);
    expect(result.pdf).toBeTruthy();
    const loaded = await PDFDocument.load(result.pdf!);
    expect(loaded.getPageCount()).toBe(1);
  });

  test("renderer output that will not load as a PDF falls back", async () => {
    useRenderer(rendererUrl);
    rendererReply = "garbage";

    const result = await emitEinvoice(invoiceId);
    expect(result.pdf).toBeTruthy();
    const loaded = await PDFDocument.load(result.pdf!);
    expect(loaded.getPageCount()).toBe(1);
  });

  test("without a renderer configured the built-in layout is used directly", async () => {
    useRenderer(null);
    rendered.length = 0;

    const result = await emitEinvoice(invoiceId);
    expect(result.pdf).toBeTruthy();
    expect(rendered).toHaveLength(0);
    const loaded = await PDFDocument.load(result.pdf!);
    expect(loaded.getPageCount()).toBe(1);
  });

  describe("says what the XML says, whatever came after the invoice date", () => {
    /** A sent invoice of 1,000 EUR of 1 December, nothing paid yet. */
    function sent(extra = {}) {
      const { customer_id } = getInvoice(invoiceId)!;
      const { id } = createInvoice({
        customer_id,
        issue_date: "2026-12-01",
        due_date: "2026-12-15",
        currency: "EUR",
        items: [{ description: "Beratung", quantity: 10, unit_price: 100 }],
        ...extra,
      });
      finaliseForSending(id);
      getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [id]);
      return id;
    }
    const pay = (id: string, amount: number, payment_date: string, extra = {}) =>
      expect(recordPayment(id, { amount, payment_date, ...extra }).success).toBe(true);
    function credit(id: string, quantity: number) {
      const [item] = getInvoice(id)!.items;
      const note = createCreditNote(id, { items: [{ item_id: item.id, quantity }] });
      if (!note.success) throw new Error(note.error);
      finaliseForSending(note.data.id);
    }
    /** The page and the XML of the invoice's hybrid. */
    async function hybrid(id: string) {
      useRenderer(rendererUrl);
      rendererReply = "pdf";
      rendered.length = 0;
      const { xml } = await emitEinvoice(id);
      const amount = (tag: string) => xml.match(new RegExp(`<ram:${tag}>([^<]*)<`))?.[1] ?? null;
      return {
        page: rendered[0],
        xml,
        prepaid: amount("TotalPrepaidAmount"),
        due: amount("DuePayableAmount"),
      };
    }

    test("a payment, a credit note and a write-off after it are on neither", async () => {
      const id = sent();
      const before = await hybrid(id);
      expect(before).toMatchObject({ prepaid: null, due: "1000.00" });
      expect(before.page).not.toContain("Balance Due");

      pay(id, 500, "2026-12-10");
      expect(await hybrid(id)).toEqual(before);
      credit(id, 1);
      expect(await hybrid(id)).toEqual(before);
      pay(id, 399.5, "2026-12-11");
      writeOffInvoice(id, { kind: "small_difference" }, { name: "Test" });
      expect(getInvoice(id)).toMatchObject({ status: "paid", open_amount: 0 });
      expect(await hybrid(id)).toEqual(before);

      // The plain invoice goes with the time.
      expect(renderInvoiceHtml(id)).toContain("Payments received");
    });

    test("a payment by the invoice date is on both", async () => {
      const id = sent();
      pay(id, 300, "2026-11-28");
      const before = await hybrid(id);
      expect(before).toMatchObject({ prepaid: "300.00", due: "700.00" });
      expect(before.page).toMatch(/Amount Paid[^€]*€300\.00/);
      expect(before.page).toMatch(/Balance Due[^€]*€700\.00/);
      pay(id, 200, "2026-12-10");
      credit(id, 2);
      expect(await hybrid(id)).toEqual(before);
    });

    test("so is the early-payment discount taken with it, and no more than the total", async () => {
      const early = {
        cash_discount_type: "percentage",
        cash_discount_value: 2,
        cash_discount_days: 14,
      };
      const id = sent(early);
      pay(id, 980, "2026-12-01", { apply_cash_discount: true });
      const discounted = await hybrid(id);
      expect(discounted).toMatchObject({ prepaid: "1000.00", due: "0.00" });
      expect(discounted.page).toMatch(/discount applied[^€]*€20\.00/);
      expect(discounted.page).toMatch(/Amount Paid[^€]*€980\.00/);
      expect(discounted.page).toMatch(/Balance Due[^€]*€0\.00/);

      const later = sent(early);
      pay(later, 980, "2026-12-05", { apply_cash_discount: true });
      const paidLater = await hybrid(later);
      expect(paidLater).toMatchObject({ prepaid: null, due: "1000.00" });
      expect(paidLater.page).not.toContain("discount applied");

      const much = sent();
      pay(much, 1100, "2026-12-01");
      const overpaid = await hybrid(much);
      expect(overpaid).toMatchObject({ prepaid: "1000.00", due: "0.00" });
      expect(overpaid.page).toMatch(/Amount Paid[^€]*€1,000\.00/);
    });

    test("the status and the code to pay with don't contradict it", async () => {
      updateSettings({
        company_name: "Muster GmbH",
        company_iban: "DE89370400440532013000",
        pdf_epc_qr_enabled: "true",
      });
      const id = sent();
      expect((await hybrid(id)).page).toContain("Scan to pay");
      pay(id, 500, "2026-12-10");
      // Its amount would be today's 500 next to 1,000, or ask for money that came.
      expect((await hybrid(id)).page).not.toContain("Scan to pay");
      expect(renderInvoiceHtml(id)).toContain("Scan to pay");
      updateSettings({ pdf_epc_qr_enabled: "false" });
    });
  });
});
