import { Hono } from "hono";
import { z } from "zod";
import { requirePermission } from "../middleware/auth";
import { logActivity } from "../services/activity.service";
import * as customerService from "../services/customer.service";
import { deleteMethod, listMethodsForCustomer } from "../services/customer-payment-method.service";
import { renderStatementHtml } from "../services/statement.service";
import { listSentStatements, sendStatement } from "../services/statement-send.service";
import { getTagsForItem, setItemTags } from "../services/tag.service";
import type { Customer } from "../types/customer";
import { buildCsv, type CsvColumn, csvHeaders } from "../utils/csv";
import { parseCsv } from "../utils/csv-parser";
import { todayIso } from "../utils/date";
import { isAddressList, isEmailAddress, MAX_EXTRA_EMAILS } from "../utils/email-address";
import { RENDERED_DOCUMENT_CSP } from "../utils/html";
import { customersHaveOwnSequence, numberSequence } from "../utils/invoice-number";
import { publicOrigin } from "../utils/public-origin";

const customers = new Hono();

/**
 * Resolve a statement date range from optional `from`/`to` (YYYY-MM-DD).
 * Defaults to year-to-date: `to` = today, `from` = Jan 1 of that year.
 */
function statementRange(from?: string, to?: string): { from: string; to: string } {
  const isDate = (s?: string): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const toDate = isDate(to) ? to : todayIso();
  const fromDate = isDate(from) ? from : `${toDate.slice(0, 4)}-01-01`;
  return { from: fromDate, to: toDate };
}

customers.get("/", requirePermission("customers", "read"), (c) => {
  const search = c.req.query("search");
  const updated_since = c.req.query("updated_since");
  const tags = c.req.query("tags");
  const page = Math.max(1, parseInt(c.req.query("page") || "1", 10) || 1);
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "20", 10) || 20), 100);

  const data = customerService.listCustomers({ search, updated_since, tags, page, limit });
  return c.json({ success: true, data });
});

customers.get("/counts", requirePermission("customers", "read"), (c) => {
  return c.json({ success: true, data: customerService.countCustomers() });
});

// CSV export — before parameterized routes
const customerCsvColumns: CsvColumn<Customer>[] = [
  { header: "Name", key: "name" },
  { header: "Contact Person", key: "contact_person" },
  { header: "Email", key: "email" },
  { header: "Extra Emails", key: "extra_emails" },
  { header: "Phone", key: "phone" },
  { header: "Address Line 1", key: "address_line1" },
  { header: "Address Line 2", key: "address_line2" },
  { header: "City", key: "city" },
  { header: "State", key: "state" },
  { header: "Postal Code", key: "postal_code" },
  { header: "Country", key: "country" },
  { header: "Tax ID", key: "tax_id" },
  { header: "Notes", key: "notes" },
  { header: "Created", key: "created_at" },
];

customers.get("/export/csv", requirePermission("customers", "export"), (c) => {
  const rows = customerService.listCustomersForExport({
    search: c.req.query("search"),
    tags: c.req.query("tags"),
  });

  const headers = csvHeaders(`customers-${todayIso()}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(rows, customerCsvColumns));
});

// The number the next invoice to a customer of this name gets (or would get at
// `next`), for the customer form. null when the pattern has no sequence per customer.
customers.get("/number-preview", requirePermission("customers", "read"), (c) => {
  const next = c.req.query("next");
  if (next !== undefined && (!/^\d{1,9}$/.test(next) || Number(next) < 1)) {
    return c.json({ success: false, error: "next must be a whole number from 1" }, 400);
  }
  const name = (c.req.query("name") ?? "").slice(0, 255);
  const data = customersHaveOwnSequence()
    ? numberSequence("invoice", undefined, next === undefined ? undefined : Number(next), name)
    : null;
  return c.json({ success: true, data });
});

customers.get("/:id", requirePermission("customers", "read"), (c) => {
  const customer = customerService.getCustomer(c.req.param("id"));
  if (!customer) {
    return c.json({ success: false, error: "Customer not found" }, 404);
  }
  return c.json({ success: true, data: customer });
});

// --- Account statements ---

// Print-ready statement HTML for a date range (browser print → PDF), mirroring
// the invoice `/preview` model. `from`/`to` are optional (default: year-to-date).
customers.get("/:id/statement", requirePermission("customers", "read"), (c) => {
  const { from, to } = statementRange(c.req.query("from"), c.req.query("to"));
  const html = renderStatementHtml(c.req.param("id"), from, to);
  if (!html) return c.json({ success: false, error: "Customer not found" }, 404);
  c.header("Content-Security-Policy", `${RENDERED_DOCUMENT_CSP};`);
  return c.html(html);
});

// The same statement as a PDF, printed by the PDF renderer (501 without one).
customers.get("/:id/statement/pdf", requirePermission("customers", "read"), async (c) => {
  const { from, to } = statementRange(c.req.query("from"), c.req.query("to"));
  const customer = customerService.getCustomer(c.req.param("id"));
  const html = customer ? renderStatementHtml(customer.id, from, to) : null;
  if (!customer || !html) return c.json({ success: false, error: "Customer not found" }, 404);
  const { documentPdfFileName, documentPdfResponse } = await import("../services/html-pdf.service");
  return documentPdfResponse(html, documentPdfFileName(`Statement ${customer.name} ${from} ${to}`));
});

const statementSendSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  to_email: z.string().email().optional().or(z.literal("")),
  subject: z.string().max(255).optional(),
  message: z.string().max(2000).optional(),
});

// Email the statement to the customer, with the PDF when there is a renderer.
customers.post("/:id/statement/send", requirePermission("customers", "publish"), async (c) => {
  const parsed = statementSendSchema.parse(await c.req.json().catch(() => ({})));
  const result = await sendStatement(c.req.param("id"), {
    ...statementRange(parsed.from, parsed.to),
    toEmail: parsed.to_email?.trim(),
    subject: parsed.subject,
    message: parsed.message,
    user: { id: c.get("userId"), name: c.get("user")?.username },
  });
  if (!result.success) return c.json({ success: false, error: result.error }, result.status);
  return c.json({ success: true, data: { message: "Statement sent" } });
});

// The statements emailed to the customer, by hand or by the schedule.
customers.get("/:id/statements", requirePermission("customers", "read"), (c) => {
  const id = c.req.param("id");
  if (!customerService.getCustomer(id)) {
    return c.json({ success: false, error: "Customer not found" }, 404);
  }
  return c.json({ success: true, data: listSentStatements(id) });
});

// Every text can be null, which clears it like an empty string: GET returns
// null for an empty field, and what GET returns can go back in a PUT.
const customerSchema = z.object({
  name: z.string().min(1).max(255),
  contact_person: z.string().max(255).nullish(),
  email: z.string().email().or(z.literal("")).nullish(),
  extra_emails: z
    .string()
    .max(3000)
    .refine(
      (value) => isAddressList(value, MAX_EXTRA_EMAILS),
      `Enter up to ${MAX_EXTRA_EMAILS} email addresses, separated by commas`,
    )
    .nullish(),
  phone: z.string().max(50).nullish(),
  address_line1: z.string().max(255).nullish(),
  address_line2: z.string().max(255).nullish(),
  city: z.string().max(100).nullish(),
  state: z.string().max(100).nullish(),
  postal_code: z.string().max(20).nullish(),
  country: z.string().max(2).nullish(),
  tax_id: z.string().max(50).nullish(),
  tax_number: z.string().max(50).nullish(),
  einvoice_format: z.enum(["", "zugferd", "xrechnung", "peppol", "auto"]).nullish(),
  leitweg_id: z.string().max(80).nullish(),
  einvoice_receiver_id: z.string().max(200).nullish(),
  einvoice_receiver_scheme: z.string().max(50).nullish(),
  siren: z.string().max(9).nullish(),
  siret: z.string().max(14).nullish(),
  notes: z.string().max(2000).nullish(),
  language: z.string().max(35).nullish(),
  default_template_id: z.string().max(64).nullish(),
  currency: z.string().max(3).nullish(),
  statement_auto: z
    .union([z.boolean(), z.literal(0), z.literal(1)])
    .transform(Number)
    .optional(),
  // Which of the customer's addresses statements go to. On update, an omitted
  // field keeps the stored ones and null goes back to the main address.
  statement_to: z
    .string()
    .max(3000)
    .refine(
      (value) => isAddressList(value, MAX_EXTRA_EMAILS + 1),
      `Enter up to ${MAX_EXTRA_EMAILS + 1} email addresses, separated by commas`,
    )
    .nullish(),
  // The sequence the customer's next invoice takes. An omitted field keeps
  // what is set, null goes back to the usual sequence.
  invoice_number_next: z.number().int().min(1).max(999_999_999).nullish(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
});

const tagListSchema = z.object({
  tags: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
});

customers.post("/", requirePermission("customers", "create"), async (c) => {
  const body = await c.req.json();
  const parsed = customerSchema.parse(body);
  const customer = customerService.createCustomer(parsed);
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "created",
    resource_type: "customer",
    resource_id: customer.id,
    metadata: { customer_name: customer.name },
  });
  return c.json({ success: true, data: customer }, 201);
});

customers.put("/:id", requirePermission("customers", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = customerSchema.parse(body);
  const customer = customerService.updateCustomer(c.req.param("id"), parsed);
  if (!customer) {
    return c.json({ success: false, error: "Customer not found" }, 404);
  }
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "updated",
    resource_type: "customer",
    resource_id: customer.id,
    metadata: { customer_name: customer.name },
  });
  return c.json({ success: true, data: customer });
});

// Replace tags on a customer (full replace, no status restrictions).
customers.put("/:id/tags", requirePermission("customers", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = tagListSchema.parse(body);
  const id = c.req.param("id");
  const customer = customerService.getCustomer(id);
  if (!customer) return c.json({ success: false, error: "Customer not found" }, 404);
  setItemTags(id, "customer", parsed.tags);
  return c.json({ success: true, data: { tags: getTagsForItem(id, "customer") } });
});

customers.delete("/:id", requirePermission("customers", "delete"), (c) => {
  const id = c.req.param("id");
  const customer = customerService.getCustomer(id);
  const result = customerService.deleteCustomer(id);
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 409);
  }
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "deleted",
    resource_type: "customer",
    resource_id: id,
    metadata: customer ? { customer_name: customer.name } : undefined,
  });
  return c.json({ success: true });
});

const batchSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  action: z.enum(["delete"]),
});

/**
 * Two-step CSV import:
 *
 *   1. POST /import/preview with the CSV file → returns headers + first N row
 *      samples so the UI can ask the user which CSV columns map to which
 *      customer fields.
 *   2. POST /import with `mapping` (CSV column index → customer field) and
 *      `dry_run: true` to validate, or `dry_run: false` to actually insert.
 *
 * Splitting the steps keeps the client logic simple and lets us reject
 * malformed files before touching the DB.
 */
const CUSTOMER_FIELDS = [
  "name",
  "contact_person",
  "email",
  "extra_emails",
  "phone",
  "address_line1",
  "address_line2",
  "city",
  "state",
  "postal_code",
  "country",
  "tax_id",
  "notes",
] as const;
type CustomerField = (typeof CUSTOMER_FIELDS)[number];

const importMappingSchema = z.object({
  csv: z.string().min(1).max(5_000_000),
  /** Map CSV column index → customer field name. Indexes outside the file are ignored. */
  mapping: z.record(z.string(), z.enum(CUSTOMER_FIELDS)),
  dry_run: z.boolean().default(false),
});

customers.post("/import/preview", requirePermission("customers", "create"), async (c) => {
  const body = await c.req.parseBody();
  const file = body.csv;
  if (!file || !(file instanceof File)) {
    return c.json({ success: false, error: "No CSV file provided" }, 400);
  }
  if (file.size > 5_000_000) {
    return c.json({ success: false, error: "CSV file too large (max 5MB)" }, 400);
  }
  const text = await file.text();
  const parsed = parseCsv(text);
  if (parsed.headers.length === 0) {
    return c.json({ success: false, error: "CSV has no header row" }, 400);
  }

  // Heuristic auto-mapping: if a CSV header matches a known field name (case
  // / whitespace insensitive), suggest it. The UI uses this as the default.
  const suggested: Record<string, CustomerField> = {};
  parsed.headers.forEach((h, i) => {
    const norm = h.toLowerCase().trim().replace(/\s+/g, "_");
    for (const f of CUSTOMER_FIELDS) {
      if (norm === f || norm === f.replace("_", "")) {
        suggested[String(i)] = f;
        break;
      }
    }
    // Common aliases
    if (!suggested[String(i)]) {
      if (norm === "vat" || norm === "vat_number" || norm === "tax_number") {
        suggested[String(i)] = "tax_id";
      } else if (norm === "zip" || norm === "zipcode") {
        suggested[String(i)] = "postal_code";
      } else if (norm === "address" || norm === "street") {
        suggested[String(i)] = "address_line1";
      } else if (norm === "contact" || norm === "contact_name" || norm === "attention") {
        suggested[String(i)] = "contact_person";
      }
    }
  });

  return c.json({
    success: true,
    data: {
      headers: parsed.headers,
      sample_rows: parsed.rows.slice(0, 5),
      total_rows: parsed.rows.length,
      suggested_mapping: suggested,
      available_fields: CUSTOMER_FIELDS,
    },
  });
});

customers.post("/import", requirePermission("customers", "create"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = importMappingSchema.parse(body);
  const csv = parseCsv(parsed.csv);
  if (csv.headers.length === 0) {
    return c.json({ success: false, error: "CSV is empty" }, 400);
  }

  // Resolve mapping: { columnIndex: field } → flat array of field-or-null per column
  const mappingByIndex: (CustomerField | null)[] = csv.headers.map((_, i) => {
    return parsed.mapping[String(i)] ?? null;
  });

  // The "name" field is required for every customer
  if (!mappingByIndex.includes("name")) {
    return c.json({ success: false, error: "Mapping must include the 'name' field" }, 400);
  }

  const errors: { row: number; reason: string }[] = [];
  const validRows: Partial<Customer>[] = [];

  csv.rows.forEach((row, idx) => {
    const customer: Partial<Customer> = {};
    mappingByIndex.forEach((field, colIdx) => {
      if (field) {
        const value = (row[colIdx] ?? "").trim();
        if (value) (customer as Record<string, string>)[field] = value;
      }
    });
    if (!customer.name) {
      // Row +2 because header is row 1 and idx is 0-based
      errors.push({ row: idx + 2, reason: "Missing required field 'name'" });
      return;
    }
    if (customer.email && !isEmailAddress(customer.email)) {
      errors.push({ row: idx + 2, reason: `Invalid email: ${customer.email}` });
      return;
    }
    if (!isAddressList(customer.extra_emails, MAX_EXTRA_EMAILS)) {
      errors.push({ row: idx + 2, reason: `Invalid extra emails: ${customer.extra_emails}` });
      return;
    }
    validRows.push(customer);
  });

  if (parsed.dry_run) {
    return c.json({
      success: true,
      data: {
        dry_run: true,
        would_create: validRows.length,
        errors,
        first_preview: validRows.slice(0, 3),
      },
    });
  }

  let created = 0;
  for (const data of validRows) {
    try {
      customerService.createCustomer(data);
      created++;
    } catch (err) {
      errors.push({
        row: validRows.indexOf(data) + 2,
        reason: err instanceof Error ? err.message : "Insert failed",
      });
    }
  }

  return c.json({
    success: true,
    data: { created, failed: errors.length, errors },
  });
});

customers.post("/batch", requirePermission("customers", "delete"), async (c) => {
  const body = await c.req.json();
  const parsed = batchSchema.parse(body);
  const errors: { id: string; reason: string }[] = [];
  let succeeded = 0;

  for (const id of parsed.ids) {
    const result = customerService.deleteCustomer(id);
    if (result.success) {
      succeeded++;
    } else {
      errors.push({ id, reason: result.error || "Cannot delete" });
    }
  }

  return c.json({ success: true, data: { succeeded, failed: errors.length, errors } });
});

// --- Saved payment methods ---

// Display metadata only, the same reduced shape the customer-facing portal
// returns (routes/public.ts). Gateway identifiers stay server-side.
customers.get("/:id/payment-methods", requirePermission("customers", "read"), (c) => {
  const id = c.req.param("id");
  const customer = customerService.getCustomer(id);
  if (!customer) return c.json({ success: false, error: "Customer not found" }, 404);

  const data = listMethodsForCustomer(id).map((m) => ({
    id: m.id,
    method_type: m.method_type,
    brand: m.brand,
    last4: m.last4,
    exp_month: m.exp_month,
    exp_year: m.exp_year,
    is_default: m.is_default,
    created_at: m.created_at,
  }));

  return c.json({ success: true, data });
});

customers.delete(
  "/:id/payment-methods/:methodId",
  requirePermission("customers", "update"),
  async (c) => {
    const result = await deleteMethod(c.req.param("methodId"), c.req.param("id"));
    if (!result.success) {
      // "Not found" is the caller's fault, anything else is the gateway's.
      const status = result.error === "Payment method not found" ? 404 : 502;
      return c.json({ success: false, error: result.error }, status);
    }
    return c.json({ success: true, data: { message: "Payment method removed" } });
  },
);

// --- Client portal access management ---

customers.post("/:id/portal", requirePermission("customers", "update"), async (c) => {
  const id = c.req.param("id");
  const customer = customerService.getCustomer(id);
  if (!customer) return c.json({ success: false, error: "Customer not found" }, 404);

  const result = customerService.enableCustomerPortal(id);
  if (!result) return c.json({ success: false, error: "Customer not found" }, 404);

  // Best-effort welcome email — don't fail the toggle if SMTP isn't configured.
  let emailStatus: "sent" | "skipped" | "failed" = "skipped";
  try {
    const { isEmailConfigured, sendEmail } = await import("../services/email.service");
    if ((await isEmailConfigured()) && customer.email) {
      const { portalWelcomeEmail } = await import("../services/email-templates");
      const { getSetting } = await import("../services/settings.service");
      // The link carries the portal credential, so its host comes from the
      // configured public address, never from the request alone.
      const baseUrl = publicOrigin(c);
      if (!baseUrl) throw new Error("public address unknown");
      const portalUrl = `${baseUrl}/portal/${result.token}`;
      const tpl = portalWelcomeEmail({
        company_name: getSetting("company_name") || "Inkvoice",
        customer_name: customer.name,
        portal_url: portalUrl,
        locale: customer.language || getSetting("locale"),
      });
      const sent = await sendEmail({
        to: customer.email,
        subject: tpl.subject,
        html: tpl.html,
        text: tpl.text,
      });
      emailStatus = sent.success ? "sent" : "failed";
    }
  } catch {
    emailStatus = "failed";
  }

  return c.json({ success: true, data: { token: result.token, email_status: emailStatus } });
});

customers.delete("/:id/portal", requirePermission("customers", "update"), (c) => {
  const ok = customerService.disableCustomerPortal(c.req.param("id"));
  if (!ok) return c.json({ success: false, error: "Customer not found" }, 404);
  return c.json({ success: true });
});

export { customers };
