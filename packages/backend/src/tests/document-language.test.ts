// The paper speaks the customer's language: every built-in template, in every
// language, as invoice, credit note and quote. What went out stays as it was.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { templates } from "../routes/templates";
import { BUILTIN_TEMPLATES } from "../services/builtin-templates";
import { createCustomField } from "../services/custom-fields.service";
import { createCustomer } from "../services/customer.service";
import { DOCUMENT_WORDS, documentLanguage, documentTexts } from "../services/document-words";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import {
  buildInvoiceContext,
  buildQuoteContext,
  renderInvoiceHtml,
  renderQuoteHtml,
} from "../services/pdf.service";
import { createQuote, getQuote, publishQuote, updateQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { createTemplate, getTemplate } from "../services/template.service";
import { formatDateStr, todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { type DocumentLanguage, taxIdName, taxName, vatIdOf } from "../utils/tax-name";

const TEST_DB = "./data/test-document-language.db";
const LANGUAGES = Object.keys(DOCUMENT_WORDS) as DocumentLanguage[];
const LOCALES = { en: "en-GB", tr: "tr-TR", de: "de-DE", es: "es-ES", fr: "fr-FR" };

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({
    locale: "en-GB",
    company_name: "Acme",
    company_country: "FR",
    company_tax_id: "FR12345678901",
    company_tax_number: "T-1",
    company_phone: "0123",
    company_iban: "DE89 3704 0044 0532 0130 00",
    company_bic: "COBADEFFXXX",
    pdf_epc_qr_enabled: "true",
    pdf_qr_code_enabled: "true",
    public_url: "https://billing.example.com",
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

const templateId = (name: string) =>
  (getDb().query("SELECT id FROM templates WHERE name = ?").get(name) as { id: string }).id;

const customer = (language?: string) =>
  createCustomer({ name: "Zz", country: "FR", tax_id: "FR99999999999", phone: "0456", language });

const document = (customerId: string, name: string, extra = {}) => ({
  customer_id: customerId,
  template_id: templateId(name),
  issue_date: "2026-12-01",
  currency: "EUR",
  service_period_start: "2026-11-01",
  service_period_end: "2026-11-30",
  notes: "Zz",
  discount_type: "percentage" as const,
  discount_value: 10,
  items: [{ description: "Zz", quantity: 2, unit_price: 500, unit: "hour", tax_rate: 20 }],
  ...extra,
});

function invoice(customerId: string, name: string, extra = {}): string {
  const { id } = createInvoice({
    ...document(customerId, name, extra),
    due_date: "2026-12-31",
    payment_terms: "Net 30",
  });
  return id;
}

function sent(customerId: string, name: string): string {
  const id = invoice(customerId, name);
  finaliseForSending(id);
  return id;
}

function creditNote(invoiceId: string, items?: { item_id: string; quantity: number }[]): string {
  const credit = createCreditNote(invoiceId, items && { items });
  if (!credit.success) throw new Error(credit.error);
  finaliseForSending(credit.data.id);
  return credit.data.id;
}

const quote = (customerId: string, name: string) =>
  createQuote({ ...document(customerId, name), valid_until: "2027-01-15" }).id;

/** The texts on the page, one per element, and the ones for screen readers. */
function texts(html: string | null): string[] {
  const body = html!.slice(html!.indexOf("<body"));
  const alts = [...body.matchAll(/ alt="([^"]+)"/g)].map(([, alt]) => alt);
  return [...body.replace(/<!--[\s\S]*?-->/g, "").split(/<[^>]+>/), ...alts]
    .map((text) =>
      text
        .replaceAll("&#39;", "'")
        .replaceAll("&#x2F;", "/")
        .replace(/&nbsp;|\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
}

const langOf = (html: string | null) => html!.match(/<html lang="(\w+)"/)?.[1];

describe("the word list", () => {
  const flat = (words: object, path = ""): [string, string][] =>
    Object.entries(words).flatMap(([key, value]) =>
      typeof value === "string" ? [[path + key, value]] : flat(value, `${path + key}.`),
    );

  test("has every word in every language, with the same values to fill in", () => {
    const english = flat(DOCUMENT_WORDS.en);
    const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
    for (const language of LANGUAGES) {
      const words = flat(DOCUMENT_WORDS[language]);
      expect(words.map(([key]) => key)).toEqual(english.map(([key]) => key));
      for (const [i, [, text]] of words.entries()) {
        expect(text.trim()).not.toBe("");
        expect(holes(text)).toEqual(holes(english[i][1]));
      }
    }
  });

  test("calls the documents what the customer's page calls them", () => {
    const locales = join(import.meta.dir, "../../../frontend/src/i18n/locales");
    for (const language of LANGUAGES) {
      const page = JSON.parse(readFileSync(join(locales, `${language}.json`), "utf-8")).public;
      const { invoice, credit_note, quote, proforma } = page;
      expect(DOCUMENT_WORDS[language].kinds).toEqual({ invoice, credit_note, quote, proforma });
    }
  });

  test("a language without words of its own gets English ones", () => {
    for (const locale of ["it-IT", "ja-JP", "xx", "", null, undefined]) {
      expect(documentLanguage(locale)).toBe("en");
    }
    expect(documentLanguage("de-AT")).toBe("de");
  });
});

describe.each(BUILTIN_TEMPLATES)("$name", ({ name }) => {
  test.each(LANGUAGES)("prints invoices, credit notes and quotes in %s", (language) => {
    const words = DOCUMENT_WORDS[language];
    const customerId = customer(LOCALES[language]).id;
    const invoiceId = sent(customerId, name);
    recordPayment(invoiceId, { amount: 100, payment_date: "2026-12-05", method: "cash" });
    const [item] = getInvoice(invoiceId)!.items;
    const creditId = creditNote(invoiceId, [{ item_id: item.id, quantity: 1 }]);
    const pages = {
      invoice: renderInvoiceHtml(invoiceId),
      credit_note: renderInvoiceHtml(creditId),
      quote: renderQuoteHtml(quote(customerId, name)),
    };
    // What only another language says. A word can be the same in two.
    const own = new Set(Object.values(words).filter((word) => typeof word === "string"));
    const foreign = LANGUAGES.filter((other) => other !== language).flatMap((other) =>
      Object.values(DOCUMENT_WORDS[other]).filter(
        (word) => typeof word === "string" && !own.has(word) && !word.includes("{"),
      ),
    ) as string[];
    for (const [kind, html] of Object.entries(pages) as [keyof typeof pages, string][]) {
      const page = texts(html);
      expect(langOf(html)).toBe(language);
      expect(page.some((text) => text.startsWith(words.kinds[kind]))).toBe(true);
      expect(page.join(" ")).toContain(words.description);
      expect(page.join(" ")).toContain(taxName({ country: "FR" }, language));
      for (const text of page) {
        expect(foreign).not.toContain(text.replace(/\u00a0?:$/, ""));
        // A label the context doesn't have leaves its colon or nothing behind.
        expect(text).not.toMatch(/^:|\{|undefined|null/);
      }
    }
    expect(texts(pages.invoice)).toContain(words.methods.cash);
    expect(texts(pages.invoice)).toContain(words.credit_notes);
    expect(texts(pages.credit_note).join(" ")).not.toContain(words.due_date);
    expect(texts(pages.quote).join(" ")).toContain(words.valid_until);
  });

  test("what went out before the update keeps the words the template had", () => {
    const customerId = customer("fr-FR").id;
    const id = sent(customerId, name);
    recordPayment(id, { amount: 100, payment_date: "2026-12-05", method: "bank_transfer" });
    getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [id]);
    const html = renderInvoiceHtml(id);
    const page = texts(html).join(" | ");
    const [language, ...before] = {
      Inkvoice: ["en", "To", "Sales tax", "U.P. (net)", "Total (excl.)", "Total (inc. tax)"],
      Editorial: ["en", "Bill To", "Unit Price", "Tax", "Total Due", "Payment Terms"],
      Swiss: ["en", "Bill To", "Unit Price", "Tax", "Total", "Payment Terms"],
      Minimal: ["en", "Bill to", "Unit price", "All amounts in EUR.", "Payment terms"],
      "DIN 5008": ["de", "USt.", "Einzelpreis (netto)", "Methode", "Betrag in EUR"],
    }[name]!;
    expect(langOf(html)).toBe(language);
    for (const text of [...before, language === "de" ? "Offener Betrag" : "Balance Due"]) {
      expect(` | ${page} | `).toContain(` | ${text} | `);
    }
    expect(page).toContain("bank_transfer");
    expect(page).toContain("Tax 20% (20%)");
    // Amounts were in the customer's language already.
    expect(page).toMatch(/1\s080,00\s€/);
  });
});

describe("the language of a document", () => {
  const language = (id: string) => langOf(renderInvoiceHtml(id));
  const setLanguage = (id: string, value: string | null) =>
    getDb().run("UPDATE customers SET language = ? WHERE id = ?", [value, id]);

  test("is its own, then the customer's, then the workspace's", () => {
    const german = customer("de-DE").id;
    expect(language(invoice(german, "Swiss", { locale: "es-ES" }))).toBe("es");
    expect(language(invoice(german, "Swiss"))).toBe("de");
    expect(language(invoice(customer().id, "Swiss"))).toBe("en");
  });

  test("is also that of a draft's number", () => {
    const { id } = customer("fr-FR");
    const draft = createInvoice({ customer_id: id, issue_date: "2026-12-01", items: [] });
    const { invoice_number } = buildInvoiceContext(draft.id)!;
    expect(invoice_number).toBe(draft.invoice_number.replace("DRAFT-", "BROUILLON-"));
    expect(invoice_number).toStartWith("BROUILLON-");
  });

  test("stays the one it went out in", () => {
    const { id } = customer("de-DE");
    const draft = invoice(id, "Swiss");
    const issued = sent(id, "Swiss");
    const plain = customer();
    const inWorkspaceLanguage = sent(plain.id, "Swiss");
    const page = renderInvoiceHtml(issued);
    const plainPage = renderInvoiceHtml(inWorkspaceLanguage);
    setLanguage(id, "tr-TR");
    setLanguage(plain.id, "tr-TR");
    expect(renderInvoiceHtml(issued)).toBe(page);
    expect(renderInvoiceHtml(inWorkspaceLanguage)).toBe(plainPage);
    expect(language(draft)).toBe("tr");

    updateSettings({ locale: "fr-FR" });
    expect(texts(renderInvoiceHtml(inWorkspaceLanguage))).toContain("Bill to");
    updateSettings({ locale: "en-GB" });
  });

  test("is German in DIN 5008 when only the Region setting says something else", () => {
    updateSettings({ number_format: "1,000.00", locale: "en-US" });
    const plain = customer().id;
    const german = (html: string | null) => {
      expect(langOf(html)).toBe("de");
      const page = texts(html).join(" ");
      for (const text of ["Frankreich", "2 Stunde", "USt."]) expect(page).toContain(text);
      return page;
    };
    const issued = sent(plain, "DIN 5008");
    const page = german(renderInvoiceHtml(issued));
    expect(page).toContain("Zahlbar innerhalb von 30 Tagen ohne Abzug");
    // Amounts keep the number format of Settings.
    expect(page).toContain("€1,080.00");
    german(renderInvoiceHtml(creditNote(issued)));
    german(renderInvoiceHtml(invoice(plain, "DIN 5008")));
    const quoteId = quote(plain, "DIN 5008");
    german(renderQuoteHtml(quoteId));
    publishQuote(quoteId);
    german(renderQuoteHtml(quoteId));

    // An issued one stays as it is, whatever is chosen later.
    setLanguage(plain, "es-ES");
    updateSettings({ locale: "fr-FR" });
    german(renderInvoiceHtml(issued));
    // The customer's own language counts, and the document's before it.
    expect(language(sent(plain, "DIN 5008"))).toBe("es");
    expect(language(invoice(plain, "DIN 5008", { locale: "tr-TR" }))).toBe("tr");
    // The other templates go by the Region setting.
    expect(language(sent(customer().id, "Swiss"))).toBe("fr");
    updateSettings({ number_format: "", locale: "en-GB" });
  });

  test("a copy of DIN 5008 is German too, a page of your own goes by Region", () => {
    const html = getTemplate(templateId("DIN 5008"))!.html_content;
    const copy = createTemplate({ name: "Copy", html_content: html }).id;
    const own = createTemplate({
      name: "Own",
      html_content: '<html lang="{{labels.lang}}"><body>{{labels.title}}</body></html>',
    }).id;
    const plain = customer().id;
    expect(language(invoice(plain, "Swiss", { template_id: copy }))).toBe("de");
    expect(language(invoice(plain, "Swiss", { template_id: own }))).toBe("en");
  });

  test("a quote that is out takes the customer's new language when it is edited", () => {
    const { id } = customer("de-DE");
    const quoteId = quote(id, "Swiss");
    publishQuote(quoteId);
    setLanguage(id, "es-ES");
    expect(langOf(renderQuoteHtml(quoteId))).toBe("de");
    updateQuote(quoteId, { ...document(id, "Swiss"), valid_until: "2027-01-20" });
    expect(getQuote(quoteId)!.issued_locale).toBe("es-ES");
    expect(langOf(renderQuoteHtml(quoteId))).toBe("es");
  });
});

test("the variables from before keep their values, so other templates print as before", () => {
  const customerId = customer("de-DE").id;
  const { id: template_id } = createTemplate({
    name: "Our own",
    html_content:
      "<p>{{document_title}}{{^document_title}}Invoice{{/document_title}}|{{#tax_summary}}{{name}}|{{/tax_summary}}{{#items}}{{tax_label}}|{{/items}}{{#payments}}{{method}}{{/payments}}</p>",
  });
  const id = invoice(customerId, "Swiss", { template_id });
  finaliseForSending(id);
  recordPayment(id, { amount: 100, payment_date: "2026-12-05", method: "cash" });
  expect(renderInvoiceHtml(id)).toContain("<p>Invoice|Tax 20%|20%|cash</p>");
  expect(renderInvoiceHtml(creditNote(id))).toContain("<p>Credit note|Tax 20%|20%|</p>");
  expect(buildInvoiceContext(id)!.labels).toMatchObject({ title: "Rechnung", tax: "USt." });
});

test("the editor and the docs list every label", () => {
  const root = join(import.meta.dir, "../../../..");
  const read = (file: string) => readFileSync(join(root, file), "utf-8");
  const editor = read("packages/frontend/src/pages/Templates.tsx").match(
    /const LABELS[^{]*\{([\s\S]*?)\n\};/,
  )![1];
  const id = invoice(customer().id, "Swiss");
  const labels = Object.keys(buildInvoiceContext(id)!.labels).sort();
  expect([...editor.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name).sort()).toEqual(labels);
  const docs = read("docs/TEMPLATE_VARIABLES.md").matchAll(/^\| `\{\{labels\.(\w+)\}\}`/gm);
  expect([...docs].map(([, name]) => name).sort()).toEqual(labels);
});

test("the editor's preview is in the workspace's language, DIN 5008 in German", async () => {
  updateSettings({ locale: "de-DE", company_country: "CH", date_format: "DD.MM.YYYY" });
  const app = new Hono<{ Variables: { user: { is_admin: boolean } } }>()
    .use(async (c, next) => {
      c.set("user", { is_admin: true });
      await next();
    })
    .route("/", templates);
  for (const { name } of BUILTIN_TEMPLATES) {
    const response = await app.request(`/${templateId(name)}/preview`, { method: "POST" });
    const page = texts(await response.text()).join(" ");
    expect(page).toContain("Rechnung");
    expect(page).toContain("01.05.2026");
    expect(page).toMatch(/MWST/);
    expect(page).not.toMatch(/invoice\b|\bto\b/i);
  }
  updateSettings({ locale: "en-GB", company_country: "FR", date_format: "" });
  const preview = async (name: string) =>
    langOf(await (await app.request(`/${templateId(name)}/preview`, { method: "POST" })).text());
  expect(await preview("Swiss")).toBe("en");
  expect(await preview("DIN 5008")).toBe("de");
});

describe("the name of the month is in the language of the words", () => {
  const LONG = { en: "31 December 2026", de: "31. Dezember 2026", tr: "31 Aralık 2026" };
  const due = (id: string) => buildInvoiceContext(id)!.due_date;
  beforeAll(() => updateSettings({ locale: "de-DE", date_format: "D MMMM YYYY" }));
  afterAll(() => updateSettings({ locale: "en-GB", date_format: "" }));

  test("German for a German business, English for its customer in English or Dutch", () => {
    for (const { name } of BUILTIN_TEMPLATES) {
      expect(due(sent(customer().id, name))).toBe(LONG.de);
      expect(due(sent(customer("tr-TR").id, name))).toBe(LONG.tr);
      expect(due(sent(customer("en-US").id, name))).toBe(LONG.en);
      expect(due(sent(customer("nl-NL").id, name))).toBe(LONG.en);
    }
  });

  test("everywhere on the document, with its own fields and the offer for paying early", () => {
    createCustomField({ place: "document", label: "Delivery note of", type: "date" });
    const id = invoice(customer().id, "Swiss", {
      custom_fields: { delivery_note_of: "2026-10-03" },
    });
    finaliseForSending(id);
    recordPayment(id, { amount: 10, payment_date: "2026-12-05" });
    const context = buildInvoiceContext(id)!;
    expect(context.issue_date).toBe("1. Dezember 2026");
    expect(context.service_period).toEqual({
      start: "1. November 2026",
      end: "30. November 2026",
      until: "bis 30. November 2026",
    });
    expect(context.custom).toMatchObject({ delivery_note_of: "3. Oktober 2026" });
    expect(context.payments[0].payment_date).toBe("5. Dezember 2026");
    const offering = invoice(customer().id, "Swiss", {
      issue_date: todayIso(),
      cash_discount_type: "percentage",
      cash_discount_value: 2,
      cash_discount_days: 10,
    });
    const { until } = getInvoice(offering)!.discount_offer!;
    // No line of the sentence ends inside its date.
    const printed = formatDateStr(until, "D MMMM YYYY", undefined, "de").replaceAll(" ", "\u00a0");
    expect(buildInvoiceContext(offering)!.early_payment_offer).toContain(`bis zum ${printed}`);
    expect(buildInvoiceContext(creditNote(id))!).toMatchObject({
      corrected_invoice: { dated: "vom 1. Dezember 2026" },
    });
    const offer = buildQuoteContext(quote(customer().id, "Swiss"))!;
    expect([offer.issue_date, offer.due_date]).toEqual(["1. Dezember 2026", "15. Januar 2027"]);
  });

  test("only these long dates get the room for them in the built-in templates", () => {
    const html = () =>
      BUILTIN_TEMPLATES.map(({ name }) => renderInvoiceHtml(sent(customer().id, name))).join("\n");
    const room = /class="[^"]* (long|wide)"|<span style="white-space: nowrap">\d/;
    expect(html()).toMatch(room);
    updateSettings({ date_format: "DD.MM.YYYY" });
    expect(html()).not.toMatch(room);
    updateSettings({ date_format: "D MMMM YYYY" });
  });

  test("an invoice from before 0.9.0 is in the language of its template", () => {
    for (const { name } of BUILTIN_TEMPLATES) {
      const id = sent(customer("tr-TR").id, name);
      getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [id]);
      const { labels, due_date } = buildInvoiceContext(id)!;
      expect(labels.lang).toBe(name === "DIN 5008" ? "de" : "en");
      expect(due_date).toBe(LONG[labels.lang as "de" | "en"]);
    }
  });

  test("DIN 5008 has German dates in a workspace in English, its preview too", async () => {
    updateSettings({ locale: "en-GB" });
    expect(due(sent(customer().id, "DIN 5008"))).toBe(LONG.de);
    expect(due(sent(customer().id, "Swiss"))).toBe(LONG.en);
    const app = new Hono<{ Variables: { user: { is_admin: boolean } } }>()
      .use(async (c, next) => {
        c.set("user", { is_admin: true });
        await next();
      })
      .route("/", templates);
    const preview = async (name: string) =>
      (await app.request(`/${templateId(name)}/preview`, { method: "POST" })).text();
    expect(await preview("DIN 5008")).toContain("1. Mai 2026");
    expect(await preview("Swiss")).toContain("1 May 2026");
  });
});

test("a Turkish invoice from Türkiye says that it is no e-Fatura", () => {
  const line = "Bu belge e-Fatura, e-Arşiv Fatura veya e-Serbest Meslek Makbuzu yerine geçmez.";
  const turkish = customer("tr-TR").id;
  updateSettings({ company_country: "TR" });
  for (const { name } of BUILTIN_TEMPLATES) {
    const id = sent(turkish, name);
    expect(texts(renderInvoiceHtml(id))).toContain(line);
    expect(texts(renderInvoiceHtml(creditNote(id)))).toContain(line);
    const without = [
      renderQuoteHtml(quote(turkish, name)),
      renderInvoiceHtml(invoice(customer("en-GB").id, name)),
    ];
    // What went out before the update stays as it was.
    getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [id]);
    without.push(renderInvoiceHtml(id));
    updateSettings({ company_country: "DE" });
    without.push(renderInvoiceHtml(invoice(turkish, name)));
    updateSettings({ company_country: "TR" });
    for (const html of without) expect(html).not.toContain("yerine geçmez");
  }
  updateSettings({ company_country: "FR" });
});

test("a German business without a VAT ID has its tax number on every document, once", () => {
  const german = customer("de-DE").id;
  updateSettings({ company_country: "DE", company_tax_id: "", company_tax_number: "12/345/67890" });
  const numbers = (html: string | null) =>
    texts(html).filter((text) => text.includes("12/345/67890"));
  for (const { name } of BUILTIN_TEMPLATES) {
    const id = sent(german, name);
    const blocks = name === "Editorial" ? 2 : 1; // it prints the sender twice
    const line = Array(blocks).fill("Steuernr.: 12/345/67890");
    expect(numbers(renderInvoiceHtml(id))).toEqual(line);
    expect(numbers(renderInvoiceHtml(creditNote(id)))).toEqual(line);
    expect(numbers(renderQuoteHtml(quote(german, name)))).toEqual(line);

    // DIN 5008 always had it, beside a VAT ID and in other countries too.
    const always = name === "DIN 5008" ? line : [];
    updateSettings({ company_tax_id: "DE123456789" });
    expect(numbers(renderInvoiceHtml(id))).toEqual(always);
    updateSettings({ company_tax_id: "", company_country: "AT" });
    expect(numbers(renderInvoiceHtml(id))).toEqual(always);
    updateSettings({ company_country: "DE" });
    // What went out before the update stays as it was.
    getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [id]);
    expect(numbers(renderInvoiceHtml(id))).toHaveLength(always.length);
  }
  updateSettings({
    company_country: "FR",
    company_tax_id: "FR12345678901",
    company_tax_number: "T-1",
  });
});

describe("the tax's name", () => {
  test("follows the country of the business and the language of the document", () => {
    const names = (country: string | null, more = {}) =>
      LANGUAGES.map((l) => taxName({ country, ...more }, l));
    expect(names("DE")).toEqual(["VAT", "KDV", "USt.", "IVA", "TVA"]);
    expect(names("tr")).toEqual(names("DE"));
    expect(taxName({ country: "CH" }, "de")).toBe("MWST");
    expect(names("AU")).toEqual(Array(5).fill("GST"));
    expect(names("US")[0]).toBe("Sales tax");
    const neutral = ["Tax", "Vergi", "Steuer", "Impuesto", "Taxe"];
    for (const country of ["CA", "XX", "", null]) expect(names(country)).toEqual(neutral);
    // Spain's VAT doesn't reach the Canary Islands, Ceuta and Melilla.
    expect(names("ES", { postal_code: "28013" })).toEqual(names("DE"));
    for (const postal_code of ["35001", "38320", "51001", "52001"]) {
      expect(names("ES", { postal_code })).toEqual(neutral);
    }
  });

  test("is the tax label from Settings once someone has changed it", () => {
    const name = (tax_label: string, language: DocumentLanguage, country = "ES") =>
      taxName({ country, tax_label }, language);
    expect(name("Tax", "es")).toBe("IVA");
    expect(name(" ", "es")).toBe("IVA");
    expect(name("IGIC", "de")).toBe("IGIC");
    expect(name("VAT", "de", "")).toBe("USt.");
    expect(name("VAT", "de", "CH")).toBe("MWST");
    expect(name("MwSt.", "de", "DE")).toBe("MwSt.");
  });

  test("a tax ID is a VAT ID when it starts like one", () => {
    expect(taxIdName("DE123456789", "DE", "de")).toBe("USt-IdNr.");
    expect(taxIdName("12/345/67890", "DE", "de")).toBe("Steuernummer");
    expect(taxIdName("81234567800012", "FR", "fr")).toBe("Identifiant fiscal");
    expect(taxIdName("EL123456789", null, "en")).toBe("VAT ID");
    expect(taxIdName("XI123456789", "GB", "en")).toBe("VAT ID");
    expect(taxIdName("CHE-123.456.789 MWST", "CH", "de")).toBe("MWST-Nr.");
    expect(taxIdName("CHE-123.456.789 MWST", "CH", "de", "customer")).toBe("MWST-Nr. des Kunden");
    expect(taxIdName("CHE-123.456.789 TVA", "CH", "fr")).toBe("Numéro de TVA");
    expect(taxIdName("B12345678", "ES", "es", "customer")).toBe("NIF del cliente");
    expect(taxIdName("ROGM800101AB1", "MX", "es")).toBe("Identificación fiscal");
    expect(taxIdName("12-3456789", "US", "en")).toBe("Tax ID");
  });

  test("a VAT ID for a file has no spaces and signs, and its country in front", () => {
    const ids: [string | null, string, string | null][] = [
      ["de136695976", "DE", "DE136695976"],
      ["DE 136 695 976", "DE", "DE136695976"],
      ["atu 123.456-78", "AT", "ATU12345678"],
      ["fr 40 303 265 045", "FR", "FR40303265045"],
      ["CHE-123.456.789 MWST", "CH", "CHE123456789MWST"],
      ["el 123456789", "GR", "EL123456789"],
      ["XI123456789", "GB", "XI123456789"],
      ["TR 1234567890", "tr", "TR1234567890"],
      ["136695976", "DE", null],
      ["U12345678", "AT", null],
      ["12-3456789", "US", null],
      ["1234567890", "TR", null],
      ["ROGM800101AB1", "MX", null],
      ["12/345/67890", "", null],
      ["FRNMRC80A01H501U", "IT", null],
      ["none", "DE", null],
      ["DE", "DE", null],
      [" ", "", null],
      [null, "DE", null],
    ];
    for (const [typed, country, id] of ids) {
      expect([typed, vatIdOf(typed, country)]).toEqual([typed, id]);
    }
  });

  test("the totals say what they are", () => {
    const labels = (locale: string, taxed: boolean, discounted: boolean, before?: string) => {
      const { subtotal, total_net, total, total_gross } = documentTexts({
        kind: "invoice",
        locale,
        currency: "EUR",
        totals: { taxed, discounted },
        company: { country: "DE", tax_id: null },
        customer: { country: "DE", tax_id: null },
        before,
      }).labels;
      return [subtotal, total_net, total, total_gross];
    };
    expect(labels("de-DE", true, false)).toEqual([
      "Zwischensumme",
      "Gesamt (netto)",
      "Gesamtbetrag",
      "Gesamt (brutto)",
    ]);
    // The net total comes after the discount, so the row before it isn't one.
    expect(labels("de-DE", true, true)[1]).toBe("Zwischensumme");
    expect(labels("en-US", false, false)).toEqual(["Subtotal", "Subtotal", "Total", "Total"]);
    expect(labels("en-US", false, true, "Inkvoice")[1]).toBe("Total (excl. tax)");
  });

  test("a line without a heading for it says it in words", () => {
    const { lineTax, taxTitle } = documentTexts({
      kind: "invoice",
      locale: "en-US",
      currency: "USD",
      totals: { taxed: true, discounted: false },
      company: { country: "GB", tax_id: null },
      customer: { country: "GB", tax_id: null },
    });
    expect(lineTax("20%", false)).toBe("VAT 20%");
    expect(lineTax("GST 5%", true)).toBe("GST 5%");
    expect(lineTax("7%", false, "IGIC")).toBe("IGIC 7%");
    expect(lineTax("20%", false, "VAT 20%")).toBe("VAT 20%");
    expect(taxTitle("", 20)).toBe("VAT");
    expect(taxTitle("Our tax", 20)).toBe("Our tax");
    expect(taxTitle("No Tax", 0)).toBe("No Tax");
    const german = documentTexts({
      kind: "invoice",
      locale: "de-DE",
      currency: "EUR",
      totals: { taxed: true, discounted: false },
      company: { country: "DE", tax_id: null },
      customer: { country: "DE", tax_id: null },
    });
    expect(german.taxTitle("No Tax", 0)).toBe("Ohne Steuer");
  });
});

test("the docs name no template variable that doesn't exist", () => {
  const root = join(import.meta.dir, "../../../../docs");
  updateSettings({ watermark_enabled: "true", watermark_image: "data:image/png;base64,Zz" });
  createCustomField({ place: "document", label: "Link", type: "url" });
  const { id: customerId } = customer();
  const invoiceId = invoice(customerId, "Swiss", {
    custom_fields: { link: "https://example.com" },
    items: [
      { description: "Zz", quantity: 2, unit_price: 500, tax_rate: 20 },
      { description: "Zz", quantity: 0, unit_price: 0, kind: "subtotal" },
    ],
  });
  finaliseForSending(invoiceId);
  recordPayment(invoiceId, { amount: 100, payment_date: "2026-12-05", method: "cash" });
  const proforma = createQuote({ ...document(customerId, "Swiss"), kind: "proforma" });

  // Every name, such as "lines.description". A list has the names of its entries.
  const names = new Set<string>();
  const collect = (value: unknown, path = "") => {
    if (Array.isArray(value)) for (const entry of value) collect(entry, path);
    else if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) {
        names.add(path + key);
        collect(inner, `${path + key}.`);
      }
    }
  };
  collect(buildInvoiceContext(invoiceId));
  collect(buildInvoiceContext(creditNote(invoiceId)));
  collect(buildQuoteContext(quote(customerId, "Swiss")));
  collect(buildQuoteContext(proforma.id));

  const page = (file: string, from: string, to: string) => {
    const text = readFileSync(join(root, file), "utf-8");
    return text.slice(text.indexOf(from), text.indexOf(to));
  };
  const rows = (text: string) =>
    [...text.matchAll(/^\| (`.*?`) +\|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`([^`]+)`/g)]);

  const guide = rows(page("features/templates.md", "### Template Variables", "The full list is in"))
    .map(([, name]) => name.replace("[]", ""))
    .filter((name) => !names.has(name) && !names.has(`lines.${name}`));
  expect(guide).toEqual([]);

  // Below their own headings the page names what is in a list without the list.
  const lists = ["", "lines.", "payments.", "custom_fields."];
  const reference = rows(
    page("TEMPLATE_VARIABLES.md", "## Invoice and quote templates", "## Email templates"),
  )
    .map(([, token]) => token.replace(/[{}#]/g, ""))
    .filter((name) => !name.includes("<") && !lists.some((list) => names.has(list + name)));
  expect(reference).toEqual([]);
});
