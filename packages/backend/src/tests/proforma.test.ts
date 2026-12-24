// Pro forma invoices: they ask for payment before there is an invoice. They are
// kept with the quotes, so they count in no report and no tax figure, nobody
// accepts or rejects them, and each becomes one invoice.

import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getResourceActivity } from "../services/activity.service";
import { createCustomer } from "../services/customer.service";
import { DOCUMENT_WORDS } from "../services/document-words";
import { setFallbackMailSender } from "../services/email.service";
import {
  createInvoice,
  deleteInvoice,
  getInvoice,
  markSent,
  permanentlyDeleteInvoice,
  voidInvoice,
} from "../services/invoice.service";
import { buildQuoteContext, renderQuoteHtml } from "../services/pdf.service";
import {
  acceptQuote,
  autoExpireQuotes,
  convertQuoteToInvoices,
  convertToInvoice,
  createProformaFromQuote,
  createQuote,
  deleteQuote,
  duplicateQuote,
  getNextNumber,
  getQuote,
  publishQuote,
  recordQuoteSent,
  rejectQuote,
  sendQuote,
  updateQuote,
} from "../services/quote.service";
import { processQuoteReminders } from "../services/quote-reminder.service";
import { quoteEmail } from "../services/quote-send.service";
import { createRule } from "../services/reminder.service";
import { updateSettings } from "../services/settings.service";
import { createTemplate, listTemplates } from "../services/template.service";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-proforma.db";
let app: Hono;
let token: string;
let customerId: string;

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
  customerId = createCustomer({ name: "Ada", email: "ada@client.example" }).id;
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

const SETTINGS = {
  company_name: "Studio Nord",
  company_country: "",
  company_iban: "DE89370400440532013000",
  pdf_epc_qr_enabled: "true",
  locale: "en-US",
  quote_notes: "",
  invoice_number_pattern: "INV-{YYYY}-{SEQ4}",
  quote_number_pattern: "QT-{YYYY}-{SEQ4}",
  proforma_number_pattern: "PRO-{YYYY}-{SEQ4}",
};

afterEach(() => {
  setSystemTime();
  setFallbackMailSender(null);
  updateSettings(SETTINGS);
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

type NewQuote = Parameters<typeof createQuote>[0];
type NewLine = NewQuote["items"][number];

const line = (description: string, unit_price: number, extra: Partial<NewLine> = {}): NewLine => ({
  description,
  quantity: 1,
  unit_price,
  tax_rate: 20,
  ...extra,
});

const newQuote = (extra: Partial<NewQuote> = {}) =>
  createQuote({
    customer_id: customerId,
    issue_date: "2026-12-01",
    currency: "EUR",
    items: [line("Website", 1000)],
    ...extra,
  });
const newProforma = (extra: Partial<NewQuote> = {}) => newQuote({ kind: "proforma", ...extra });

/** The invoice a quote or pro forma became. */
function invoiced(quote: { id: string }) {
  const result = convertToInvoice(quote.id);
  if (!result.success) throw new Error(result.error);
  return getInvoice(result.data.invoice_id)!;
}

function refusal(act: () => unknown) {
  try {
    act();
  } catch (err) {
    const { status, message, code } = err as { status: number; message: string; code: string };
    return { status, message, code };
  }
  throw new Error("It was not refused");
}

async function call(method: string, path: string, body?: unknown, signedIn = true) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(signedIn ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  await backgroundDone();
  const json = text.startsWith("{") ? JSON.parse(text) : null;
  return { status: res.status, text, json };
}

const NOT_ANSWERED = {
  status: 400,
  message: "A pro forma invoice can't be accepted or rejected. Turn it into an invoice instead.",
  code: "NOT_FOR_PROFORMA",
};

describe("numbers", () => {
  const year = new Date().getFullYear();

  test("each kind counts on its own", () => {
    const quote = getNextNumber();
    const invoice = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [line("Work", 10)],
    });
    expect(getNextNumber(undefined, "proforma")).toBe(`PRO-${year}-0001`);
    expect(newProforma().quote_number).toBe(`PRO-${year}-0001`);
    expect(newProforma().quote_number).toBe(`PRO-${year}-0002`);
    expect(getNextNumber()).toBe(quote);
    expect(newQuote().quote_number).toBe(quote);
    expect(getNextNumber(undefined, "proforma")).toBe(`PRO-${year}-0003`);
    expect(getInvoice(invoice.id)!.invoice_number ?? "").not.toStartWith("PRO");
  });

  test("with one pattern for all, quotes and pro formas go on from each other", () => {
    const pattern = "ALL-{SEQ4}";
    updateSettings({
      quote_number_pattern: pattern,
      proforma_number_pattern: pattern,
      invoice_number_pattern: pattern,
    });
    const numbers = [newQuote(), newProforma(), newProforma(), newQuote()].map(
      (quote) => quote.quote_number,
    );
    expect(numbers).toEqual(["ALL-0001", "ALL-0002", "ALL-0003", "ALL-0004"]);
    // Invoices have a table and a range of their own.
    const invoice = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [line("Work", 10)],
    });
    markSent(invoice.id);
    expect(getInvoice(invoice.id)!.invoice_number).toBe("ALL-0001");
  });

  test("a workspace from before has the usual pattern", () => {
    getDb().run("DELETE FROM settings WHERE key = 'proforma_number_pattern'");
    expect(getNextNumber(undefined, "proforma")).toStartWith(`PRO-${year}-`);
  });

  test("the pattern can be changed, previewed and continued", async () => {
    const saved = await call("PUT", "/settings", {
      proforma_number_pattern: "PF-{SEQ}",
      proforma_number_next: "40",
    });
    expect(saved.status).toBe(200);
    expect((await call("GET", "/quotes/next-number?kind=proforma")).json.data).toMatchObject({
      number: "PF-40",
    });
    const preview = await call(
      "GET",
      `/settings/number-preview?kind=proforma&pattern=${encodeURIComponent("X-{SEQ3}")}`,
    );
    expect(preview.text).toContain("X-001");
    getDb().run("DELETE FROM settings WHERE key = 'proforma_number_start'");
  });
});

describe("what it can't do", () => {
  test("nobody accepts or rejects it", async () => {
    const { id } = newProforma();
    sendQuote(id);
    expect(refusal(() => acceptQuote(id))).toEqual(NOT_ANSWERED);
    expect(refusal(() => rejectQuote(id))).toEqual(NOT_ANSWERED);
    const { share_token } = publishQuote(id)!;
    for (const [path, signedIn] of [
      [`/quotes/${id}`, true],
      [`/public/quotes/${share_token}`, false],
    ] as const) {
      for (const answer of ["accept", "reject"]) {
        const res = await call("POST", `${path}/${answer}`, {}, signedIn);
        expect(res.status).toBe(400);
        expect(res.json).toMatchObject({ code: "NOT_FOR_PROFORMA", error: NOT_ANSWERED.message });
      }
    }
    expect(getQuote(id)!.status).toBe("sent");
  });

  test("it becomes one invoice, not several", async () => {
    const { id } = newProforma();
    const instalments = [{ percentage: 50 }, { percentage: 50 }];
    expect(refusal(() => convertQuoteToInvoices(id, instalments as never))).toEqual({
      status: 400,
      message: "A pro forma invoice becomes one invoice, not several.",
      code: "NOT_FOR_PROFORMA",
    });
  });

  test("it has no optional lines", async () => {
    const items = [line("Website", 1000), line("Hosting", 200, { is_optional: true })];
    const res = await call("POST", "/quotes", {
      kind: "proforma",
      customer_id: customerId,
      issue_date: "2026-12-01",
      items,
    });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({
      code: "NOT_FOR_PROFORMA",
      error: "A pro forma invoice can't have optional lines.",
    });
    const { id } = newProforma();
    expect(refusal(() => updateQuote(id, { ...newQuoteBody(), items })).code).toBe(
      "NOT_FOR_PROFORMA",
    );
  });

  test("it does not expire", () => {
    const proforma = newProforma({ valid_until: "2026-12-02" });
    const quote = newQuote({ valid_until: "2026-12-02" });
    sendQuote(proforma.id);
    sendQuote(quote.id);
    setSystemTime(new Date("2026-12-20T12:00:00Z"));
    autoExpireQuotes();
    expect(getQuote(proforma.id)!.status).toBe("sent");
    expect(getQuote(quote.id)!.status).toBe("expired");
    expect(convertToInvoice(proforma.id).success).toBe(true);
  });

  test("no reminder goes out for it", async () => {
    setSystemTime(new Date("2026-12-10T12:00:00Z"));
    const reached: string[] = [];
    setFallbackMailSender({
      isAvailable: async () => true,
      send: async ({ subject }) => {
        reached.push(subject);
        return { success: true };
      },
    });
    createRule({
      name: "After 3 days",
      target: "quote",
      type: "after_sent",
      days_offset: 3,
      email_subject: "About {{quote_number}}",
      email_body: "Hello",
      is_active: true,
    });
    const both = [newQuote(), newProforma()].map(({ id }) => {
      sendQuote(id);
      publishQuote(id);
      recordQuoteSent(id, ["ada@client.example"]);
      getDb().run("UPDATE quotes SET sent_at = '2026-12-07 09:00:00' WHERE id = ?", [id]);
      return getQuote(id)!.quote_number;
    });
    await processQuoteReminders();
    expect(reached).toEqual([`About ${both[0]}`]);
    getDb().run("DELETE FROM reminder_rules");
  });

  test("editing never changes what it is", async () => {
    const proforma = newProforma();
    const quote = newQuote();
    const body = newQuoteBody();
    expect((await call("PUT", `/quotes/${proforma.id}`, body)).json.data.kind).toBe("proforma");
    expect(
      (await call("PUT", `/quotes/${proforma.id}`, { ...body, kind: "proforma" })).status,
    ).toBe(200);
    for (const [id, kind] of [
      [proforma.id, "quote"],
      [quote.id, "proforma"],
    ]) {
      const res = await call("PUT", `/quotes/${id}`, { ...body, kind });
      expect(res.status).toBe(400);
      expect(res.json).toMatchObject({
        code: "KIND_FIXED",
        errors: { kind: ["Can't be changed"] },
      });
    }
    expect((await call("POST", "/quotes", { ...body, kind: "invoice" })).status).toBe(400);
  });
});

const newQuoteBody = (): NewQuote => ({
  customer_id: customerId,
  issue_date: "2026-12-03",
  currency: "EUR",
  items: [line("Website", 900)],
});

describe("turning it into an invoice", () => {
  test("from a draft and from one that went out, with everything on it", () => {
    const extra = {
      notes: "Thank you",
      discount_type: "percentage" as const,
      discount_value: 10,
      service_date: "2026-12-05",
      locale: "de",
    };
    for (const send of [false, true]) {
      const proforma = newProforma(extra);
      if (send) sendQuote(proforma.id);
      const invoice = invoiced(proforma);
      expect(invoice).toMatchObject({
        status: "draft",
        total: proforma.total,
        currency: "EUR",
        ...extra,
      });
      expect(getQuote(proforma.id)).toMatchObject({
        status: "converted",
        converted_invoice_id: invoice.id,
      });
    }
  });

  test("ten times at once makes one invoice", async () => {
    const { id } = newProforma();
    const before = invoiceCount();
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => call("POST", `/quotes/${id}/convert`)),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([201, ...Array(9).fill(400)]);
    expect(answers.find(({ status }) => status === 400)!.json.error).toBe(
      "This pro forma invoice has already been converted",
    );
    expect(invoiceCount()).toBe(before + 1);
  });

  test("an invoice that is deleted for good opens it again", () => {
    const proforma = newProforma();
    const quote = newQuote();
    acceptQuote(quote.id);
    for (const { id } of [proforma, quote]) {
      const invoice = invoiced({ id });
      deleteInvoice(invoice.id);
      permanentlyDeleteInvoice(invoice.id);
    }
    expect(getQuote(proforma.id)).toMatchObject({ status: "sent", converted_invoice_id: null });
    expect(getQuote(quote.id)).toMatchObject({ status: "accepted", converted_invoice_id: null });
    expect(convertToInvoice(proforma.id).success).toBe(true);
  });
});

const invoiceCount = () =>
  (getDb().query("SELECT COUNT(*) AS n FROM invoices").get() as { n: number }).n;

describe("made from a quote", () => {
  const madeFrom = (quote: { id: string }) => {
    const result = createProformaFromQuote(quote.id);
    if (!result.success) throw new Error(result.error);
    return result.data;
  };

  test("has the lines its invoice would get, and the quote stays as it is", () => {
    updateSettings({ quote_notes: "This offer is valid for 30 days." });
    const quote = newQuote({
      notes: "This offer is valid for 30 days.",
      valid_until: "2027-01-31",
      discount_type: "amount",
      discount_value: 50,
      service_period_start: "2026-12-01",
      service_period_end: "2026-12-31",
      locale: "fr",
      tags: ["web"],
      items: [
        line("Phase 1", 0, { kind: "heading" }),
        line("Website", 1000),
        line("Hosting", 200, { is_optional: true }),
        line("Training", 50, { is_optional: true }),
      ],
    });
    acceptQuote(quote.id, { option_ids: [quote.items[2].id] });
    const proforma = madeFrom(quote);
    expect(proforma).toMatchObject({
      kind: "proforma",
      status: "draft",
      from_quote_id: quote.id,
      currency: "EUR",
      locale: "fr",
      discount_type: "amount",
      discount_value: 50,
      service_period_start: "2026-12-01",
      service_period_end: "2026-12-31",
      tags: ["web"],
      total: getQuote(quote.id)!.total,
      // Those speak of an offer.
      notes: null,
      valid_until: null,
      from_quote: { id: quote.id, quote_number: quote.quote_number, status: "accepted" },
    });
    expect(proforma.items.map((item) => item.description)).toEqual([
      "Phase 1",
      "Website",
      "Hosting",
    ]);
    expect(proforma.items.some((item) => item.is_optional)).toBe(false);
    expect(getQuote(quote.id)).toMatchObject({
      status: "accepted",
      proformas: [{ id: proforma.id, quote_number: proforma.quote_number, status: "draft" }],
    });
  });

  test("keeps the total of prices that include tax", () => {
    const quote = newQuote({
      prices_include_tax: true,
      items: [line("Website", 119, { tax_rate: 19 }), line("Support", 9.99, { tax_rate: 19 })],
    });
    expect(madeFrom(quote)).toMatchObject({ total: quote.total, prices_include_tax: 1 });
  });

  test.each([
    "draft",
    "sent",
    "accepted",
  ] as const)("a %s quote is invoiced with it, and never twice", (status) => {
    const quote = newQuote();
    if (status !== "draft") sendQuote(quote.id);
    if (status === "accepted") acceptQuote(quote.id);
    const invoice = invoiced(madeFrom(quote));
    expect(getQuote(quote.id)).toMatchObject({
      status: "converted",
      converted_invoice_id: invoice.id,
    });
    const before = invoiceCount();
    expect(convertToInvoice(quote.id)).toEqual({
      success: false,
      error: "Quote has already been converted",
    });
    expect(createProformaFromQuote(quote.id)).toEqual({
      success: false,
      error: "Quote has already been converted",
    });
    expect(invoiceCount()).toBe(before);
  });

  test("of two for one quote, the second is not invoiced again by mistake", () => {
    const quote = newQuote();
    const [first, second] = [madeFrom(quote), madeFrom(quote)];
    invoiced(first);
    expect(getQuote(second.id)!.from_quote).toMatchObject({ status: "converted" });
  });

  test("a rejected quote stays rejected", () => {
    const quote = newQuote();
    const proforma = madeFrom(quote);
    rejectQuote(quote.id);
    invoiced(proforma);
    expect(getQuote(quote.id)).toMatchObject({ status: "rejected", converted_invoice_id: null });
  });

  test("is refused while the options of the quote are open", async () => {
    const quote = newQuote({ items: [line("Hosting", 200, { is_optional: true })] });
    const res = await call("POST", `/quotes/${quote.id}/duplicate`, { kind: "proforma" });
    expect(res.status).toBe(400);
    expect(res.json.success).toBe(false);
  });

  test("an invoice gets the default notes where the document has none", () => {
    updateSettings({ default_notes: "No VAT, small business" });
    expect(invoiced(newQuote()).notes).toBe("No VAT, small business");
    expect(invoiced(newProforma({ notes: " " })).notes).toBe("No VAT, small business");
    expect(invoiced(newProforma({ notes: "Thank you" })).notes).toBe("Thank you");
    updateSettings({ default_notes: "" });
    expect(invoiced(newProforma()).notes).toBeNull();
  });

  test("deleting the invoice for good opens both again", () => {
    const quote = newQuote();
    const proforma = madeFrom(quote);
    const invoice = invoiced(proforma);
    deleteInvoice(invoice.id);
    permanentlyDeleteInvoice(invoice.id);
    expect(getQuote(proforma.id)!.status).toBe("sent");
    expect(getQuote(quote.id)!.status).toBe("accepted");
  });

  test("a quote in the trash is not linked any more", () => {
    const quote = newQuote();
    const proforma = madeFrom(quote);
    deleteQuote(quote.id);
    expect(getQuote(proforma.id)!.from_quote).toBeNull();
    expect(convertToInvoice(proforma.id).success).toBe(true);
  });
});

describe("the API", () => {
  test("creates, lists, counts and copies by kind", async () => {
    getDb().run("DELETE FROM quotes");
    const quote = newQuote();
    const made = await call("POST", "/quotes", { ...newQuoteBody(), kind: "proforma" });
    expect(made.status).toBe(201);
    expect(made.json.data).toMatchObject({
      kind: "proforma",
      from_quote_id: null,
      status: "draft",
    });

    const ids = async (query: string) =>
      (await call("GET", `/quotes${query}`)).json.data.items
        .map((q: { id: string }) => q.id)
        .sort();
    // A client from before pro forma invoices asks without a kind.
    expect(await ids("")).toEqual([quote.id]);
    expect(await ids("?kind=quote")).toEqual([quote.id]);
    expect(await ids("?kind=proforma")).toEqual([made.json.data.id]);
    expect(await ids("?kind=all")).toEqual([quote.id, made.json.data.id].sort());
    expect(await ids("?kind=invoice")).toEqual([]);

    newProforma();
    const counts = async (query: string) => (await call("GET", `/quotes/counts${query}`)).json.data;
    const by_kind = { quote: 1, proforma: 2 };
    for (const [query, count] of [
      ["", 1],
      ["?kind=quote", 1],
      ["?kind=proforma", 2],
      ["?kind=all", 3],
      ["?kind=invoice", 0],
    ] as const) {
      expect(await counts(query)).toMatchObject({
        by_status: { draft: count },
        total: count,
        by_kind,
      });
    }

    const copy = await call("POST", `/quotes/${made.json.data.id}/duplicate`);
    expect(copy.json.data).toMatchObject({
      kind: "proforma",
      status: "draft",
      from_quote_id: null,
    });
    expect(duplicateQuote(quote.id)!.kind).toBe("quote");
    const from = await call("POST", `/quotes/${quote.id}/duplicate`, { kind: "proforma" });
    expect(from.status).toBe(201);
    expect(from.json.data).toMatchObject({ kind: "proforma", from_quote_id: quote.id });
    expect((await call("GET", `/quotes/${quote.id}`)).json.data.kind).toBe("quote");
  });

  test("the customer's page says what it is, and not what else is known", async () => {
    const quote = newQuote();
    const result = createProformaFromQuote(quote.id);
    if (!result.success) throw new Error(result.error);
    sendQuote(result.data.id);
    const { share_token } = publishQuote(result.data.id)!;
    const { json } = await call("GET", `/public/quotes/${share_token}`, undefined, false);
    expect(json.data.quote.kind).toBe("proforma");
    for (const key of ["from_quote_id", "from_quote", "proformas"]) {
      expect(json.data.quote).not.toHaveProperty(key);
    }
  });

  test("the customer's page says when the invoice went out", async () => {
    const quote = newProforma();
    const { share_token } = publishQuote(quote.id)!;
    const issued = async () =>
      (await call("GET", `/public/quotes/${share_token}`, undefined, false)).json.data
        .invoice_issued;
    expect(await issued()).toBe(false);
    const invoice = invoiced(quote);
    // Only a draft so far.
    expect(await issued()).toBe(false);
    markSent(invoice.id);
    expect(await issued()).toBe(true);
    voidInvoice(invoice.id);
    expect(await issued()).toBe(false);
  });

  test("the activity log knows the kind", async () => {
    const made = await call("POST", "/quotes", { ...newQuoteBody(), kind: "proforma" });
    const { id, quote_number } = made.json.data;
    await call("POST", `/quotes/${id}/convert`);
    const entries = getResourceActivity("quote", id);
    expect(entries.map((entry) => entry.action).sort()).toEqual(["converted", "created"]);
    for (const entry of entries) {
      expect(entry.resource_type).toBe("quote");
      const metadata =
        typeof entry.metadata === "string" ? JSON.parse(entry.metadata) : entry.metadata;
      expect(metadata).toMatchObject({ kind: "proforma", quote_number });
    }
  });
});

describe("reports and exports", () => {
  test("say the same with and without one", async () => {
    const range = "date_from=2026-01-01&date_to=2026-12-31&consultant_number=1001&client_number=1";
    const paths = [
      "/dashboard/stats",
      "/dashboard/revenue-chart",
      "/dashboard/recent-invoices",
      "/dashboard/top-customers",
      ...[
        "tax-summary",
        "tax-summary/csv",
        "aging",
        "aging/csv",
        "written-off",
        "revenue-by-customer",
        "revenue-by-customer/csv",
        "revenue-by-product",
        "revenue-by-product/csv",
        "expenses-by-category",
        "profit-loss",
        "profit-loss/csv",
        "currency-breakdown",
        "currency-breakdown/csv",
        "cash-flow-forecast",
        "cash-flow-forecast/csv",
        "accounting-export/csv",
        "accounting-export/datev",
      ].map((report) => `/reports/${report}?${range}`),
      "/invoices",
    ];
    const invoice = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      currency: "EUR",
      items: [line("Work", 100)],
    });
    markSent(invoice.id);
    updateSettings({ base_currency: "EUR", currency: "EUR" });
    // The clock stands still, for reports that say when they were made.
    setSystemTime(new Date("2026-12-24T12:00:00Z"));
    const everything = async () => {
      const answers = [];
      for (const path of paths) {
        const { status, text } = await call("GET", path);
        answers.push({ path, status, text });
      }
      return answers;
    };
    const before = await everything();
    expect(before.filter(({ status }) => status !== 200)).toEqual([]);
    sendQuote(newProforma({ issue_date: "2026-12-24" }).id);
    const paid = newProforma({ issue_date: "2026-12-24" });
    recordQuoteSent(paid.id, ["ada@client.example"]);
    expect(await everything()).toEqual(before);
  });
});

describe("the paper", () => {
  const LANGUAGES = Object.keys(DOCUMENT_WORDS) as (keyof typeof DOCUMENT_WORDS)[];
  const text = (html: string) =>
    html
      .replace(/<style[\s\S]*?<\/style>/g, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ");
  const count = (within: string, what: string) => within.split(what).length - 1;

  const papers = () =>
    LANGUAGES.flatMap((locale) =>
      listTemplates()
        .filter((template) => template.type === "builtin")
        .map((template) => ({ locale, template })),
    );

  test("says in every language and template what it is, once", () => {
    updateSettings({ company_country: "GB" });
    expect(papers()).toHaveLength(25);
    for (const { locale, template } of papers()) {
      const words = DOCUMENT_WORDS[locale];
      const { id } = newProforma({
        locale,
        template_id: template.id,
        valid_until: "2027-01-15",
        items: [line("Website", 1000, { tax_rate: 17.5 })],
      });
      const paper = text(renderQuoteHtml(id)!);
      expect(paper).toContain(words.kinds.proforma);
      expect(count(paper, words.not_an_invoice)).toBe(1);
      expect(paper).toContain(words.valid_until);
      // Where to pay, also in the templates that leave it out of an invoice.
      expect(paper).toContain(words.pay_by_transfer);
      expect(count(paper, "IBAN: DE89 3704 0044 0532 0130 00")).toBe(1);
      expect(paper).not.toContain(words.tax_on_invoice);
      expect(paper).toMatch(/17[.,]5\s?%/);
    }
  });

  test.each([
    "DE",
    "AT",
    "CH",
    "LI",
    "NL",
    "FR",
    "ES",
    "Griechenland",
    // Nobody knows where it is.
    "",
    "Atlantis",
  ])("of a business in '%s' leaves the tax to the invoice", (company_country) => {
    updateSettings({ company_country });
    for (const { locale, template } of papers()) {
      const words = DOCUMENT_WORDS[locale];
      const { id } = newProforma({
        locale,
        template_id: template.id,
        items: [line("Website", 400, { tax_rate: 17.5 })],
      });
      const paper = text(renderQuoteHtml(id)!);
      expect(count(paper, words.not_an_invoice)).toBe(1);
      expect(count(paper, words.tax_on_invoice)).toBe(1);
      // Neither the rate nor the amount, only the totals.
      expect(paper).not.toMatch(/17[.,]5/);
      expect(paper).not.toMatch(/(?<![\d.,])70[.,]00/);
      expect(paper).toMatch(/470[.,]00/);
      expect(paper).toMatch(/400[.,]00/);
    }
    // A quote of the same business has them, as before.
    const quote = newQuote({ items: [line("Website", 400, { tax_rate: 17.5 })] });
    expect(text(renderQuoteHtml(quote.id)!)).toMatch(/17[.,]5\s?%/);
  });

  test.each(["GB", "TR", "US", "CA"])("of a business in %s shows it", (company_country) => {
    updateSettings({ company_country });
    const { id } = newProforma({ items: [line("Website", 400, { tax_rate: 17.5 })] });
    const paper = text(renderQuoteHtml(id)!);
    expect(paper).toMatch(/17[.,]5\s?%/);
    expect(paper).toMatch(/(?<![\d.,])70[.,]00/);
    expect(paper).not.toContain(DOCUMENT_WORDS.en.tax_on_invoice);
  });

  test("the table of the lines has no empty column where the tax would be", () => {
    const items: NewLine[] = [
      { kind: "heading", description: "Design" },
      line("Website", 400),
      { kind: "text", description: "Two rounds" },
      { kind: "subtotal", description: "Sum" },
    ] as NewLine[];
    /** How many columns each row of the lines fills. */
    const columns = (html: string) =>
      [
        .../<table[^>]*>(?:(?!<table).)*?Website.*?<\/table>/s
          .exec(html)![0]
          .matchAll(/<tr.*?<\/tr>/gs),
      ].map(([row]) =>
        [...row.matchAll(/<t[dh][^>]*?(?:colspan="(\d+)"[^>]*)?>/g)].reduce(
          (sum, [, span]) => sum + Number(span ?? 1),
          0,
        ),
      );
    for (const { template } of papers().filter(({ locale }) => locale === "en")) {
      const { id } = newProforma({ template_id: template.id, items });
      updateSettings({ company_country: "GB" });
      const all = columns(renderQuoteHtml(id)!);
      updateSettings({ company_country: "DE" });
      const fewer = columns(renderQuoteHtml(id)!);
      expect(all.length).toBeGreaterThan(4);
      expect(new Set(all).size).toBe(1);
      expect(new Set(fewer).size).toBe(1);
      // Minimal prints the rate below the description, so it has no such column.
      const { name } = template;
      expect([name, all[0] - fewer[0]]).toEqual([name, name === "Minimal" ? 0 : 1]);
    }
  });

  test("without tax there is nothing to say about it", () => {
    updateSettings({ company_country: "DE" });
    const { id } = newProforma({ items: [line("Website", 1000, { tax_rate: 0 })] });
    expect(buildQuoteContext(id)!.labels.tax_on_invoice).toBe("");
  });

  test("asks for the whole total by its payment code, until there is an invoice", () => {
    const proforma = newProforma();
    const printed = buildQuoteContext(proforma.id)!;
    expect(printed.epc_qr!.payload).toContain("EUR1200.00");
    expect(printed.epc_qr!.payload).toContain(proforma.quote_number);
    expect(printed).toMatchObject({
      is_quote: true,
      is_proforma: true,
      document_title: "Pro forma invoice",
      labels: { bank_details: DOCUMENT_WORDS.en.pay_by_transfer, due_date: "Valid until" },
    });
    const invoice = invoiced(proforma);
    const drafted = buildQuoteContext(proforma.id)!;
    expect(drafted.epc_qr).toBeNull();
    expect(drafted.company.bank_details).toBe(printed.company.bank_details);
    // Once the invoice went out, that one says where to pay.
    markSent(invoice.id);
    expect(buildQuoteContext(proforma.id)).toMatchObject({
      company: { bank_details: "" },
      bank_text: "",
    });
    voidInvoice(invoice.id);
    expect(buildQuoteContext(proforma.id)!.company.bank_details).not.toBe("");
  });

  test("the Turkish line about e-documents is not for it", () => {
    updateSettings({ company_country: "TR" });
    const { id } = newProforma({ locale: "tr" });
    expect(buildQuoteContext(id)!.labels.not_an_e_document).toBe("");
    expect(text(renderQuoteHtml(id)!)).toContain("fatura yerine geçmez");
  });

  describe("in an own template that doesn't know it", () => {
    const ownTemplate = (html_content: string) =>
      createTemplate({ name: `Own ${Math.random()}`, html_content }).id;
    const { not_an_invoice, tax_on_invoice } = DOCUMENT_WORDS.en;

    const builtinOf071 = (name: string) =>
      readFileSync(join(import.meta.dir, "fixtures", `template-${name}-v0.7.1.mustache`), "utf8");

    test("both sentences are in front of the notes", () => {
      updateSettings({ company_country: "DE" });
      const template_id = ownTemplate(builtinOf071("inkvoice"));
      for (const notes of [undefined, "Thank you"]) {
        const items = [line("Website", 1000, { tax_rate: 17.5 })];
        const paper = text(renderQuoteHtml(newProforma({ template_id, notes, items }).id)!);
        expect(paper).toContain([not_an_invoice, tax_on_invoice, notes].filter(Boolean).join(" "));
        expect(paper).not.toMatch(/17[.,]5/);
      }
    });

    test("they are at the end where it prints no notes, and no % is left alone", () => {
      updateSettings({ company_country: "DE" });
      const template_id = ownTemplate(
        "<html><body>{{document_title}}{{#lines}}<p>{{description}} [{{tax_rate}}%]</p>{{/lines}}</body></html>",
      );
      const paper = renderQuoteHtml(newProforma({ template_id }).id)!;
      expect(text(paper)).toContain(`Website [] ${not_an_invoice} ${tax_on_invoice}`);
      expect(text(paper)).toContain("IBAN: DE89 3704 0044 0532 0130 00");
      expect(paper).toEndWith("</body></html>");
      // A quote in it stays as it was.
      expect(text(renderQuoteHtml(newQuote({ template_id }).id)!).trim()).toBe(
        "Quote Website [20%]",
      );
    });

    test.each([
      "editorial",
      "din5008",
    ])("%s from 0.7.1, with its title typed in, is not used for it", (name) => {
      updateSettings({ company_country: "DE" });
      const template_id = ownTemplate(builtinOf071(name));
      const { id: inkvoice } = listTemplates().find((template) => template.name === "Inkvoice")!;
      const printed = (id: string) =>
        renderQuoteHtml(id)!.replace(/PRO-\d+-\d+|;base64,[^"]+/g, "");
      const paper = printed(newProforma({ template_id }).id);
      expect(paper).toBe(printed(newProforma({ template_id: inkvoice }).id));
      expect(text(paper)).toContain(not_an_invoice);
      // For a quote it is.
      const quote = renderQuoteHtml(newQuote({ template_id }).id)!;
      expect(text(quote)).toContain(name === "editorial" ? "Invoice" : "Angebot");
      expect(quote).not.toContain(not_an_invoice);
    });
  });
});

describe("the email", () => {
  test("is about a pro forma invoice in every language, also with an own text for quotes", () => {
    updateSettings({ quote_email_subject: "My offer", quote_email_body: "Take it" });
    for (const locale of Object.keys(DOCUMENT_WORDS) as (keyof typeof DOCUMENT_WORDS)[]) {
      const quote = getQuote(newProforma({ locale }).id)!;
      const email = quoteEmail(quote, "https://example.test/x");
      expect(email.subject).toContain(quote.quote_number);
      expect(email.subject).toContain("Studio Nord");
      expect(email.subject.toLowerCase()).toContain(
        DOCUMENT_WORDS[locale].kinds.proforma.toLowerCase(),
      );
      expect(email.html).not.toContain("Take it");
    }
    expect(quoteEmail(getQuote(newQuote().id)!, null).subject).toBe("My offer");
    updateSettings({ quote_email_subject: "", quote_email_body: "" });
  });
});
