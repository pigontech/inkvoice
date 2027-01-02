// The built-in emails speak the language of the document, else of the customer,
// else of the workspace. Emails to the business itself are in its own language.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import Mustache from "mustache";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { listActivity } from "../services/activity.service";
import { attemptAutoBill } from "../services/auto-bill.service";
import { createCustomer } from "../services/customer.service";
import { DOCUMENT_WORDS } from "../services/document-words";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import {
  autoBillFailedEmail,
  builtInEmailTemplates,
  creditNoteDeliveryEmail,
  invoiceDeliveryEmail,
  invoiceViewedEmail,
  mandateRevokedNote,
  passwordResetEmail,
  paymentConfirmationEmail,
  portalWelcomeEmail,
  quoteDeliveryEmail,
  userInviteEmail,
} from "../services/email-templates";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import { sendInvoiceEmail } from "../services/invoice-send.service";
import { notifyInvoiceViewed } from "../services/invoice-view.service";
import { createQuote } from "../services/quote.service";
import { createRecurring, generateInvoice } from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import { setSystemMailSender } from "../services/system-mail";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-email-language.db";
const LANGUAGES = ["en", "tr", "es", "de", "fr"];
const previousSmtpHost = process.env.SMTP_HOST;
const sent: OutgoingEmail[] = [];
let app: Hono;
let token: string;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`http://localhost/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as any).data;
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "maillangtestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "maillangtestpass" }),
  });
  token = ((await res.json()) as any).data.token;
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

beforeEach(() => {
  sent.length = 0;
  updateSettings({
    company_name: "Acme",
    company_email: "owner@acme.test",
    public_url: "https://billing.example.com",
    locale: "tr-TR",
    date_format: "",
    number_format: "",
    email_footer_text: "",
    invoice_email_subject: "",
    invoice_email_body: "",
    quote_email_subject: "",
    quote_email_body: "",
  });
});

afterAll(() => {
  setFallbackMailSender(null);
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

const customer = (language: string | null = null, name = "Ann") =>
  createCustomer({ name, email: "ann@customer.test", language }).id;

const invoice = (customerId: string, locale: string | null = null) =>
  createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-07",
    due_date: "2026-12-21",
    currency: "EUR",
    locale,
    items: [{ description: "Work", quantity: 1, unit_price: 1200 }],
  }).id;

const creditNote = (customerId: string) => {
  const id = invoice(customerId);
  finaliseForSending(id);
  const credit = createCreditNote(id);
  if (!credit.success) throw new Error(credit.error);
  return credit.data.id;
};

const quote = (customerId: string, locale: string | null = null) =>
  createQuote({
    customer_id: customerId,
    issue_date: "2026-12-07",
    valid_until: "2027-01-06",
    currency: "EUR",
    locale,
    items: [{ description: "Work", quantity: 1, unit_price: 1200 }],
  }).id;

const htmlLang = (html: string) => /<html lang="([a-z]+)"/.exec(html)?.[1];

describe("the built-in texts", () => {
  const invoiceEmail = (locale: string, customer_name: string | null = "Ann") =>
    invoiceDeliveryEmail({
      company_name: "Acme",
      customer_name,
      invoice_number: "INV-1",
      total: "€1,200.00",
      currency: "EUR",
      due_date: "DATE",
      public_url: "https://x.test/i",
      locale,
    });
  const quoteEmail = (locale: string) =>
    quoteDeliveryEmail({
      company_name: "Acme",
      customer_name: "Ann",
      quote_number: "QT-1",
      total: "€1,200.00",
      currency: "EUR",
      valid_until: "DATE",
      public_url: "https://x.test/q",
      locale,
    });

  const creditNoteEmail = (locale: string, corrected_invoice: string | null = "INV-1 (DATE)") =>
    creditNoteDeliveryEmail({
      company_name: "Acme",
      customer_name: "Ann",
      credit_note_number: "CN-1",
      total: "-€1,200.00",
      currency: "EUR",
      corrected_invoice,
      public_url: "https://x.test/c",
      locale,
    });

  test("the invoice email", () => {
    const text = (locale: string) => {
      const { subject, text } = invoiceEmail(locale);
      return `${subject}\n\n${text}`;
    };
    expect(text("en")).toBe(`Invoice INV-1 from Acme

Invoice INV-1

Dear Ann,

Please find the details of your invoice:
- Total: €1,200.00 EUR
- Invoice Number: INV-1
- Due Date: DATE

View invoice: https://x.test/i`);
    expect(text("tr")).toBe(`Acme: INV-1 numaralı faturanız

Fatura INV-1

Merhaba Ann,

Faturanızın ayrıntıları aşağıdadır:
- Toplam: €1,200.00
- Fatura numarası: INV-1
- Son ödeme tarihi: DATE

Faturayı görüntüle: https://x.test/i`);
    expect(text("de")).toBe(`Rechnung INV-1 von Acme

Rechnung INV-1

Hallo Ann,

nachfolgend finden Sie die Details zu Ihrer Rechnung:
- Gesamtbetrag: €1,200.00
- Rechnungsnummer: INV-1
- Fällig am: DATE

Rechnung ansehen: https://x.test/i`);
    expect(text("es")).toBe(`Factura INV-1 de Acme

Factura INV-1

Hola, Ann:

Estos son los datos de su factura:
- Total: €1,200.00
- Número de factura: INV-1
- Fecha de vencimiento: DATE

Ver factura: https://x.test/i`);
    expect(text("fr")).toBe(`Acme : votre facture INV-1

Facture INV-1

Bonjour Ann,

Voici le détail de votre facture :
- Total: €1,200.00
- Numéro de facture: INV-1
- Date d'échéance: DATE

Voir la facture: https://x.test/i`);
  });

  test("the quote email", () => {
    const seen = LANGUAGES.map((locale) => {
      const { subject, text } = quoteEmail(locale);
      return [subject, ...text.split("\n").filter((line) => /DATE|x\.test/.test(line))];
    });
    expect(seen).toEqual([
      ["Quote QT-1 from Acme", "- Valid Until: DATE", "View quote: https://x.test/q"],
      [
        "Acme: QT-1 numaralı teklifimiz",
        "- Geçerlilik tarihi: DATE",
        "Teklifi görüntüle: https://x.test/q",
      ],
      ["Presupuesto QT-1 de Acme", "- Válido hasta: DATE", "Ver presupuesto: https://x.test/q"],
      ["Angebot QT-1 von Acme", "- Gültig bis: DATE", "Angebot ansehen: https://x.test/q"],
      ["Acme : notre devis QT-1", "- Valable jusqu'au: DATE", "Voir le devis: https://x.test/q"],
    ]);
  });

  test("the credit note email names the invoice it corrects, and no due date", () => {
    const text = (locale: string) => {
      const { subject, text } = creditNoteEmail(locale);
      return `${subject}\n\n${text}`;
    };
    expect(text("en")).toBe(`Credit note CN-1 from Acme

Credit note CN-1

Dear Ann,

Please find the details of your credit note:
- Total: -€1,200.00 EUR
- Credit Note Number: CN-1
- For Invoice: INV-1 (DATE)

View credit note: https://x.test/c`);
    expect(text("tr")).toBe(`Acme: CN-1 numaralı alacak dekontunuz

Alacak dekontu CN-1

Merhaba Ann,

Alacak dekontunuzun ayrıntıları aşağıdadır:
- Toplam: -€1,200.00
- Alacak dekontu numarası: CN-1
- İlgili fatura: INV-1 (DATE)

Alacak dekontunu görüntüle: https://x.test/c`);
    expect(text("de")).toBe(`Rechnungskorrektur CN-1 von Acme

Rechnungskorrektur CN-1

Hallo Ann,

nachfolgend finden Sie die Details zu unserer Rechnungskorrektur:
- Gesamtbetrag: -€1,200.00
- Belegnummer: CN-1
- Zur Rechnung: INV-1 (DATE)

Rechnungskorrektur ansehen: https://x.test/c`);
    expect(text("es")).toBe(`Nota de crédito CN-1 de Acme

Nota de crédito CN-1

Hola, Ann:

Estos son los datos de su nota de crédito:
- Total: -€1,200.00
- Número de nota de crédito: CN-1
- Factura rectificada: INV-1 (DATE)

Ver nota de crédito: https://x.test/c`);
    expect(text("fr")).toBe(`Acme : votre avoir CN-1

Avoir CN-1

Bonjour Ann,

Voici le détail de votre avoir :
- Total: -€1,200.00
- Numéro d'avoir: CN-1
- Facture concernée: INV-1 (DATE)

Voir l'avoir: https://x.test/c`);
    // A credit note that names no invoice has no such line.
    expect(creditNoteEmail("en", null).text).not.toContain("For Invoice");
  });

  test("the inbox line names the amount, the date and the link", () => {
    const line = (html: string) => /mso-hide:all[^>]*>([^&]*(?:&#39;[^&]*)*)/.exec(html)?.[1];
    expect(LANGUAGES.map((locale) => line(invoiceEmail(locale).html))).toEqual([
      "€1,200.00 EUR, due DATE. View it online.",
      "€1,200.00, son ödeme tarihi DATE. Çevrimiçi görüntüleyin.",
      "€1,200.00, con vencimiento el DATE. Puede verla en línea.",
      "€1,200.00, fällig am DATE. Online ansehen.",
      "€1,200.00, échéance le DATE. À consulter en ligne.",
    ]);
    expect(LANGUAGES.map((locale) => line(creditNoteEmail(locale).html))).toEqual([
      "-€1,200.00 EUR, for invoice INV-1 (DATE). View it online.",
      "-€1,200.00, ilgili fatura INV-1 (DATE). Çevrimiçi görüntüleyin.",
      "-€1,200.00, de la factura INV-1 (DATE). Puede verla en línea.",
      "-€1,200.00, zur Rechnung INV-1 (DATE). Online ansehen.",
      "-€1,200.00, sur la facture INV-1 (DATE). À consulter en ligne.",
    ]);
  });

  test("the HTML says the same as the text, in the same language", () => {
    for (const locale of LANGUAGES) {
      for (const email of [invoiceEmail(locale), creditNoteEmail(locale), quoteEmail(locale)]) {
        expect(htmlLang(email.html)).toBe(locale);
        expect(email.lang).toBe(locale);
        const html = email.html.replaceAll("&#39;", "'");
        for (const line of email.text.split("\n").filter(Boolean)) {
          // English words its first sentence a little differently in the HTML.
          if (line.startsWith("Please find")) continue;
          for (const part of line.replace(/^- /, "").split(/: (?=\S)/)) {
            expect(html, `${locale}: ${part}`).toContain(part.replace(/ EUR$/, ""));
          }
        }
      }
    }
  });

  test("a customer without a name is greeted without one, only English has a stand-in", () => {
    const greeting = (text: string) => text.split("\n\n")[1];
    expect(LANGUAGES.map((locale) => greeting(invoiceEmail(locale, null).text))).toEqual([
      "Dear Customer,",
      "Merhaba,",
      "Hola:",
      "Hallo,",
      "Bonjour,",
    ]);
    const paid = LANGUAGES.map(
      (locale) =>
        paymentConfirmationEmail({
          company_name: "Acme",
          customer_name: null,
          invoice_number: "INV-1",
          amount_paid: "€5.00",
          payment_date: "DATE",
          method: "cash",
          total: "€5.00",
          credited: null,
          discount: null,
          received: null,
          amount_due: "€0.00",
          settled: true,
          attached: false,
          currency: "EUR",
          public_url: null,
          locale,
        }).text.split("\n\n")[0],
    );
    expect(paid).toEqual(["Hi Customer,", "Merhaba,", "Hola:", "Hallo,", "Bonjour,"]);
  });

  test("the portal email", () => {
    const seen = LANGUAGES.map((locale) => {
      const email = portalWelcomeEmail({
        company_name: "Acme",
        customer_name: "Ann",
        portal_url: "https://x.test/portal/1",
        locale,
      });
      expect(htmlLang(email.html)).toBe(locale);
      return [email.subject, email.text.split("\n")[0], email.text.split("\n\n")[1]];
    });
    expect(seen).toEqual([
      ["Your invoice portal at Acme", "Welcome, Ann", "Open your portal: https://x.test/portal/1"],
      ["Acme: fatura portalınız hazır", "Hoş geldiniz, Ann", "Portalı aç: https://x.test/portal/1"],
      [
        "Su portal de facturas en Acme",
        "Le damos la bienvenida, Ann",
        "Abrir mi portal: https://x.test/portal/1",
      ],
      ["Ihr Rechnungsportal bei Acme", "Willkommen, Ann", "Portal öffnen: https://x.test/portal/1"],
      [
        "Votre portail de factures chez Acme",
        "Bienvenue, Ann",
        "Ouvrir mon portail: https://x.test/portal/1",
      ],
    ]);
  });

  test("a language the app does not speak gets English", () => {
    for (const locale of ["it", "xx-YY", "", null, undefined]) {
      expect(invoiceEmail(locale as string).subject).toBe("Invoice INV-1 from Acme");
    }
    expect(invoiceEmail("de-AT").subject).toBe("Rechnung INV-1 von Acme");
  });

  test("no text has a dash, an empty variable or one nobody fills in", () => {
    for (const locale of LANGUAGES) {
      const problems = [
        "no_saved_method",
        "gateway_cannot_auto_bill",
        "gateway_disabled",
        "already_settled",
        "not_recorded",
        "mandate_revoked",
        "debit_failed",
        "debit_not_recorded",
      ].flatMap((reason) =>
        [undefined, { emailed: true }, { emailed: false, error: "no address" }].map((link) =>
          autoBillFailedEmail({
            company_name: "Acme",
            invoice_number: "INV-1",
            problem: { reason, reference: "pi_1", error: "voided" },
            link,
            invoice_url: "https://x.test/i",
            locale,
          }),
        ),
      );
      const viewed = invoiceViewedEmail({
        company_name: "Acme",
        invoice_number: "INV-1",
        customer_name: null,
        locale,
      });
      for (const { subject, text } of [
        invoiceEmail(locale),
        creditNoteEmail(locale),
        quoteEmail(locale),
        viewed,
        ...problems,
      ]) {
        expect(`${subject}\n${text}`).not.toMatch(/[–—{}]|undefined|null/);
      }
      expect(mandateRevokedNote(locale)).toContain("SEPA");
    }
  });
});

describe("whose language it is", () => {
  const subjectOf = async (id: string) =>
    (await call("POST", `/invoices/${id}/email-draft`)).subject;

  test("the invoice's, else the customer's, else the workspace's, else English", async () => {
    const german = customer("de");
    expect(await subjectOf(invoice(german, "fr-FR"))).toStartWith("Acme : votre facture");
    expect(await subjectOf(invoice(german))).toStartWith("Rechnung ");
    expect(await subjectOf(invoice(customer()))).toEndWith("numaralı faturanız");
    updateSettings({ locale: "" });
    expect(await subjectOf(invoice(customer()))).toStartWith("Invoice ");
    // A language the app does not speak is not the workspace's either.
    updateSettings({ locale: "tr-TR" });
    expect(await subjectOf(invoice(customer("it")))).toStartWith("Invoice ");
  });

  test("a quote goes by the same order", async () => {
    const draft = async (id: string) => (await call("POST", `/quotes/${id}/email-draft`)).subject;
    const german = customer("de");
    expect(await draft(quote(german, "es"))).toStartWith("Presupuesto ");
    expect(await draft(quote(german))).toStartWith("Angebot ");
    expect(await draft(quote(customer()))).toEndWith("numaralı teklifimiz");
  });

  test("amounts and dates follow the text, and the workspace's formats come first", async () => {
    const lines = async (id: string) =>
      (await call("POST", `/invoices/${id}/email-draft`)).body
        .replaceAll("\u00a0", " ")
        .split("\n")
        .filter((line: string) => /1.200|2026$/.test(line) && !/INV/.test(line));
    expect(await lines(invoice(customer("de")))).toEqual([
      "- Gesamtbetrag: 1.200,00 €",
      "- Fällig am: 21. Dez. 2026",
    ]);
    // The workspace's own language, though nobody set one for the customer.
    expect(await lines(invoice(customer()))).toEqual([
      "- Toplam: €1.200,00",
      "- Son ödeme tarihi: 21 Ara 2026",
    ]);
    updateSettings({ number_format: "1,000.00", date_format: "DD.MM.YYYY" });
    expect(await lines(invoice(customer()))).toEqual([
      "- Toplam: €1,200.00",
      "- Son ödeme tarihi: 21.12.2026",
    ]);
  });

  test("the name of the month is in the language of the text", async () => {
    updateSettings({ date_format: "D MMMM YYYY" });
    const body = async (language: string | null) =>
      (await call("POST", `/invoices/${invoice(customer(language))}/email-draft`)).body;
    expect(await body(null)).toContain("Son ödeme tarihi: 21 Aralık 2026\n");
    expect(await body("de")).toContain("Fällig am: 21. Dezember 2026\n");
    expect(await body("en-US")).toContain("21 December 2026\n");
    // The text is in English, so the month is too.
    expect(await body("nl-NL")).toContain("21 December 2026\n");
  });

  test("the portal email follows the customer, else the workspace", async () => {
    await call("POST", `/customers/${customer("de")}/portal`);
    await call("POST", `/customers/${customer()}/portal`);
    expect(sent.map((m) => m.subject)).toEqual([
      "Ihr Rechnungsportal bei Acme",
      "Acme: fatura portalınız hazır",
    ]);
  });
});

describe("what goes out", () => {
  test("is what the send dialog shows, for every document in every language", async () => {
    for (const language of LANGUAGES) {
      const to = customer(language);
      for (const [kind, id] of [
        ["invoices", invoice(to)],
        ["invoices", creditNote(to)],
        ["quotes", quote(to)],
      ]) {
        const draft = await call("POST", `/${kind}/${id}/email-draft`);
        sent.length = 0;
        await call("POST", `/${kind}/${id}/send`, {});
        expect(sent[0].subject).toBe(draft.subject);
        expect(sent[0].text).toBe(draft.body);
        expect(htmlLang(sent[0].html)).toBe(language);
      }
    }
  });

  test("text changed in the dialog goes out as typed, marked with the email's language", async () => {
    const to = customer("de");
    for (const [kind, id] of [
      ["invoices", invoice(to)],
      ["quotes", quote(to)],
    ]) {
      const draft = await call("POST", `/${kind}/${id}/email-draft`);
      sent.length = 0;
      await call("POST", `/${kind}/${id}/send`, {
        subject: "Moin",
        body: `${draft.body}\n\nBis bald`,
      });
      expect(sent[0].subject).toBe("Moin");
      expect(sent[0].text).toBe(`${draft.body}\n\nBis bald`);
      expect(htmlLang(sent[0].html)).toBe("de");
    }
  });

  test("a saved template stays as it is, in the workspace's language", async () => {
    updateSettings({
      invoice_email_subject: "Fatura {{invoice_number}}",
      invoice_email_body: "Sayın {{customer_name}}, tutar {{total}}.",
    });
    const id = invoice(customer("de"));
    const number = (await call("POST", `/invoices/${id}/email-draft`)).number;
    await call("POST", `/invoices/${id}/send`, {});
    expect(sent[0].subject).toBe(`Fatura ${number}`);
    expect(sent[0].text?.replaceAll("\u00a0", " ")).toBe("Sayın Ann, tutar 1.200,00 €.");
    expect(htmlLang(sent[0].html)).toBe("tr");

    // Changed in the dialog it is still that text, not German.
    const other = invoice(customer("de"));
    await call("POST", `/invoices/${other}/send`, { body: "Sayın Ann, teşekkürler." });
    expect(htmlLang(sent[1].html)).toBe("tr");
  });

  test("a credit note never takes the text saved for invoices", async () => {
    updateSettings({
      invoice_email_subject: "Please pay {{invoice_number}}",
      invoice_email_body: "Pay {{total}} by {{due_date}}.",
    });
    const id = creditNote(customer("de"));
    const corrected = getInvoice(id)!.reference_invoice_number;
    const draft = await call("POST", `/invoices/${id}/email-draft`);
    expect(draft.subject).toBe(`Rechnungskorrektur ${draft.number} von Acme`);
    expect(draft.body).toContain(`- Zur Rechnung: ${corrected} (7. Dez. 2026)`);
    expect(draft.body).not.toMatch(/Fällig|Pay/);
    // Typed in the dialog, it goes out as typed.
    sent.length = 0;
    await call("POST", `/invoices/${id}/send`, { subject: "Moin", body: "Hier die Gutschrift." });
    expect(sent[0].subject).toBe("Moin");
    expect(sent[0].text).toBe("Hier die Gutschrift.");
    // The invoice still goes out with the saved text.
    expect((await call("POST", `/invoices/${invoice(customer("de"))}/email-draft`)).body).toBe(
      "Pay 1.200,00\u00a0€ by 21. Dez. 2026.",
    );
  });

  test("a recurring invoice and an automatic charge send the same text", async () => {
    updateSettings({ notify_on_auto_bill_failure: "true" });
    const to = customer("de");
    const bodyOf = (number: string, message = sent[0]) =>
      message.text?.replaceAll(number, "NUMBER").replace(/invoice\/\w+/, "invoice/TOKEN");

    const byHand = invoice(to);
    expect((await sendInvoiceEmail(byHand)).success).toBe(true);
    const expected = bodyOf(getInvoice(byHand)!.invoice_number);
    expect(expected).toContain("Hallo Ann,");

    sent.length = 0;
    const source = invoice(to);
    const profile = createRecurring({
      customer_id: to,
      template_invoice_id: source,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: "2026-12-07",
      auto_send: true,
    });
    const made = getInvoice((await generateInvoice(profile.id))!)!;
    expect(sent).toHaveLength(1);
    expect(bodyOf(made.invoice_number)?.replace(/am: .*/, "")).toBe(
      expected?.replace(/am: .*/, ""),
    );

    // No saved card: the customer gets the invoice, the business the reason.
    sent.length = 0;
    const charged = invoice(to);
    finaliseForSending(charged);
    expect((await attemptAutoBill(charged)).emailedPaymentLink).toBe(true);
    const number = getInvoice(charged)!.invoice_number;
    expect(sent.map((m) => m.to)).toEqual(["ann@customer.test", "owner@acme.test"]);
    expect(bodyOf(number)).toBe(expected);
    expect(sent[1].subject).toBe(`${number} numaralı faturanın otomatik ödemesi başarısız oldu`);
    expect(sent[1].text).toContain(
      `${number} numaralı fatura için kayıtlı ödeme yönteminden tahsilat yapılamadı (kayıtlı ödeme yöntemi yok). Müşteriye e-posta ile ödeme bağlantısı gönderildi.`,
    );
    expect(sent[1].text).toContain(`Faturayı aç: https://billing.example.com/invoices/${charged}`);
    expect(htmlLang(sent[1].html)).toBe("tr");
    // The log keeps the reason in one language, whatever the workspace's is.
    const log = listActivity({
      resource_type: "invoice",
      action: "auto_bill_failed",
      page: 1,
      limit: 50,
    }).items.find((entry) => entry.resource_id === charged);
    expect(JSON.parse(log!.metadata!).reason).toBe("no saved payment method on file");
  });
});

describe("emails to the business", () => {
  test("an opened invoice is told in the workspace's language", async () => {
    updateSettings({ notify_on_invoice_view: "true", locale: "de-DE" });
    const id = invoice(customer("fr", "Ann & <Söhne>"));
    await notifyInvoiceViewed(getInvoice(id)!);
    const number = getInvoice(id)!.invoice_number;
    expect(sent[0].subject).toBe(`Ann & <Söhne> hat die Rechnung ${number} angesehen`);
    expect(sent[0].text).toContain(`Ann & <Söhne> hat gerade die Rechnung ${number} geöffnet.`);
    expect(sent[0].html).toContain("Ann &amp; &lt;Söhne&gt;</strong> hat gerade die Rechnung");
    expect(htmlLang(sent[0].html)).toBe("de");
  });

  test("a customer without a name has a stand-in in every language", () => {
    const subjects = LANGUAGES.map(
      (locale) =>
        invoiceViewedEmail({
          company_name: "Acme",
          invoice_number: "INV-1",
          customer_name: null,
          locale,
        }).subject,
    );
    expect(subjects).toEqual([
      "Invoice INV-1 was viewed by your customer",
      "Müşteriniz, INV-1 numaralı faturayı görüntüledi",
      "Su cliente ha visto la factura INV-1",
      "Ihr Kunde hat die Rechnung INV-1 angesehen",
      "Votre client a consulté la facture INV-1",
    ]);
  });

  test("a failed charge keeps the provider's words as text", () => {
    const failed = (link?: { emailed: boolean; error?: string }) =>
      autoBillFailedEmail({
        company_name: "Acme",
        invoice_number: "INV-1",
        problem: { reason: `card_declined <a href="https://bad.test">pay here</a>` },
        link,
        invoice_url: null,
        locale: "en",
      });
    const email = failed({ emailed: false, error: "<b>550</b>" });
    expect(email.subject).toBe("Auto-billing failed for invoice INV-1");
    expect(email.text).toContain(
      "The customer could NOT be emailed a payment link (<b>550</b>), reach out to them directly.",
    );
    for (const html of [email.html, failed().html]) {
      expect(html).toStartWith("<!DOCTYPE html>");
      expect(html).not.toContain("<b>550");
      expect(html).not.toContain('href="https://bad.test"');
      expect(html).toContain("card_declined &lt;a href=");
    }
    expect(failed().text).toContain("was charged (card_declined");
    expect(failed().text).toContain("a refund may be required.");
  });
});

describe("the emails about signing in", () => {
  const post = (path: string, body: unknown) =>
    app.request(`http://localhost/api/v1${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeAll(() => {
    process.env.PUBLIC_BASE_URL = "https://billing.example.com";
    resetEnvCache();
  });

  afterAll(() => {
    delete process.env.PUBLIC_BASE_URL;
    resetEnvCache();
  });

  test("an invitation and a password reset are in the workspace's language", async () => {
    const res = await post("/users", { username: "ines", email: "ines@acme.test", invite: true });
    expect(res.status).toBe(201);
    expect(sent[0].subject).toBe("admin sizi Inkvoice'ta Acme ekibine davet etti");
    expect(sent[0].html).toContain('<html lang="tr"');
    expect(sent[0].text).toContain("Kullanıcı adı: ines");

    updateSettings({ locale: "de-DE" });
    expect((await post("/auth/forgot-password", { email: "ines@acme.test" })).status).toBe(202);
    expect(sent[1].subject).toBe("Setzen Sie Ihr Passwort für Inkvoice zurück");
    expect(sent[1].text).toMatch(
      /Passwort zurücksetzen: https:\/\/billing\.example\.com\/reset-password\?token=\w+/,
    );
  });

  test("a hosting deployment's sender gets that language too, or English for another one", async () => {
    const locales: (string | undefined)[] = [];
    setSystemMailSender(async ({ locale }) => {
      locales.push(locale);
      return { success: true };
    });
    try {
      for (const locale of ["fr-FR", "pt-BR"]) {
        updateSettings({ locale });
        await post("/auth/forgot-password", { email: "ines@acme.test" });
      }
    } finally {
      setSystemMailSender(null);
    }
    expect(locales).toEqual(["fr", "en"]);
  });

  test("say everything in every language", () => {
    const link = "https://billing.example.com/reset-password?token=1";
    const texts = LANGUAGES.flatMap((locale) => {
      const invite = userInviteEmail({
        inviter: "Maya",
        company: "Acme & Co",
        username: "sam",
        url: link,
        locale,
      });
      expect(invite.html).toContain("Acme &amp; Co");
      expect(invite.text).toContain("sam");
      const reset = passwordResetEmail({ email: "sam@acme.test", reset_url: link, locale });
      expect(reset.text).toContain("sam@acme.test");
      for (const mail of [invite, reset]) {
        expect(mail.html).toContain(`<html lang="${locale}"`);
        expect(mail.text).toContain(link);
        // Every name is filled in.
        expect(`${mail.subject} ${mail.text}`).not.toMatch(/[{}–—]/);
      }
      return [invite.text, reset.text];
    });
    expect(new Set(texts).size).toBe(texts.length);
  });
});

describe("the examples in Settings", () => {
  const values = {
    company_name: "Acme",
    from_name: "Acme",
    customer_name: "Ann",
    invoice_number: "INV-1",
    quote_number: "QT-1",
    total: "€1,200.00",
    currency: "EUR",
    due_date: "DATE",
    valid_until: "DATE",
    public_url: "https://x.test/1",
    amount_paid: "€500.00",
    amount_due: "€700.00",
    payment_date: "DAY",
    footer: "Acme Ltd",
    early_payment_offer: "OFFER",
  };

  test("saved as templates, they give exactly the email that goes out without one", async () => {
    updateSettings({ email_footer_text: "Acme Ltd" });
    for (const locale of LANGUAGES) {
      const examples = await call("GET", `/settings/email-templates?language=${locale}`);
      const filled = (kind: "invoice" | "quote" | "payment", more = {}) => ({
        subject: Mustache.render(examples[kind].subject, { ...values, ...more }, undefined, {
          escape: String,
        }),
        text: Mustache.render(examples[kind].body, { ...values, ...more }, undefined, {
          escape: String,
        }),
      });
      expect(invoiceDeliveryEmail({ ...values, locale })).toMatchObject(filled("invoice"));
      expect(quoteDeliveryEmail({ ...values, locale })).toMatchObject(filled("quote"));
      expect(
        paymentConfirmationEmail({
          ...values,
          method: "cash",
          credited: null,
          discount: null,
          received: null,
          settled: false,
          attached: false,
          locale,
        }),
      ).toMatchObject(
        filled("payment", {
          payment_method: DOCUMENT_WORDS[locale as keyof typeof DOCUMENT_WORDS].methods.cash,
        }),
      );
    }
  });

  test("name a footer only when there is one, and ignore a saved template", () => {
    updateSettings({ invoice_email_subject: "Mine", invoice_email_body: "Mine" });
    expect(builtInEmailTemplates("de").invoice).toEqual({
      subject: "Rechnung {{invoice_number}} von {{from_name}}",
      body: `Rechnung {{invoice_number}}

Hallo {{customer_name}},

nachfolgend finden Sie die Details zu Ihrer Rechnung:
- Gesamtbetrag: {{total}}
- Rechnungsnummer: {{invoice_number}}
- Fällig am: {{due_date}}

{{early_payment_offer}}

Rechnung ansehen: {{public_url}}`,
    });
    updateSettings({ email_footer_text: "Acme Ltd" });
    expect(builtInEmailTemplates("de").invoice.body).toEndWith("\n\n---\n{{footer}}");
    expect(builtInEmailTemplates("xx").invoice.subject).toStartWith("Invoice ");
  });

  test("are for people who may open Settings", async () => {
    const res = await app.request("http://localhost/api/v1/settings/email-templates");
    expect(res.status).toBe(401);
  });
});
