import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import {
  amountPanel,
  businessHeader,
  button,
  EMAIL_FOOTER_SLOT,
  emailDocument,
  emailMarkUrls,
  inkvoiceHeader,
  link,
} from "../services/email-layout";
import {
  invoiceDeliveryEmail,
  invoiceViewedEmail,
  passwordResetEmail,
  portalWelcomeEmail,
  quoteDeliveryEmail,
  reminderEmail,
  statementDeliveryEmail,
  userInviteEmail,
} from "../services/email-templates";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-email-layout.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({
    company_name: "Northwind Studio",
    email_footer_text: "12 Harbour Street, Bristol",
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

const STATEMENT_LABELS = {
  statement: "Statement",
  period: "Period",
  bill_to: "Bill to",
  balance_due: "Balance due",
  date: "Date",
  reference: "Reference",
  description: "Description",
  charges: "Charges",
  payments_credits: "Payments / Credits",
  balance: "Balance",
  opening_balance: "Opening balance",
  closing_balance: "Closing balance",
  email_subject: "{statement} from {company}, {from} to {to}",
  period_range: "{from} to {to}",
};

function everyEmail() {
  return {
    invoice: invoiceDeliveryEmail({
      company_name: "Northwind Studio",
      customer_name: "Bluebird Cafe",
      invoice_number: "INV-2026-0042",
      total: "1,200.00",
      currency: "EUR",
      due_date: "2026-12-21",
      public_url: "https://billing.example.com/public/invoice/abc",
    }),
    quote: quoteDeliveryEmail({
      company_name: "Northwind Studio",
      customer_name: "Bluebird Cafe",
      quote_number: "QT-2026-0007",
      total: "2,400.00",
      currency: "EUR",
      valid_until: "2027-01-06",
      public_url: "https://billing.example.com/public/quote/def",
    }),
    reminder: reminderEmail({
      company_name: "Northwind Studio",
      invoice_number: "INV-2026-0042",
      subject: "Invoice INV-2026-0042 is due on 2026-12-21",
      body: "Hi Bluebird Cafe,\n\nA quick heads-up that invoice INV-2026-0042 is due on 2026-12-21.\n\nThank you!",
      amount_due: "€1,200.00",
      due_date: "2026-12-21",
      public_url: "https://billing.example.com/public/invoice/abc",
      locale: "en-GB",
    }),
    statement: statementDeliveryEmail({
      company_name: "Northwind Studio",
      customer_name: "Bluebird Cafe",
      period_from: "2026-11-01",
      period_to: "2026-12-06",
      opening_balance: "0.00",
      closing_balance: "1,200.00",
      currency: "EUR",
      lines: [
        {
          date: "2026-12-01",
          reference: "INV-2026-0042",
          description: "Menu redesign",
          charge: "1,200.00",
          credit: "",
          balance: "1,200.00",
        },
      ],
      labels: STATEMENT_LABELS,
      lang: "en",
    }),
    viewed: invoiceViewedEmail({
      company_name: "Northwind Studio",
      invoice_number: "INV-2026-0042",
      customer_name: "Bluebird Cafe",
      invoice_url: "https://billing.example.com/invoices/1",
    }),
    portal: portalWelcomeEmail({
      company_name: "Northwind Studio",
      customer_name: "Bluebird Cafe",
      portal_url: "https://billing.example.com/portal/xyz",
    }),
    reset: passwordResetEmail({
      email: "maya@example.com",
      reset_url: "https://billing.example.com/reset?t=1",
    }),
    invite: userInviteEmail({
      inviter: "Maya",
      company: "Northwind Studio",
      username: "sam",
      url: "https://billing.example.com/reset-password?token=2",
    }),
  };
}

describe("the email layout", () => {
  test("every email is one document with a preview line, a plain-text part and the footer slot", () => {
    for (const [name, mail] of Object.entries(everyEmail())) {
      expect(mail.html, name).toStartWith("<!DOCTYPE html>");
      expect(mail.html, name).toContain('<html lang="en"');
      expect(mail.html, name).toContain(EMAIL_FOOTER_SLOT);
      expect(mail.html, name).toContain("mso-hide:all");
      expect(mail.text.length, name).toBeGreaterThan(20);
      // Far below the 102 KB where Gmail clips a message.
      expect(Buffer.byteLength(mail.html), name).toBeLessThan(30_000);
    }
  });

  test("the style block stays inside Gmail's 8 KB limit", () => {
    const html = emailDocument({ title: "T", header: "", body: "" });
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    expect(css.length).toBeGreaterThan(100);
    expect(Buffer.byteLength(css)).toBeLessThan(8 * 1024);
  });

  test("no subject, body or text uses an em or en dash", () => {
    for (const [name, mail] of Object.entries(everyEmail())) {
      for (const part of [mail.subject, mail.html, mail.text]) {
        expect(/[–—]/.test(part), name).toBe(false);
      }
    }
  });

  test("the statement subject names the business and the period in words", () => {
    expect(everyEmail().statement.subject).toBe(
      "Statement from Northwind Studio, 2026-11-01 to 2026-12-06",
    );
  });

  test("a statement line hides its empty amount on phones and names the balance there", () => {
    const { html } = everyEmail().statement;
    expect(html.match(/<td class="[^"]*ik-st0"[^>]*><\/td>/g)).toHaveLength(1);
    expect(html).toMatch(/display:none;mso-hide:all;">Balance<\/span>1,200\.00<\/td>/);
  });

  test("mail for a customer carries the business's name and footer, account mail the Inkvoice header", () => {
    const mail = everyEmail();
    expect(mail.invoice.html).toContain(">Northwind Studio</p>");
    expect(mail.invoice.html).toContain("12 Harbour Street, Bristol");
    expect(mail.invoice.html).toContain("View invoice");
    expect(mail.reset.html).toContain(">ink<span");
    // The read receipt goes to the business itself: no business footer.
    expect(mail.viewed.html).not.toContain("12 Harbour Street");
    expect(mail.viewed.html).toContain('href="https://billing.example.com/invoices/1"');
  });

  test("account emails repeat the button's address as text", () => {
    const mail = everyEmail();
    expect(mail.reset.html).toContain("copy this link into your browser:");
    expect(mail.reset.html).toContain(
      'word-break:break-all;">https://billing.example.com/reset?t=1</span>',
    );
    expect(mail.invite.html).toContain("copy this link into your browser:");
    expect(mail.invite.html).toContain(">sam</span>");
  });

  test("a reminder shows the open amount, the due date and a link under the rule's text", () => {
    const { reminder } = everyEmail();
    expect(reminder.html).toContain(
      "A quick heads-up that invoice INV-2026-0042 is due on 2026-12-21.",
    );
    expect(reminder.html).toContain("Amount due");
    expect(reminder.html).toContain("€1,200.00");
    expect(reminder.html).toContain('href="https://billing.example.com/public/invoice/abc"');
    expect(reminder.text).toContain("Amount due: €1,200.00\nDue date: 2026-12-21");
    expect(reminder.text).toContain("View invoice: https://billing.example.com/public/invoice/abc");
  });

  test("a reminder in another language labels its card in that language", () => {
    const mail = reminderEmail({
      company_name: "Northwind Studio",
      invoice_number: "INV-1",
      subject: "Rechnung INV-1",
      body: "Hallo,\n\nbitte zahlen Sie.",
      amount_due: "1.200,00 €",
      due_date: "21.12.2026",
      public_url: null,
      locale: "de-DE",
    });
    // Webmail keeps only what is inside of <body>.
    for (const tag of ["html", "table"]) {
      expect(mail.html).toContain(`<${tag} lang="de" dir="ltr"`);
    }
    expect(mail.html).toContain("Offener Betrag");
    expect(mail.html).toContain("Fällig am");
    expect(mail.html).not.toContain("Rechnung ansehen");
    expect(mail.text).toContain("Offener Betrag: 1.200,00 €");
  });
});

describe("the layout's pieces", () => {
  test("a button or link only points at http(s) addresses", () => {
    expect(button("Pay", "javascript:alert(1)")).toBe("");
    expect(link("Pay", "javascript:alert(1)")).toBe("Pay");
    expect(button("Pay", "https://x.test/?a=1&b=2")).toContain(
      'href="https://x.test/?a=1&amp;b=2"',
    );
  });

  test("only an amount too wide for a phone gets smaller there", () => {
    expect(amountPanel("Balance", "₺1.234.567,89", "")).not.toContain("ik-h1");
    expect(amountPanel("Balance", "₺99.999.999,99", "")).toContain("ik-h1");
  });

  test("the mark comes from the server's public address, and is left out without one", () => {
    expect(inkvoiceHeader({ mark: emailMarkUrls(null) })).not.toContain("<img");
    const header = inkvoiceHeader({
      mark: emailMarkUrls("https://billing.example.com/"),
      context: "Acme",
    });
    expect(header).toContain('src="https://billing.example.com/email-mark.png"');
    expect(header).toContain('src="https://billing.example.com/email-mark-dark.png"');
    expect(header).toContain(">Acme</td>");
  });

  test("the preview line and title are escaped", () => {
    const html = emailDocument({
      title: "<b>Hi</b>",
      preheader: "<script>x</script>",
      header: businessHeader("Acme"),
      body: "",
    });
    expect(html).toContain("<title>&lt;b&gt;Hi&lt;/b&gt;</title>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });

  test("an unknown language falls back to English", () => {
    expect(emailDocument({ lang: 'x" onload="1', title: "T", header: "", body: "" })).toContain(
      '<html lang="en"',
    );
  });
});
