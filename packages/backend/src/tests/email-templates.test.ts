import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { invoiceDeliveryEmail, quoteDeliveryEmail } from "../services/email-templates";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-email-templates.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
});

afterAll(() => {
  closeDatabase();
  try {
    unlinkSync(TEST_DB);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-wal`);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-shm`);
  } catch {}
});

describe("invoiceDeliveryEmail", () => {
  test("generates subject, html, and text", () => {
    const result = invoiceDeliveryEmail({
      company_name: "Acme Inc",
      customer_name: "John Doe",
      invoice_number: "INV-2026-001",
      total: "$1,500.00",
      currency: "USD",
      due_date: "2026-05-01",
      public_url: "https://example.com/public/invoice/abc123",
    });

    expect(result.subject).toContain("INV-2026-001");
    expect(result.html).toContain("INV-2026-001");
    expect(result.html).toContain("John Doe");
    expect(result.html).toContain("$1,500.00");
    expect(result.html).toContain("https://example.com/public/invoice/abc123");
    expect(result.text).toContain("INV-2026-001");
    expect(result.text).toContain("John Doe");
  });

  test("a paid one says so, and names no date to pay by", () => {
    const email = (paid: boolean, locale: string) =>
      invoiceDeliveryEmail({
        company_name: "Acme Inc",
        customer_name: "Jane",
        invoice_number: "INV-001",
        total: "100,00 €",
        currency: "EUR",
        due_date: "23.01.2027",
        public_url: null,
        locale,
        paid,
      });
    for (const [locale, says] of [
      ["en", "The invoice is paid in full."],
      ["tr", "Faturanın tamamı ödendi."],
      ["de", "Die Rechnung ist vollständig bezahlt."],
      ["es", "La factura está pagada por completo."],
      ["fr", "La facture est entièrement réglée."],
    ]) {
      for (const part of ["html", "text"] as const) {
        expect(email(true, locale)[part]).toContain(says);
        expect(email(true, locale)[part]).not.toContain("23.01.2027");
        expect(email(false, locale)[part]).not.toContain(says);
        expect(email(false, locale)[part]).toContain("23.01.2027");
      }
    }
  });

  test("handles missing public_url", () => {
    const result = invoiceDeliveryEmail({
      company_name: "Acme Inc",
      customer_name: "Jane",
      invoice_number: "INV-001",
      total: "$100",
      currency: "USD",
      due_date: null,
      public_url: null,
    });

    expect(result.html).not.toContain("View invoice");
    expect(result.text).not.toContain("View invoice:");
  });

  test("includes custom message", () => {
    const result = invoiceDeliveryEmail({
      company_name: "Acme Inc",
      customer_name: "Jane",
      invoice_number: "INV-001",
      total: "$100",
      currency: "USD",
      due_date: null,
      public_url: null,
      custom_message: "Please pay within 7 days",
    });

    expect(result.html).toContain("Please pay within 7 days");
    expect(result.text).toContain("Please pay within 7 days");
  });

  test("does not HTML-escape {{public_url}} or special characters in custom subject/body", () => {
    updateSettings({
      invoice_email_subject: "Invoice {{invoice_number}} from {{company_name}}",
      invoice_email_body:
        "Hi {{customer_name}},\n\nView it online at {{public_url}}.\n{{{public_url}}}",
    });

    try {
      const result = invoiceDeliveryEmail({
        company_name: "Smith & Sons",
        customer_name: "Jane <Accounting>",
        invoice_number: "INV-2026-042",
        total: "1.234,56 €",
        currency: "EUR",
        due_date: "26.11.2026",
        public_url: "https://example.com/public/invoice/abc123",
      });

      // Subject and plain-text body are plain text — never HTML-encoded.
      expect(result.subject).toBe("Invoice INV-2026-042 from Smith & Sons");
      expect(result.text).toContain("View it online at https://example.com/public/invoice/abc123.");
      expect(result.text).not.toContain("&#x2F;");
      expect(result.text).toContain("Hi Jane <Accounting>,");

      // HTML body preserves slashes in URLs while still escaping <, >, & once,
      // and links the address without the full stop after it.
      expect(result.html).toContain(
        'View it online at <a href="https://example.com/public/invoice/abc123">https://example.com/public/invoice/abc123</a>.',
      );
      expect(result.html).not.toContain("&#x2F;");
      expect(result.html).not.toContain("&amp;#x2F;");
      expect(result.html).toContain("Hi Jane &lt;Accounting&gt;,");
    } finally {
      updateSettings({ invoice_email_subject: "", invoice_email_body: "" });
    }
  });
});

describe("saved templates", () => {
  const quote = {
    company_name: "Acme",
    customer_name: "Ann",
    quote_number: "QT-7",
    total: "$100.00",
    currency: "USD",
    valid_until: "2026-12-31",
    public_url: "https://x.test/public/quote/t",
  };

  test("a quote uses its saved subject and body", () => {
    updateSettings({
      quote_email_subject: "Your quote {{quote_number}} from {{from_name}}",
      quote_email_body: "Hi {{customer_name}},\n\nValid until {{valid_until}}: {{public_url}}",
    });
    try {
      const email = quoteDeliveryEmail(quote);
      expect(email.subject).toBe("Your quote QT-7 from Acme");
      expect(email.text).toBe("Hi Ann,\n\nValid until 2026-12-31: https://x.test/public/quote/t");
      expect(email.html).toContain('<a href="https://x.test/public/quote/t">');
    } finally {
      updateSettings({ quote_email_subject: "", quote_email_body: "" });
    }
  });

  test("a total that names its currency by code says it once, saved or not", () => {
    const body = "Total: {{total}} {{currency}}, {{ total }} {{ currency }} in {{currency}}";
    const written = (total: string, currency: string) => {
      const email = quoteDeliveryEmail({ ...quote, total, currency });
      updateSettings({ quote_email_body: body });
      try {
        return [email.text, email.html, quoteDeliveryEmail({ ...quote, total, currency }).text];
      } finally {
        updateSettings({ quote_email_body: "" });
      }
    };
    const [text, html, saved] = written("TRY 1,250.00", "TRY");
    expect(text).toContain("- Total: TRY 1,250.00\n");
    expect(html).not.toContain("> TRY</span>");
    expect(saved).toBe("Total: TRY 1,250.00, TRY 1,250.00 in TRY");
    // A dollar sign stands for several currencies, so the code stays.
    const [dollars, dollarsHtml, dollarsSaved] = written("$100.00", "USD");
    expect(dollars).toContain("- Total: $100.00 USD\n");
    expect(dollarsHtml).toContain("> USD</span>");
    expect(dollarsSaved).toBe("Total: $100.00 USD, $100.00 USD in USD");
  });

  test("a blank body keeps the bundled one, a blank subject the bundled subject", () => {
    updateSettings({ quote_email_subject: "Angebot {{quote_number}}", quote_email_body: "" });
    try {
      const email = quoteDeliveryEmail(quote);
      expect(email.subject).toBe("Angebot QT-7");
      expect(email.text).toContain("Dear Ann,");
      expect(email.html).toContain("View quote");
    } finally {
      updateSettings({ quote_email_subject: "" });
    }

    updateSettings({ invoice_email_body: "Pay {{invoice_number}} by {{due_date}}." });
    try {
      const email = invoiceDeliveryEmail({
        company_name: "Acme",
        customer_name: "Ann",
        invoice_number: "INV-9",
        total: "$5.00",
        currency: "USD",
        due_date: "2026-12-01",
        public_url: null,
      });
      expect(email.subject).toBe("Invoice INV-9 from Acme");
      expect(email.text).toBe("Pay INV-9 by 2026-12-01.");
    } finally {
      updateSettings({ invoice_email_body: "" });
    }
  });

  test("an invoice template does not touch quote emails", () => {
    updateSettings({ invoice_email_subject: "Invoice {{invoice_number}}" });
    try {
      expect(quoteDeliveryEmail(quote).subject).toBe("Quote QT-7 from Acme");
    } finally {
      updateSettings({ invoice_email_subject: "" });
    }
  });
});
