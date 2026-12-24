import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { logActivity } from "../services/activity.service";
import * as customerService from "../services/customer.service";
import * as invoiceService from "../services/invoice.service";
import { documentsOf, downloadPeriods, YEAR_MAX } from "../services/portal-download.service";
import * as quoteService from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-portal-documents.db";
let app: Hono;

const decoder = new TextDecoder("latin1");

/** The names in a zip's directory, in order, and what each entry starts with. */
async function unzip(res: Response) {
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = decoder.decode(bytes);
  const view = new DataView(bytes.buffer);
  const count = view.getUint16(bytes.length - 12, true);
  let at = view.getUint32(bytes.length - 6, true);
  return Array.from({ length: count }, () => {
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const start = view.getUint32(at + 42, true) + 30 + nameLength;
    const name = text.slice(at + 46, at + 46 + nameLength);
    at += 46 + nameLength;
    return { name, data: text.slice(start, start + size) };
  });
}

const line = { description: "Service", quantity: 1, unit_price: 100, tax_rate: 0 };

function newCustomer(name: string, language?: string) {
  const customer = customerService.createCustomer({ name, language } as any);
  return {
    id: customer.id,
    token: customerService.enableCustomerPortal(customer.id)?.token as string,
  };
}

/** An invoice marked as sent by hand, so nothing has a public link. */
function newInvoice(customerId: string, issueDate = "2026-02-10", extra = {}) {
  const invoice = invoiceService.createInvoice({
    customer_id: customerId,
    issue_date: issueDate,
    items: [line],
    ...extra,
  } as any);
  return invoiceService.markSent(invoice.id)!;
}

function newQuote(customerId: string, extra = {}) {
  return quoteService.createQuote({
    customer_id: customerId,
    issue_date: "2026-02-10",
    items: [line],
    ...extra,
  } as any);
}

// Without a browser's name a view is taken for a robot's.
const headers = { "User-Agent": "Mozilla/5.0 (Macintosh) Firefox/140.0" };
const get = (path: string) => app.request(`/api/v1/public${path}`, { headers });
const json = async (path: string) => ((await (await get(path)).json()) as any).data;
const portal = (token: string) => json(`/portal/${token}`);

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "portaltestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

describe("an invoice without a public link", () => {
  test("opens from the portal, and nothing but the view is noted", async () => {
    const customer = newCustomer("Reader");
    const { id } = newInvoice(customer.id);
    const before = invoiceService.getInvoice(id)!;

    const [listed] = (await portal(customer.token)).invoices;
    const page = await json(`/invoices/${listed.share_token}`);
    expect(page.invoice.invoice_number).toBe(before.invoice_number);
    expect((await get(`/invoices/${listed.share_token}/preview`)).status).toBe(200);

    const after = invoiceService.getInvoice(id)!;
    expect(after.first_viewed_at).not.toBeNull();
    expect({ ...after, first_viewed_at: null, last_viewed_at: null }).toEqual({
      ...before,
      first_viewed_at: null,
      last_viewed_at: null,
    });
  });

  test("closes with the portal, and when its link expires", async () => {
    const customer = newCustomer("Closed");
    newInvoice(customer.id);
    newQuoteSent(customer.id);
    const { invoices, quotes } = await portal(customer.token);
    const links = [`/invoices/${invoices[0].share_token}`, `/quotes/${quotes[0].share_token}`];
    const status = () => Promise.all(links.map(async (link) => (await get(link)).status));
    expect(await status()).toEqual([200, 200]);

    const expire = (when: string) =>
      getDb().run("UPDATE portal_tokens SET expires_at = datetime('now', ?) WHERE token = ?", [
        when,
        customer.token,
      ]);
    expire("-1 minute");
    expect(await status()).toEqual([404, 404]);
    expect((await get(`/portal/${customer.token}`)).status).toBe(404);
    expire("+1 day");
    expect(await status()).toEqual([200, 200]);

    customerService.disableCustomerPortal(customer.id);
    expect(await status()).toEqual([404, 404]);
    // Switched on again it has a new link, and the old ones stay closed.
    customerService.enableCustomerPortal(customer.id);
    expect(await status()).toEqual([404, 404]);
  });

  test("a voided one or one in the trash doesn't open", async () => {
    const customer = newCustomer("Voided");
    const { id } = newInvoice(customer.id);
    const [{ share_token }] = (await portal(customer.token)).invoices;
    invoiceService.voidInvoice(id);
    expect((await portal(customer.token)).invoices[0].share_token).toBeNull();
    expect((await get(`/invoices/${share_token}`)).status).toBe(404);
  });
});

function newQuoteSent(customerId: string, extra = {}) {
  const { id } = newQuote(customerId, extra);
  quoteService.sendQuote(id);
  quoteService.recordQuoteSent(id);
  return quoteService.getQuote(id)!;
}

describe("quotes", () => {
  test("those that went out, with what opens them", async () => {
    const customer = newCustomer("Quoted");
    expect((await portal(customer.token)).quotes).toEqual([]);

    newQuote(customer.id);
    const published = newQuote(customer.id);
    quoteService.publishQuote(published.id);
    // Its date ran out before it was sent.
    newQuote(customer.id, { issue_date: "2025-01-10", valid_until: "2025-02-10" });
    quoteService.autoExpireQuotes();
    expect((await portal(customer.token)).quotes).toEqual([]);

    const open = newQuoteSent(customer.id, { valid_until: "2099-01-31" });
    const late = newQuoteSent(customer.id, {
      issue_date: "2025-01-11",
      valid_until: "2025-02-11",
    });
    const { quotes } = await portal(customer.token);
    expect(quotes).toEqual([
      {
        id: open.id,
        kind: "quote",
        quote_number: open.quote_number,
        status: "sent",
        total: 100,
        currency: open.currency,
        issue_date: "2026-02-10",
        valid_until: "2099-01-31",
        share_token: expect.stringMatching(new RegExp(`^${open.id}\\.`)),
      },
      expect.objectContaining({ id: late.id, status: "expired" }),
    ]);

    const accepted = await app.request(`/api/v1/public/quotes/${quotes[0].share_token}/accept`, {
      method: "POST",
    });
    expect(accepted.status).toBe(200);
    expect((await portal(customer.token)).quotes[0].status).toBe("accepted");
  });

  test("a quote that has a public link keeps it", async () => {
    const customer = newCustomer("Linked");
    const quote = newQuote(customer.id);
    quoteService.publishQuote(quote.id);
    quoteService.sendQuote(quote.id);
    const { share_token } = quoteService.getQuote(quote.id)!;
    expect((await portal(customer.token)).quotes[0].share_token).toBe(share_token);
  });
});

test("nobody gets another customer's documents", async () => {
  const one = newCustomer("One");
  const other = newCustomer("Other");
  const invoice = newInvoice(one.id);
  const quote = newQuoteSent(one.id);
  const mine = newInvoice(other.id);
  const myQuote = newQuoteSent(other.id);

  const seen = await portal(other.token);
  expect(seen.invoices.map((i: any) => i.id)).toEqual([mine.id]);
  expect(seen.quotes.map((q: any) => q.id)).toEqual([myQuote.id]);
  const files = await unzip(await get(`/portal/${other.token}/invoices.zip?year=2026`));
  expect(files.map((file) => file.name)).toEqual([`${mine.invoice_number}.html`]);

  // The part of a link that proves the portal goes with one document only.
  const proof = (link: string) => link.split(".")[1];
  const [listed] = seen.invoices;
  for (const path of [
    `/invoices/${invoice.id}.${proof(listed.share_token)}`,
    `/invoices/${invoice.id}`,
    `/invoices/${invoice.id}.`,
    `/invoices/${mine.id}.${proof(seen.quotes[0].share_token)}`,
    `/quotes/${quote.id}.${proof(seen.quotes[0].share_token)}`,
    `/quotes/${mine.id}.${proof(listed.share_token)}`,
  ]) {
    expect((await get(path)).status).toBe(404);
  }
});

describe("amounts beside a document", () => {
  afterEach(() => updateSettings({ number_format: "1,000.00" }));

  test("are in the customer's language, else in the number format of the business", async () => {
    updateSettings({ number_format: "1.000,00" });
    const plain = newCustomer("Plain");
    const french = newCustomer("Français", "fr");
    for (const [customer, locale] of [
      [plain, "de-DE"],
      [french, "fr"],
    ] as const) {
      newInvoice(customer.id);
      newQuoteSent(customer.id);
      const { amount_locale, invoices, quotes } = await portal(customer.token);
      expect(amount_locale).toBe(locale);
      expect((await json(`/invoices/${invoices[0].share_token}`)).amount_locale).toBe(locale);
      expect((await json(`/quotes/${quotes[0].share_token}`)).amount_locale).toBe(locale);
    }
  });
});

describe("the download of a year", () => {
  /** Answers in the order of the calls; a number is an error's status. */
  let renderer: ReturnType<typeof Bun.serve> | null = null;
  let prints: string[] = [];
  let atOnce = { now: 0, most: 0 };
  function startRenderer(answer: (html: string) => number) {
    prints = [];
    atOnce = { now: 0, most: 0 };
    renderer = Bun.serve({
      port: 0,
      async fetch(req) {
        atOnce.most = Math.max(atOnce.most, ++atOnce.now);
        const html = await ((await req.formData()).get("files") as File).text();
        prints.push(html);
        await Bun.sleep(5);
        atOnce.now--;
        const status = answer(html);
        return new Response(status === 200 ? "%PDF-1.7 printed" : "no", { status });
      },
    });
    process.env.PDF_RENDERER_URL = `http://127.0.0.1:${renderer.port}`;
    resetEnvCache();
  }
  afterEach(() => {
    renderer?.stop(true);
    renderer = null;
    delete process.env.PDF_RENDERER_URL;
    resetEnvCache();
  });

  const download = (token: string, query = "year=2026") =>
    get(`/portal/${token}/invoices.zip?${query}`);

  test("PDFs, two at a time, and the page of the one that fails", async () => {
    const customer = newCustomer("Printed");
    const numbers = Array.from(
      { length: 6 },
      (_, n) => newInvoice(customer.id, `2026-0${n + 1}-01`).invoice_number,
    );
    startRenderer((html) => (html.includes(numbers[2]) ? 500 : 200));
    const files = await unzip(await download(customer.token));
    expect(files.map((file) => file.name)).toEqual(
      numbers.map((number, n) => `${number}.${n === 2 ? "html" : "pdf"}`),
    );
    expect(files[0].data).toBe("%PDF-1.7 printed");
    expect(files[2].data).toContain(numbers[2]);
    expect(atOnce.most).toBe(2);
  });

  test("a renderer that is down is not asked for every document", async () => {
    const customer = newCustomer("Down");
    for (let month = 1; month <= 9; month++) newInvoice(customer.id, `2026-0${month}-01`);
    startRenderer(() => 503);
    const files = await unzip(await download(customer.token));
    expect(files).toHaveLength(9);
    expect(files.every((file) => file.name.endsWith(".html"))).toBe(true);
    expect(prints.length).toBeLessThanOrEqual(4);
  });

  test("the ZUGFeRD PDF the customer was sent, not a later one or one of the draft", async () => {
    const customer = newCustomer("Hybrid");
    const { id, invoice_number: number } = newInvoice(customer.id);
    const plain = newInvoice(customer.id, "2026-03-01");
    const add = (pdf: string | null, xml: string, created: string, invoiceId = id) =>
      getDb().run(
        `INSERT INTO einvoice_documents (invoice_id, format, xml_content, pdf_content, hash, created_at)
         VALUES (?, 'zugferd', ?, ?, 'x', ?)`,
        [invoiceId, `<ID>${xml}</ID>`, pdf && Buffer.from(pdf), created],
      );
    add("draft", "DRAFT-1", "2026-02-01 10:00:00");
    add("draft", "DRAFT-2", "2026-02-01 10:00:00", plain.id);
    const name = `${number}-zugferd.pdf`;
    const first = async () => (await unzip(await download(customer.token)))[0];
    expect((await first()).name).toBe(`${number}.html`);

    add("sent", number, "2026-02-10 10:00:00");
    add(null, number, "2026-02-10 11:00:00");
    logActivity({
      user_id: null,
      user_name: "Admin",
      action: "sent",
      resource_type: "invoice",
      resource_id: id,
    } as any);
    getDb().run(
      "UPDATE activity_log SET created_at = '2026-02-10 10:00:02' WHERE resource_id = ?",
      [id],
    );
    add("later", number, "2026-05-01 10:00:00");
    expect(await first()).toEqual({ name, data: "sent" });

    // Sent by the schedule, which leaves no such entry.
    getDb().run("DELETE FROM activity_log WHERE resource_id = ?", [id]);
    expect(await first()).toEqual({ name, data: "later" });

    // An own template that can't be printed doesn't end the download.
    getDb().run(
      `INSERT INTO templates (id, name, html_content, type) VALUES ('broken', 'Broken', '{{#open}}', 'custom')`,
    );
    getDb().run("UPDATE invoices SET template_id = 'broken' WHERE id = ?", [plain.id]);
    const files = await unzip(await download(customer.token));
    expect(files.map((file) => file.name)).toEqual([name, `${plain.invoice_number}.txt`]);
    expect(files[1].data).toContain("could not be added");
  });

  test("numbers that make the same file name both get a file", async () => {
    const customer = newCustomer("Names");
    for (const number of ["A/1", "A_1"]) {
      const { id } = newInvoice(customer.id);
      getDb().run("UPDATE invoices SET invoice_number = ? WHERE id = ?", [number, id]);
    }
    const files = await unzip(await download(customer.token));
    expect(files.map((file) => file.name)).toEqual(["A_1.html", "A_1_2.html"]);
  });

  test("a year with too many documents comes by the quarter", async () => {
    const customer = newCustomer("Many");
    const { id } = newInvoice(customer.id, "2025-12-31");
    const copy = getDb().prepare(
      `INSERT INTO invoices (invoice_number, customer_id, status, issue_date, total)
       SELECT 'MANY-' || ?, customer_id, 'sent', ?, 1 FROM invoices WHERE id = ?`,
    );
    getDb().transaction(() => {
      for (let n = 0; n < YEAR_MAX; n++) copy.run(n, n % 2 ? "2026-03-31" : "2026-04-01", id);
    })();
    const all = { year: 2026, quarter: null };
    expect(downloadPeriods(customer.id)).toEqual([all, { year: 2025, quarter: null }]);
    copy.run("last", "2026-10-01", id);
    expect(downloadPeriods(customer.id)).toEqual([
      { year: 2026, quarter: 4 },
      { year: 2026, quarter: 2 },
      { year: 2026, quarter: 1 },
      { year: 2025, quarter: null },
    ]);
    expect((await portal(customer.token)).downloads).toHaveLength(4);
    expect(documentsOf(customer.id, { year: 2026, quarter: 1 })).toHaveLength(YEAR_MAX / 2);

    const whole = await download(customer.token);
    expect(whole.status).toBe(422);
    expect(((await whole.json()) as any).code).toBe("TOO_MANY_DOCUMENTS");
    expect((await download(customer.token, "year=2026&quarter=5")).status).toBe(400);
    expect((await download(customer.token, "year=2026&quarter=3")).status).toBe(404);
    const last = await download(customer.token, "year=2026&quarter=4");
    expect(last.headers.get("content-disposition")).toContain("invoices-Many-2026-Q4.zip");
    getDb().run("UPDATE customers SET name = 'Lefèvre / Söhne' WHERE name = 'Many'");
    const named = await download(customer.token, "year=2026&quarter=4");
    expect(named.headers.get("content-disposition")).toContain(
      `UTF-8''${encodeURIComponent("invoices-Lefèvre___Söhne-2026-Q4.zip")}`,
    );
    await named.arrayBuffer();
    expect(await unzip(last)).toHaveLength(1);
  });
});
