import { Hono } from "hono";
import { z } from "zod";
import { requirePermission } from "../middleware/auth";
import { listCustomFields } from "../services/custom-fields.service";
import { documentFormats, documentTexts, templateLanguage } from "../services/document-words";
import { fieldPrinter } from "../services/pdf.service";
import { getAllSettings } from "../services/settings.service";
import * as templateService from "../services/template.service";
import type { FieldPlace } from "../types/custom-field";
import { countryName } from "../utils/company-details";
import { formatCurrency } from "../utils/currency";
import { hasMonthName } from "../utils/date";
import { buildEpcPayload } from "../utils/epc-qr";
import { RENDERED_DOCUMENT_CSP, styleText, withDocumentCsp } from "../utils/html";
import { localizePaymentTerms } from "../utils/payment-terms";
import { qrToDataUri } from "../utils/qr-code";
import { localizeUnit } from "../utils/units";

const templates = new Hono();

templates.get("/", requirePermission("templates", "read"), (c) => {
  const data = templateService.listTemplates();
  return c.json({ success: true, data });
});

templates.get("/:id", requirePermission("templates", "read"), (c) => {
  const template = templateService.getTemplate(c.req.param("id"));
  if (!template) {
    return c.json({ success: false, error: "Template not found" }, 404);
  }
  return c.json({ success: true, data: template });
});

const templateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional().or(z.literal("")),
  html_content: z.string().min(1),
  css_content: z.string().optional().or(z.literal("")),
  is_default: z.number().min(0).max(1).optional(),
});

templates.post("/", requirePermission("templates", "create"), async (c) => {
  const body = await c.req.json();
  const parsed = templateSchema.parse(body);
  const template = templateService.createTemplate(parsed);
  return c.json({ success: true, data: template }, 201);
});

templates.put("/:id", requirePermission("templates", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = templateSchema.parse(body);
  const template = templateService.updateTemplate(c.req.param("id"), parsed);
  if (!template) {
    return c.json({ success: false, error: "Template not found" }, 404);
  }
  return c.json({ success: true, data: template });
});

templates.delete("/:id", requirePermission("templates", "delete"), (c) => {
  const result = templateService.deleteTemplate(c.req.param("id"));
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  return c.json({ success: true });
});

templates.put("/:id/default", requirePermission("templates", "update"), (c) => {
  const template = templateService.setDefault(c.req.param("id"));
  if (!template) {
    return c.json({ success: false, error: "Template not found" }, 404);
  }
  return c.json({ success: true, data: template });
});

// Return the bundled HTML/CSS for a builtin template (used by "Reset to default")
templates.get("/:id/bundled", requirePermission("templates", "read"), (c) => {
  const bundled = templateService.getBundledTemplate(c.req.param("id"));
  if (!bundled) {
    return c.json(
      { success: false, error: "Bundled content is only available for builtin templates" },
      404,
    );
  }
  return c.json({ success: true, data: bundled });
});

// Install template from remote manifest URL
templates.post("/install-url", requirePermission("templates", "create"), async (c) => {
  const body = await c.req.json();
  const { url, expected_hash } = z
    .object({
      url: z.string().url(),
      expected_hash: z.string().optional(),
    })
    .parse(body);
  try {
    const template = await templateService.installFromUrl(url, expected_hash);
    return c.json({ success: true, data: template }, 201);
  } catch (err: any) {
    return c.json({ success: false, error: err.message }, 400);
  }
});

// Upload template (multipart-style JSON)
templates.post("/install-upload", requirePermission("templates", "create"), async (c) => {
  const body = await c.req.json();
  const { name, description, html_content, css_content } = z
    .object({
      name: z.string().min(1).max(100),
      description: z.string().max(500).optional().nullable(),
      html_content: z.string().min(1),
      css_content: z.string().optional().nullable(),
    })
    .parse(body);
  try {
    const template = await templateService.installFromUpload(
      name,
      description || null,
      html_content,
      css_content || null,
    );
    return c.json({ success: true, data: template }, 201);
  } catch (err: any) {
    return c.json({ success: false, error: err.message }, 400);
  }
});

// Update remote template from its manifest URL
templates.post("/:id/update-remote", requirePermission("templates", "update"), async (c) => {
  try {
    const result = await templateService.updateFromManifest(c.req.param("id"));
    return c.json({ success: true, data: result });
  } catch (err: any) {
    return c.json({ success: false, error: err.message }, 400);
  }
});

templates.post("/preview", requirePermission("templates", "read"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const htmlContent = body.html_content || "";
  const cssContent = body.css_content || "";
  const context = getSampleContext(htmlContent);
  const html = templateService.renderTemplate(htmlContent, context);
  const fullHtml = cssContent ? `<style>${styleText(cssContent)}</style>${html}` : html;
  c.header("Content-Security-Policy", `${RENDERED_DOCUMENT_CSP};`);
  return c.html(withDocumentCsp(fullHtml));
});

templates.post("/:id/preview", requirePermission("templates", "read"), async (c) => {
  const template = templateService.getTemplate(c.req.param("id"));
  if (!template) {
    return c.json({ success: false, error: "Template not found" }, 404);
  }

  const body = await c.req.json().catch(() => ({}));
  const htmlContent = body.html_content ?? template.html_content;
  const context = body.context || getSampleContext(htmlContent);
  const cssContent = body.css_content ?? (template.css_content || "");
  const html = templateService.renderTemplate(htmlContent, context);
  const fullHtml = cssContent ? `<style>${styleText(cssContent)}</style>${html}` : html;
  c.header("Content-Security-Policy", `${RENDERED_DOCUMENT_CSP};`);
  return c.html(withDocumentCsp(fullHtml));
});

// Built through the real builder so the preview can never drift from what
// invoices actually produce.
const SAMPLE_EPC_PAYLOAD = buildEpcPayload({
  name: "My Company",
  iban: "DE89370400440532013000",
  bic: "COBADEFFXXX",
  amount: 1980,
  currency: "EUR",
  remittance: "INV-2026-0001",
});

const SAMPLE_VALUES = {
  text: "ABC-123",
  number: 12.5,
  date: "2026-04-01",
  checkbox: true,
  url: "https://example.com",
};

/** Your own fields, each with a value of its type. */
const sampleFields = (place: FieldPlace) =>
  listCustomFields(place)
    .filter((field) => !field.archived_at)
    .map(({ key, label, type, options, show_on_documents }) => ({
      key,
      label,
      type,
      value: type === "select" ? options[0] : SAMPLE_VALUES[type],
      show: show_on_documents,
    }));

/** An invoice as a customer without a language of their own would get it. */
function getSampleContext(html: string) {
  const settings = getAllSettings();
  const locale = templateLanguage(html) || settings.locale || "en-US";
  const texts = documentTexts({
    kind: "invoice",
    locale,
    currency: "USD",
    totals: { taxed: true, discounted: false },
    company: {
      country: settings.company_country,
      postal_code: settings.company_postal_code,
      tax_id: "CHE-123.456.789 MWST",
      tax_label: settings.tax_label,
    },
    customer: { country: "US", tax_id: null },
  });
  const money = (amount: number) => formatCurrency(amount, "USD", settings.number_format);
  const paymentTerms = localizePaymentTerms("Net 30", locale);
  const formats = documentFormats("USD", settings, undefined, texts.labels.lang);
  const { date } = formats;
  const fields = fieldPrinter(texts.yes, formats);
  const lines = [
    {
      ...fields("line_item", sampleFields("line_item")),
      is_item: true,
      description: "Web Design",
      description_html: "Web Design",
      quantity: 1,
      formatted_quantity: "1",
      unit: localizeUnit("piece", locale),
      formatted_unit_price: money(1500),
      tax_rate: 10,
      tax_label: "10%",
      tax_text: texts.lineTax("10%", false),
      formatted_line_total: money(1500),
    },
    {
      ...fields("line_item"),
      is_item: true,
      description: "Support",
      description_html: "Support",
      quantity: 12,
      formatted_quantity: "12",
      unit: localizeUnit("hour", locale),
      formatted_unit_price: money(25),
      tax_rate: 10,
      tax_label: "10%",
      tax_text: texts.lineTax("10%", false),
      formatted_line_total: money(300),
    },
  ];
  return {
    invoice_number: "INV-2026-0001",
    labels: texts.labels,
    currency: "USD",
    has_month_names: hasMonthName(settings.date_format),
    issue_date: date("2026-04-01"),
    due_date: date("2026-05-01"),
    service_period: {
      start: date("2026-03-01"),
      end: date("2026-03-31"),
      until: texts.until(date("2026-03-31")),
    },
    company: {
      name: "My Company",
      logo: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNjEgODAiIHdpZHRoPSIyNjEiIGhlaWdodD0iODAiPjxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDE1IDE1KSBzY2FsZSgwLjUpIj48cmVjdCB4PSI5IiB5PSIzMyIgd2lkdGg9IjEwIiBoZWlnaHQ9IjM0IiByeD0iNSIgZmlsbD0iIzAyMDMwNyIvPjxyZWN0IHg9IjI3IiB5PSIyMSIgd2lkdGg9IjEwIiBoZWlnaHQ9IjU4IiByeD0iNSIgZmlsbD0iIzAyMDMwNyIvPjxyZWN0IHg9IjQ1IiB5PSI4IiB3aWR0aD0iMTAiIGhlaWdodD0iODQiIHJ4PSI1IiBmaWxsPSIjZjM1MjJlIi8+PHJlY3QgeD0iNjMiIHk9IjI2IiB3aWR0aD0iMTAiIGhlaWdodD0iNDgiIHJ4PSI1IiBmaWxsPSIjMDIwMzA3Ii8+PHJlY3QgeD0iODEiIHk9IjM3IiB3aWR0aD0iMTAiIGhlaWdodD0iMjYiIHJ4PSI1IiBmaWxsPSIjMDIwMzA3Ii8+PC9nPjxwYXRoIGZpbGw9IiMwMjAzMDciIGQ9Ik04MC44MiA1NS4xMlYzMi4wN0g4Ny4yN1Y1NS4xMlpNODAuNzEgMjkuMjVWMjQuMDZIODcuMzhWMjkuMjVaTTkxLjEgNTUuMTJWMzIuMDdIOTYuOTJMOTcuMTggMzguODNMOTYuMzggMzguNjNROTYuNzEgMzYuMDQgOTcuNzcgMzQuNDlROTguODQgMzIuOTUgMTAwLjQxIDMyLjI1UTEwMS45OSAzMS41NiAxMDMuODggMzEuNTZRMTA2LjM4IDMxLjU2IDEwOC4xMyAzMi42NFExMDkuODggMzMuNzIgMTEwLjgxIDM1LjY4UTExMS43NCAzNy42NCAxMTEuNzQgNDAuM1Y1NS4xMkgxMDUuMjlWNDIuNDRRMTA1LjI5IDQwLjU5IDEwNC45NyAzOS4zMVExMDQuNjYgMzguMDIgMTAzLjg4IDM3LjM1UTEwMy4xIDM2LjY3IDEwMS43NCAzNi42N1E5OS43NCAzNi42NyA5OC42NSAzOC4xNlE5Ny41NSAzOS42NSA5Ny41NSA0Mi40NFY1NS4xMlpNMTE1LjU4IDU1LjEyVjI0LjU5SDEyMi4wM1Y0MS41MUwxMzAuNTkgMzIuMDdIMTM4LjM1TDEyOS4zOSA0MS41N0wxMzguNjEgNTUuMTJIMTMxLjU0TDEyNS4yMSA0NS4yM0wxMjIuMDMgNDguNjJWNTUuMTJaIi8+PHBhdGggZmlsbD0iIzUxNTU1ZSIgZD0iTTE0OC4xIDU1LjEyIDEzOS42NyAzMi4wN0gxNDYuNDFMMTUxLjg3IDQ4LjY0TDE1Ny4zMSAzMi4wN0gxNjQuMDVMMTU1LjYgNTUuMTJaTTE3Ni40NiA1NS42NFExNzIuOTMgNTUuNjQgMTcwLjMgNTQuMTVRMTY3LjY2IDUyLjY2IDE2Ni4yIDQ5Ljk1UTE2NC43NSA0Ny4yMyAxNjQuNzUgNDMuNlExNjQuNzUgMzkuOTQgMTY2LjIgMzcuMjVRMTY3LjY2IDM0LjU2IDE3MC4zIDMzLjA2UTE3Mi45MyAzMS41NiAxNzYuNDYgMzEuNTZRMTc5Ljk5IDMxLjU2IDE4Mi42MSAzMy4wNlExODUuMjQgMzQuNTYgMTg2LjcgMzcuMjVRMTg4LjE2IDM5Ljk0IDE4OC4xNiA0My42UTE4OC4xNiA0Ny4yMyAxODYuNyA0OS45NVExODUuMjQgNTIuNjYgMTgyLjYxIDU0LjE1UTE3OS45OSA1NS42NCAxNzYuNDYgNTUuNjRaTTE3Ni40NiA1MC42N1ExNzguODggNTAuNjcgMTgwLjE5IDQ4LjgyUTE4MS41MSA0Ni45NiAxODEuNTEgNDMuNlExODEuNTEgNDAuMjYgMTgwLjE5IDM4LjM5UTE3OC44OCAzNi41MiAxNzYuNDYgMzYuNTJRMTc0LjA0IDM2LjUyIDE3Mi43MiAzOC4zOVExNzEuMzkgNDAuMjYgMTcxLjM5IDQzLjZRMTcxLjM5IDQ2Ljk2IDE3Mi43MiA0OC44MlExNzQuMDQgNTAuNjcgMTc2LjQ2IDUwLjY3Wk0xOTAuNzYgNTUuMTJWMzIuMDdIMTk3LjIxVjU1LjEyWk0xOTAuNjUgMjkuMjVWMjQuMDZIMTk3LjMyVjI5LjI1Wk0yMTEuNTIgNTUuNjRRMjA3Ljk3IDU1LjY0IDIwNS4zNSA1NC4xNVEyMDIuNzIgNTIuNjYgMjAxLjI2IDQ5Ljk1UTE5OS44IDQ3LjIzIDE5OS44IDQzLjZRMTk5LjggMzkuOTYgMjAxLjI2IDM3LjI3UTIwMi43MiAzNC41NyAyMDUuMzUgMzMuMDdRMjA3Ljk3IDMxLjU2IDIxMS41MiAzMS41NlEyMTQuNTggMzEuNTYgMjE2Ljk5IDMyLjY0UTIxOS40MSAzMy43MSAyMjAuOTIgMzUuNzJRMjIyLjQzIDM3LjczIDIyMi43NyA0MC41OEwyMTYuMTIgNDAuODlRMjE1LjgxIDM4Ljc0IDIxNC41OCAzNy42NFEyMTMuMzUgMzYuNTQgMjExLjUyIDM2LjU0UTIwOS4xIDM2LjU0IDIwNy43OCAzOC40UTIwNi40NSA0MC4yNiAyMDYuNDUgNDMuNlEyMDYuNDUgNDYuOTYgMjA3Ljc4IDQ4LjgyUTIwOS4xIDUwLjY3IDIxMS41MiA1MC42N1EyMTMuMzcgNTAuNjcgMjE0LjYyIDQ5LjU1UTIxNS44NiA0OC40MyAyMTYuMTIgNDYuMDhMMjIyLjc3IDQ2LjM0UTIyMi40NiA0OS4xOSAyMjAuOTcgNTEuMjhRMjE5LjQ5IDUzLjM3IDIxNy4wNyA1NC41UTIxNC42NiA1NS42NCAyMTEuNTIgNTUuNjRaTTIzNS4zNSA1NS42NFEyMzEuODIgNTUuNjQgMjI5LjIgNTQuMTVRMjI2LjU5IDUyLjY2IDIyNS4xNSA0OS45NVEyMjMuNzIgNDcuMjMgMjIzLjcyIDQzLjZRMjIzLjcyIDM5Ljk2IDIyNS4xNSAzNy4yN1EyMjYuNTkgMzQuNTcgMjI5LjE5IDMzLjA3UTIzMS43OCAzMS41NiAyMzUuMjggMzEuNTZRMjM4LjcyIDMxLjU2IDI0MS4yNyAzMy4wNlEyNDMuODIgMzQuNTYgMjQ1LjIgMzcuMzVRMjQ2LjU4IDQwLjE1IDI0Ni41OCA0NC4wM1Y0NS4zM0gyMzAuMzlRMjMwLjUzIDQ4LjA2IDIzMS44OCA0OS40MVEyMzMuMjQgNTAuNzUgMjM1LjQ2IDUwLjc1UTIzNy4xIDUwLjc1IDIzOC4yIDUwLjA1UTIzOS4zMSA0OS4zNCAyMzkuNzcgNDcuOTNMMjQ2LjI3IDQ4LjMxUTI0NS4zNCA1MS43NyAyNDIuNDIgNTMuNzFRMjM5LjUxIDU1LjY0IDIzNS4zNSA1NS42NFpNMjMwLjM5IDQxLjM4SDI0MFEyMzkuODcgMzguODQgMjM4LjU5IDM3LjU5UTIzNy4zMSAzNi4zNCAyMzUuMjggMzYuMzRRMjMzLjI4IDM2LjM0IDIzMS45NyAzNy42NVEyMzAuNjYgMzguOTcgMjMwLjM5IDQxLjM4WiIvPjwvc3ZnPgo=",
      email: "hello@mycompany.com",
      phone: "+1 555-0123",
      address: "123 Main St, City, ST 12345",
      address_inline: "123 Main St, City, ST 12345",
      tax_id: "CHE-123.456.789 MWST",
      bank_details: "IBAN: CH00 0000 0000 0000 0000 0<br>Bank: Example Bank AG",
    },
    ...fields("document", sampleFields("document")),
    customer: {
      ...fields("customer", sampleFields("customer")),
      name: "Acme Inc.",
      contact_person: "John Doe",
      email: "john@example.com",
      address_line1: "456 Oak Ave",
      city: "Springfield",
      state: "IL",
      postal_code: "62701",
      country: "US",
      country_name: countryName("US", locale),
      place_lines: ["Springfield, IL 62701", countryName("US", locale)],
    },
    lines,
    items: lines,
    formatted_subtotal: money(1800),
    has_discount: false,
    formatted_discount: money(0),
    tax_summary: [
      { name: "VAT", label: texts.taxTitle("", 10), rate: 10, formatted_amount: money(180) },
    ],
    formatted_total: money(1980),
    payment_terms: paymentTerms,
    payment_terms_html: paymentTerms,
    notes: "Thank you for your business!",
    notes_html: "Thank you for your business!",
    qr: {
      url: "https://invoices.example.com/public/invoice/sample",
      image: qrToDataUri("https://invoices.example.com/public/invoice/sample"),
    },
    epc_qr: {
      image: qrToDataUri(SAMPLE_EPC_PAYLOAD),
      payload: SAMPLE_EPC_PAYLOAD,
    },
  };
}

export { templates };
