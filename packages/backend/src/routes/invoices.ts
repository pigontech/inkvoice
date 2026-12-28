import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { getDb } from "../database/connection";
import { requireApiScope } from "../middleware/api-token-scope";
import { hasPermission, requirePermission } from "../middleware/auth";
import { uploadLimit } from "../middleware/body-limits";
import { notInTrash, refuseInTrash } from "../middleware/not-in-trash";
import { logActivity, logEdit } from "../services/activity.service";
import {
  backupImportLimits,
  previewBackupImport,
  runBackupImport,
} from "../services/backup-import.service";
import { cardFeeRefund } from "../services/card-fee.service";
import { readCsvUpload } from "../services/csv-reader";
import { fieldColumn, importableFields, withFieldColumns } from "../services/custom-field-csv";
import { customFieldValues, missingFields } from "../services/custom-fields.service";
import { disputeInvoice, endDispute } from "../services/dispute.service";
import {
  checkEinvoice,
  deleteEinvoiceRecord,
  EinvoiceRefusedError,
  emitEinvoice,
  getEinvoicePdf,
  getEinvoiceXml,
  listEinvoiceRecords,
} from "../services/einvoice.service";
import { refusalIssue } from "../services/einvoice-validator.service";
import * as invoiceService from "../services/invoice.service";
import {
  addAttachment,
  deleteAttachment,
  fileTooLarge,
  getAttachmentContent,
  type InvoiceAttachment,
  listAttachments,
  updateAttachment,
} from "../services/invoice-attachment.service";
import {
  INVOICE_IMPORT_FIELDS,
  planInvoiceImport,
  REQUIRED_INVOICE_IMPORT_FIELDS,
  runInvoiceImport,
  suggestInvoiceImportMapping,
} from "../services/invoice-import.service";
import { joinHarvestFiles } from "../services/invoice-import-formats";
import {
  listMessages,
  MAX_MESSAGE_LENGTH,
  messageNotice,
  writeToCustomer,
} from "../services/invoice-message.service";
import { setInvoiceRate, setMissingRates } from "../services/invoice-rate.service";
import { invoiceEmailDraft, sendInvoiceEmail } from "../services/invoice-send.service";
import { dispatchEvent } from "../services/outgoing-webhooks.service";
import * as paymentService from "../services/payment.service";
import {
  confirmPayment,
  listConfirmations,
  sendPaymentConfirmation,
} from "../services/payment-confirmation.service";
import { type PaidBy, type PaymentMade, paymentMade } from "../services/payment-follow-up.service";
import { getProcessingPayment } from "../services/payment-processing.service";
import * as quoteService from "../services/quote.service";
import { isRepeated } from "../services/recurring.service";
import { getReminderLog } from "../services/reminder.service";
import { getTagsForItem, setItemTags } from "../services/tag.service";
import { undoWriteOff, writeOffInvoice } from "../services/write-off.service";
import type { CustomFieldValues } from "../types/custom-field";
import type { Invoice, InvoiceWithItems } from "../types/invoice";
import { inBackground } from "../utils/background";
import { contentDisposition } from "../utils/content-disposition";
import { buildCsv, type CsvColumn, csvHeaders } from "../utils/csv";
import { csvText, parseCsv } from "../utils/csv-parser";
import { currencyFor } from "../utils/currency-code";
import { todayIso } from "../utils/date";
import { isAddressList, MAX_EXTRA_EMAILS, readBcc, readCc } from "../utils/email-address";
import { RENDERED_DOCUMENT_CSP } from "../utils/html";
import { HttpError } from "../utils/http-error";
import { isDraftNumber } from "../utils/invoice-number";
import { isoDay, optionalIsoDay } from "../utils/iso-date";
import { lineSchema } from "../utils/line-schema";
import { readMultipart } from "../utils/multipart";
import { publicOrigin } from "../utils/public-origin";
import { requestLanguage } from "../utils/request-language";
import { checkServicePeriod, serviceDateFields } from "../utils/service-period";
import {
  MAX_UPLOAD_BYTES,
  readUpload,
  refuseUploadInDemo,
  uploadResponse,
} from "../utils/uploaded-file";
import { buildXmlInvoiceData } from "../xml/build-data";
import { getProfile, listProfiles } from "../xml/profile-registry";

const invoices = new Hono();
invoices.use("/:id/*", notInTrash("invoices"));

/** The signed-in user, as the activity log names them. */
const signedIn = (c: Context): PaidBy => ({ id: c.get("userId"), name: c.get("user")?.username });

/** Records what the signed-in user did with an invoice, mirroring the quote routes. */
function logInvoiceActivity(
  c: Context,
  action: string,
  invoice: { id: string; invoice_number: string },
  extraMetadata?: Record<string, unknown>,
) {
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action,
    resource_type: "invoice",
    resource_id: invoice.id,
    metadata: { invoice_number: invoice.invoice_number, ...extraMetadata },
  });
}

/** Why one of a batch was not changed. */
const batchError = (c: Context, id: string, { message, code, data, texts }: HttpError) => ({
  id,
  reason: texts ? texts[requestLanguage(c)] : message,
  code,
  data,
});

/**
 * Tells the webhooks about invoices that were just created, sent or voided, one
 * event for each. They go out in the background.
 */
function tellWebhooks(
  event: "invoice.created" | "invoice.sent" | "invoice.voided",
  changed: InvoiceWithItems[],
  extra?: Record<string, unknown>,
) {
  inBackground(() =>
    Promise.all(
      changed.map(({ id, invoice_number, total, currency, customer }) =>
        dispatchEvent(event, {
          invoice_id: id,
          invoice_number,
          ...(event === "invoice.created"
            ? { total, currency }
            : { customer_name: customer?.name ?? null }),
          ...extra,
        }),
      ),
    ),
  );
}

/**
 * Whether to email the customer that their payment arrived. Left out, the
 * workspace's setting decides. Asking for it needs what sending an invoice does.
 */
const sendConfirmation = z.boolean().optional();
const maySendConfirmation = (c: Context, send: boolean | undefined) =>
  !send || hasPermission(c.get("user"), "invoices", "publish");

/**
 * What follows one payment a person recorded, for the answer: how the
 * confirmation they asked for went, or nothing when they didn't.
 */
async function followPayment(c: Context, made: PaymentMade, send: boolean | undefined) {
  const origin = publicOrigin(c) || undefined;
  // The one asked for is sent here, so that the answer can say how it went.
  paymentMade(made, signedIn(c), { confirm: send === undefined ? undefined : false, origin });
  if (!send) return {};
  return { confirmation: made.payment && (await confirmPayment(made.payment, origin)) };
}

const sortSchema = z.object({
  sort: z.enum(invoiceService.INVOICE_SORTS).optional(),
  order: z.enum(["asc", "desc"]).optional(),
});

invoices.get("/", requirePermission("invoices", "read"), (c) => {
  const status = c.req.query("status");
  const customer_id = c.req.query("customer_id");
  const from = c.req.query("from");
  const to = c.req.query("to");
  const search = c.req.query("search");
  const page = Math.max(1, parseInt(c.req.query("page") || "1", 10) || 1);
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "20", 10) || 20), 100);

  const type = c.req.query("type");
  const updated_since = c.req.query("updated_since");
  const tags = c.req.query("tags");
  const { sort, order } = sortSchema.parse(c.req.query());
  const data = invoiceService.listInvoices({
    status,
    customer_id,
    from,
    to,
    search,
    type,
    updated_since,
    tags,
    disputed: c.req.query("disputed") === "true",
    page,
    limit,
    sort,
    order,
  });
  return c.json({ success: true, data });
});

// How many invoices each status tab holds under the list's other filters.
invoices.get("/counts", requirePermission("invoices", "read"), (c) => {
  const data = invoiceService.countInvoices({
    customer_id: c.req.query("customer_id"),
    from: c.req.query("from"),
    to: c.req.query("to"),
    search: c.req.query("search"),
    tags: c.req.query("tags"),
    disputed: c.req.query("disputed") === "true",
  });
  return c.json({ success: true, data });
});

invoices.get("/next-number", requirePermission("invoices", "read"), (c) => {
  const number = invoiceService.getNextNumber();
  return c.json({ success: true, data: { number } });
});

// Trash routes — must be before /:id to avoid parameter matching
invoices.get("/trash/list", requirePermission("invoices", "read"), (c) => {
  const page = Math.max(1, parseInt(c.req.query("page") || "1", 10) || 1);
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "20", 10) || 20), 100);
  const data = invoiceService.listTrashedInvoices({ page, limit });
  return c.json({ success: true, data });
});

const trashBatchSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  action: z.enum(["restore", "permanent-delete"]),
});

invoices.post("/trash/batch", requirePermission("invoices", "delete"), async (c) => {
  const body = await c.req.json();
  const parsed = trashBatchSchema.parse(body);
  const errors: { id: string; reason: string; code?: string; data?: unknown }[] = [];
  let succeeded = 0;
  // Credit notes go first, so a trash that holds an invoice and its credit
  // notes can be emptied in one go.
  const ids =
    parsed.action === "restore" ? parsed.ids : invoiceService.creditNotesFirst(parsed.ids);

  for (const id of ids) {
    try {
      const result =
        parsed.action === "restore"
          ? invoiceService.restoreInvoice(id, signedIn(c))
          : invoiceService.permanentlyDeleteInvoice(id, signedIn(c));
      if (result.success) {
        succeeded++;
      } else {
        errors.push({ id, reason: result.error || "Failed" });
      }
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      errors.push(batchError(c, id, err));
    }
  }

  return c.json({ success: true, data: { succeeded, failed: errors.length, errors } });
});

// Batch operations — must be before /:id
const batchSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  // "write-off" writes off as a bad debt: a small difference is looked at one by one.
  action: z.enum(["delete", "mark-paid", "mark-sent", "void", "write-off"]),
  send_confirmation: sendConfirmation,
});

// The same permission each action needs on its single-invoice route.
const BATCH_PERMISSION = {
  delete: "delete",
  "mark-paid": "update",
  "mark-sent": "update",
  void: "void",
  "write-off": "void",
} as const;

invoices.post("/batch", requirePermission("invoices", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = batchSchema.parse(body);
  const { action, send_confirmation } = parsed;
  if (
    !hasPermission(c.get("user"), "invoices", BATCH_PERMISSION[action]) ||
    (action === "mark-paid" && !maySendConfirmation(c, send_confirmation))
  ) {
    return c.json({ success: false, error: "Forbidden" }, 403);
  }
  const errors: { id: string; reason: string; code?: string; data?: unknown }[] = [];
  const paid: PaymentMade[] = [];
  const sentOrVoided: InvoiceWithItems[] = [];
  let succeeded = 0;

  for (const id of parsed.ids) {
    try {
      refuseInTrash("invoices", id);
      if (parsed.action === "delete") {
        const result = invoiceService.deleteInvoice(id, signedIn(c));
        if (result.success) {
          succeeded++;
        } else {
          errors.push({ id, reason: result.error || "Cannot delete" });
        }
      } else if (parsed.action === "mark-paid") {
        const result = invoiceService.settleInvoice(id);
        if (result) {
          succeeded++;
          paid.push({ invoiceId: id, payment: result.payment, settled: true });
        } else {
          errors.push({ id, reason: "Invoice not found or cannot be marked paid" });
        }
      } else if (parsed.action === "mark-sent") {
        const result = invoiceService.markSent(id, signedIn(c));
        if (result) {
          logInvoiceActivity(c, "sent", result);
          sentOrVoided.push(result);
          succeeded++;
        } else {
          errors.push({ id, reason: "Invoice not found or cannot be marked sent" });
        }
      } else if (parsed.action === "void") {
        const result = invoiceService.voidInvoice(id);
        if (result) {
          logInvoiceActivity(c, "voided", result);
          sentOrVoided.push(result);
          succeeded++;
        } else {
          errors.push({ id, reason: "Invoice not found or already voided" });
        }
      } else if (parsed.action === "write-off") {
        writeOffInvoice(id, { kind: "bad_debt" }, signedIn(c));
        succeeded++;
      }
    } catch (err) {
      errors.push(
        err instanceof HttpError ? batchError(c, id, err) : { id, reason: "Unexpected error" },
      );
    }
  }
  paymentMade(paid, signedIn(c), {
    confirm: send_confirmation,
    origin: publicOrigin(c) || undefined,
  });
  tellWebhooks(action === "void" ? "invoice.voided" : "invoice.sent", sentOrVoided);

  return c.json({ success: true, data: { succeeded, failed: errors.length, errors } });
});

const rateSchema = z.object({ exchange_rate: z.number().positive() });

const missingRatesSchema = rateSchema.extend({
  currency: z.string().trim().length(3),
  date_from: z.iso.date().optional(),
  date_to: z.iso.date().optional(),
});

// One rate for all invoices that count 1:1 in Reports, By currency.
invoices.put("/exchange-rate", requirePermission("invoices", "update"), async (c) => {
  const { currency, exchange_rate, ...period } = missingRatesSchema.parse(
    await c.req.json().catch(() => null),
  );
  const updated = setMissingRates(currency, exchange_rate, period, signedIn(c));
  return c.json({ success: true, data: { updated } });
});

// CSV export — before parameterized routes
type InvoiceRow = Invoice & CustomFieldValues & { customer_name: string };

const invoiceCsvColumns: CsvColumn<InvoiceRow>[] = [
  { header: "Invoice Number", key: "invoice_number" },
  { header: "Customer", key: "customer_name" },
  { header: "Status", key: "status" },
  { header: "Issue Date", key: "issue_date" },
  { header: "Due Date", key: "due_date" },
  { header: "Subtotal", key: "subtotal" },
  { header: "Tax", key: "tax_total" },
  { header: "Discount", key: "discount_amount" },
  { header: "Total", key: "total" },
  { header: "Currency", key: "currency" },
  { header: "Created", key: "created_at" },
  { header: "Disputed Since", key: "disputed_at" },
  {
    header: "Written Off",
    key: "written_off_amount",
    formatter: (amount) => (amount ? String(amount) : ""),
  },
];

invoices.get("/export/csv", requirePermission("invoices", "export"), (c) => {
  const rows = invoiceService.listInvoicesForExport({
    status: c.req.query("status"),
    type: c.req.query("type"),
    customer_id: c.req.query("customer_id"),
    from: c.req.query("from"),
    to: c.req.query("to"),
    search: c.req.query("search"),
    tags: c.req.query("tags"),
    disputed: c.req.query("disputed") === "true",
  });

  const headers = csvHeaders(`invoices-${todayIso()}.csv`);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.body(buildCsv(rows, withFieldColumns(invoiceCsvColumns, "document")));
});

// Credit note routes
invoices.get("/next-cn-number", requirePermission("invoices", "read"), (c) => {
  const number = invoiceService.getNextCreditNoteNumber();
  return c.json({ success: true, data: { number } });
});

// Import invoice history from another app's CSV export, in the same two
// steps as the customer import: preview (headers, samples, a suggested
// mapping) and then import with a mapping, dry run first.
const invoiceImportSchema = z.object({
  csv: z.string().min(1).max(5_000_000),
  mapping: z.record(z.string(), z.enum(INVOICE_IMPORT_FIELDS).or(fieldColumn("document"))),
  dry_run: z.boolean().default(false),
});

invoices.post("/import/preview", requirePermission("invoices", "create"), async (c) => {
  const body = await c.req.parseBody({ all: true });
  const files = [body.csv].flat().filter((f) => f instanceof File);
  if (files.length === 0) {
    return c.json({ success: false, error: "No CSV file provided" }, 400);
  }
  if (files.reduce((size, f) => size + f.size, 0) > 5_000_000) {
    return c.json({ success: false, error: "CSV file too large (max 5MB)" }, 400);
  }
  const { text, csv } = await readCsvUpload(files[0]);
  let parsed = parseCsv(text);
  // Harvest exports its invoices and their line items as two files. They go on
  // as one, which the client sends back in the next step.
  let joined: { csv: string; lines_without_invoice: number } | undefined;
  if (files.length > 1) {
    const both =
      files.length === 2 &&
      joinHarvestFiles(parsed, parseCsv((await readCsvUpload(files[1])).text));
    if (!both) {
      return c.json(
        {
          success: false,
          error: "Two files work only for Harvest: its invoice report and its line items",
        },
        400,
      );
    }
    parsed = both.file;
    joined = { csv: csvText(both.file), lines_without_invoice: both.lines_without_invoice };
  }
  if (parsed.headers.length === 0) {
    return c.json({ success: false, error: "CSV has no header row" }, 400);
  }
  return c.json({
    success: true,
    data: {
      csv,
      ...joined,
      headers: parsed.headers,
      sample_rows: parsed.rows.slice(0, 5),
      total_rows: parsed.rows.length,
      suggested_mapping: suggestInvoiceImportMapping(parsed.headers),
      available_fields: INVOICE_IMPORT_FIELDS,
      custom_fields: importableFields("document"),
    },
  });
});

// The scope for the customers it creates; the permission is checked below.
invoices.post(
  "/import",
  requirePermission("invoices", "create"),
  requireApiScope("customers", "write"),
  async (c) => {
    const body = await c.req.json().catch(() => null);
    // A dry run saves nothing.
    if (body?.dry_run !== true) refuseUploadInDemo();
    const parsed = invoiceImportSchema.parse(body);
    // Customers that don't exist yet are created on the way.
    if (!hasPermission(c.get("user"), "customers", "create")) {
      return c.json(
        { success: false, error: "Importing invoices also needs permission to create customers" },
        403,
      );
    }
    const csv = parseCsv(parsed.csv);
    if (csv.headers.length === 0) {
      return c.json({ success: false, error: "CSV is empty" }, 400);
    }
    const mapped = new Set(Object.values(parsed.mapping));
    const missing = REQUIRED_INVOICE_IMPORT_FIELDS.filter((f) => !mapped.has(f));
    if (missing.length > 0) {
      return c.json(
        {
          success: false,
          error: `Mapping must include ${missing.map((f) => `'${f}'`).join(", ")}`,
        },
        400,
      );
    }

    const plan = planInvoiceImport(csv.headers, csv.rows, parsed.mapping);
    if (parsed.dry_run) {
      return c.json({
        success: true,
        data: {
          dry_run: true,
          would_create: plan.invoices.length,
          new_customers: plan.new_customers,
          skipped_existing: plan.skipped_existing.length,
          written_off: plan.invoices.filter((i) => i.written_off_at).map((i) => i.invoice_number),
          paid_amount_unknown: plan.paid_amount_unknown,
          unknown_statuses: plan.unknown_statuses,
          date_read: plan.date_read,
          errors: plan.errors,
          first_preview: plan.invoices.slice(0, 3).map((i) => ({
            invoice_number: i.invoice_number,
            customer: i.customer_name,
            issue_date: i.issue_date,
            status: i.status,
            total: i.total,
            currency: i.currency,
          })),
        },
      });
    }

    const result = runInvoiceImport(plan);
    logActivity({
      user_id: c.get("userId"),
      user_name: c.get("user")?.username,
      action: "imported",
      resource_type: "invoice",
      resource_id: null,
      metadata: { created: result.created, customers_created: result.customers_created },
    });
    return c.json({
      success: true,
      data: {
        created: result.created,
        customers_created: result.customers_created,
        skipped_existing: plan.skipped_existing.length,
        failed: result.errors.length,
        errors: result.errors,
      },
    });
  },
);

// Import a backup of Crater, InvoiceShelf or Invoice Ninja (the zip their
// Settings > Backup makes). The zip is sent with each step, as the CSV is: the preview runs the
// import and rolls it back, then the import runs it for real. It adds
// customers, products, taxes, quotes, recurring invoices and expenses too,
// so it needs permission to create each of those, and a scoped token the write
// scope of each that has one.
const BACKUP_IMPORT_PERMISSIONS = [
  ["customers", "customers"],
  ["products", "products"],
  ["expenses", "expenses"],
  ["tax_definitions", "tax rates"],
] as const;

const mayImportBackup: MiddlewareHandler = async (c, next) => {
  for (const [resource, label] of BACKUP_IMPORT_PERMISSIONS) {
    if (!hasPermission(c.get("user"), resource, "create")) {
      throw new HttpError(403, `Importing a backup also needs permission to create ${label}`);
    }
  }
  await next();
};

const backupUploadLimit: MiddlewareHandler = (c, next) =>
  uploadLimit(backupImportLimits().zipBytes)(c, next);

const backupUpload = [
  requirePermission("invoices", "create"),
  mayImportBackup,
  requireApiScope("customers", "write"),
  requireApiScope("products", "write"),
  requireApiScope("expenses", "write"),
  requireApiScope("quotes", "write"),
  backupUploadLimit,
] as const;

async function readBackupUpload(c: Context) {
  const form = readMultipart(
    new Uint8Array(await c.req.arrayBuffer()),
    c.req.header("Content-Type"),
  );
  const file = form?.get("backup");
  if (!file || file.fileName === null) {
    throw new HttpError(400, "No backup file provided");
  }
  const { zipBytes } = backupImportLimits();
  if (file.bytes.length === 0) throw new HttpError(400, "The backup file is empty");
  if (file.bytes.length > zipBytes) {
    const mb = Math.floor(zipBytes / 1024 / 1024);
    throw new HttpError(
      413,
      `The backup file is larger than ${mb} MB`,
      undefined,
      "BACKUP_TOO_LARGE",
    );
  }
  const company = form?.get("company_id")?.bytes;
  return {
    bytes: file.bytes,
    companyId: (company && new TextDecoder().decode(company).trim()) || undefined,
  };
}

invoices.post("/import/backup/preview", ...backupUpload, async (c) => {
  const { bytes, companyId } = await readBackupUpload(c);
  return c.json({ success: true, data: previewBackupImport(bytes, companyId) });
});

invoices.post("/import/backup", ...backupUpload, async (c) => {
  refuseUploadInDemo();
  const { bytes, companyId } = await readBackupUpload(c);
  const { refusal_status, ...result } = runBackupImport(bytes, companyId);
  if (result.refusal && result.differences.length === 0) {
    return c.json(
      { success: false, ...result.refusal },
      (refusal_status ?? 409) as ContentfulStatusCode,
    );
  }
  if (!result.imported) {
    throw new HttpError(
      409,
      result.needs_company
        ? "Pick the company to import"
        : "The import does not match the backup, so nothing was imported. Check the preview.",
      undefined,
      "IMPORT_DIFFERS",
    );
  }
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "imported",
    resource_type: "invoice",
    resource_id: null,
    metadata: {
      source: result.source.app,
      version: result.source.version,
      invoices: result.will_create.invoices,
      customers: result.will_create.customers,
      quotes: result.will_create.quotes,
      expenses: result.will_create.expenses,
    },
  });
  return c.json({ success: true, data: result });
});

// Consolidate several draft invoices into one merged draft (grouped per source
// on the PDF). Must be registered before parameterized routes.
const consolidateSchema = z.object({
  customer_id: z.string().min(1),
  invoice_ids: z.array(z.string().min(1)).min(2),
  discount_type: z.enum(["percentage", "amount"]).optional().nullable(),
  discount_value: z.number().min(0).optional(),
});

invoices.post("/consolidate", requirePermission("invoices", "create"), async (c) => {
  const body = await c.req.json();
  const parsed = consolidateSchema.parse(body);
  const invoice = invoiceService.createConsolidated(parsed, signedIn(c));
  const from = { consolidated_from: parsed.invoice_ids };
  logInvoiceActivity(c, "created", invoice, from);
  tellWebhooks("invoice.created", [invoice], from);
  return c.json({ success: true, data: invoice }, 201);
});

// Parameterized routes — after all literal path routes
const invoiceFields = z.object({
  customer_id: z.string().min(1),
  issue_date: isoDay,
  due_date: optionalIsoDay,
  ...serviceDateFields,
  invoice_number: z.string().optional(),
  // A merged draft has the notes of all its drafts.
  notes: z.string().max(10_000).optional().nullable(),
  payment_terms: z.string().max(500).optional().nullable(),
  currency: z.string().max(3).optional(),
  exchange_rate: z.number().positive().optional(),
  discount_type: z.enum(["percentage", "amount"]).optional().nullable(),
  discount_value: z.number().min(0).optional(),
  // Early-payment discount. On update, an omitted field keeps the stored
  // value and null clears it.
  cash_discount_type: z.enum(["percentage", "amount"]).optional().nullable(),
  cash_discount_value: z.number().min(0).optional().nullable(),
  cash_discount_days: z.number().int().min(0).max(3650).optional().nullable(),
  // true: the prices in the body include tax. 0 or 1: what GET returned, with
  // the net prices of its lines.
  prices_include_tax: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
  // What it bills, for a business in France. On update, an omitted field keeps
  // the stored value and null goes back to the one in the settings.
  operation_kind: z.enum(["services", "goods", "both"]).nullish(),
  locale: z.string().max(10).optional().nullable(),
  template_id: z.string().optional().nullable(),
  // Which of the customer's addresses it goes to. On update, an omitted field
  // keeps the stored ones and null goes back to the main address.
  email_to: z
    .string()
    .max(3000)
    .refine(
      (value) => isAddressList(value, MAX_EXTRA_EMAILS + 1),
      `Enter up to ${MAX_EXTRA_EMAILS + 1} email addresses, separated by commas`,
    )
    .nullish(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
  custom_fields: customFieldValues("document"),
  items: z.array(lineSchema).min(1),
});

const invoiceSchema = invoiceFields.superRefine(checkServicePeriod);

const tagListSchema = z.object({
  tags: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
});

invoices.post("/", requirePermission("invoices", "create"), async (c) => {
  const body = await c.req.json();
  const parsed = invoiceSchema.parse(body);
  parsed.currency = currencyFor("invoices", parsed.currency);
  const invoice = invoiceService.createInvoice(parsed);
  logInvoiceActivity(c, "created", invoice);
  tellWebhooks("invoice.created", [invoice]);
  return c.json({ success: true, data: invoice }, 201);
});

// The invoices of a customer that can take a payment, for the combined payment dialog.
invoices.get("/payable", requirePermission("invoices", "read"), (c) => {
  const customerId = c.req.query("customer_id");
  if (!customerId) return c.json({ success: false, error: "customer_id is required" }, 400);
  return c.json({
    success: true,
    data: paymentService.listPayableInvoices(customerId, c.req.query("currency") || undefined),
  });
});

invoices.get("/:id", requirePermission("invoices", "read"), (c) => {
  const invoice = invoiceService.getInvoice(c.req.param("id"));
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found" }, 404);
  }
  return c.json({
    success: true,
    data: {
      ...invoice,
      payment_processing: getProcessingPayment(invoice.id),
      card_fee_refund: cardFeeRefund(invoice),
      ...(invoice.status === "draft" && { missing_fields: missingFields("invoice", invoice.id) }),
    },
  });
});

invoices.put("/:id", requirePermission("invoices", "update"), async (c) => {
  const id = c.req.param("id");
  invoiceService.refuseCreditNote(
    id,
    "A credit note can't be edited. Delete it and create it again from its invoice.",
  );
  const body = await c.req.json();
  const parsed = invoiceSchema.parse(body);
  parsed.currency = currencyFor("invoices", parsed.currency, id);
  const invoice = invoiceService.updateInvoice(id, parsed);
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found or not editable" }, 404);
  }
  logEdit({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    resource_type: "invoice",
    resource_id: invoice.id,
    metadata: { invoice_number: invoice.invoice_number },
  });
  return c.json({ success: true, data: invoice });
});

invoices.put("/:id/exchange-rate", requirePermission("invoices", "update"), async (c) => {
  const { exchange_rate } = rateSchema.parse(await c.req.json().catch(() => null));
  const data = setInvoiceRate(c.req.param("id"), exchange_rate, signedIn(c));
  return c.json({ success: true, data });
});

// Replace the tags on an invoice. Unlike PUT /:id this is allowed on any
// status (a sent/paid invoice's tags stay editable) and is a full replace.
invoices.put("/:id/tags", requirePermission("invoices", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = tagListSchema.parse(body);
  const id = c.req.param("id");
  const exists = getDb()
    .query("SELECT id FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id);
  if (!exists) return c.json({ success: false, error: "Invoice not found" }, 404);
  setItemTags(id, "invoice", parsed.tags);
  return c.json({ success: true, data: { tags: getTagsForItem(id, "invoice") } });
});

invoices.delete("/:id", requirePermission("invoices", "delete"), (c) => {
  const result = invoiceService.deleteInvoice(c.req.param("id"), signedIn(c));
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  return c.json({ success: true });
});

invoices.post("/:id/publish", requirePermission("invoices", "publish"), (c) => {
  const invoice = invoiceService.publishInvoice(c.req.param("id"));
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found or cannot be published" }, 400);
  }
  return c.json({ success: true, data: invoice });
});

invoices.post("/:id/unpublish", requirePermission("invoices", "publish"), (c) => {
  const invoice = invoiceService.unpublishInvoice(c.req.param("id"));
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found or not published" }, 400);
  }
  return c.json({ success: true, data: invoice });
});

invoices.post("/:id/void", requirePermission("invoices", "void"), async (c) => {
  const invoice = invoiceService.voidInvoice(c.req.param("id"));
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found or cannot be voided" }, 400);
  }
  logInvoiceActivity(c, "voided", invoice);
  tellWebhooks("invoice.voided", [invoice]);
  return c.json({ success: true, data: invoice });
});

const writeOffSchema = z.object({
  kind: z.enum(["small_difference", "bad_debt"]),
  // The day it counts from; today when left out.
  date: z.iso.date().optional(),
  note: z.string().trim().max(500).nullish(),
});

invoices.post("/:id/write-off", requirePermission("invoices", "void"), async (c) => {
  const input = writeOffSchema.parse(await c.req.json().catch(() => null));
  const data = writeOffInvoice(c.req.param("id"), input, signedIn(c));
  return c.json({ success: true, data });
});

invoices.delete("/:id/write-off", requirePermission("invoices", "void"), (c) => {
  const data = undoWriteOff(c.req.param("id"), signedIn(c));
  return c.json({ success: true, data });
});

const disputeSchema = z.object({ note: z.string().trim().max(500).nullish() });

invoices.post("/:id/dispute", requirePermission("invoices", "update"), async (c) => {
  const { note } = disputeSchema.parse(await c.req.json().catch(() => ({})));
  const data = disputeInvoice(c.req.param("id"), note ?? null, signedIn(c));
  return c.json({ success: true, data });
});

invoices.delete("/:id/dispute", requirePermission("invoices", "update"), (c) => {
  const data = endDispute(c.req.param("id"), signedIn(c));
  return c.json({ success: true, data });
});

const markPaidSchema = z.object({
  send_confirmation: sendConfirmation,
  // The day the money for a credit note went back to the customer, and how.
  refunded_on: z.iso.date().optional(),
  refund_method: z.enum(["bank_transfer", "cash", "card", "check", "other"]).optional(),
});

invoices.post("/:id/mark-paid", requirePermission("invoices", "update"), async (c) => {
  // The body is optional.
  const body = await c.req.json().catch(() => null);
  const { send_confirmation, refunded_on, refund_method } = markPaidSchema.parse(body ?? {});
  if (!maySendConfirmation(c, send_confirmation)) {
    return c.json({ success: false, error: "Forbidden" }, 403);
  }
  const paid = invoiceService.settleInvoice(c.req.param("id"), refunded_on, refund_method);
  if (!paid) {
    return c.json({ success: false, error: "Invoice not found or cannot be marked paid" }, 404);
  }
  const { invoice, payment } = paid;
  const made = { invoiceId: invoice.id, payment, settled: true };
  const followUp = await followPayment(c, made, send_confirmation);
  return c.json({ success: true, data: invoice, ...followUp });
});

invoices.delete("/:id/refund", requirePermission("invoices", "update"), (c) => {
  const data = invoiceService.undoRefund(c.req.param("id"), signedIn(c));
  return c.json({ success: true, data });
});

invoices.post("/:id/mark-complete", requirePermission("invoices", "update"), (c) => {
  const invoice = invoiceService.markComplete(c.req.param("id"));
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found or cannot be marked complete" }, 404);
  }
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "completed",
    resource_type: "invoice",
    resource_id: invoice.id,
    metadata: { invoice_number: invoice.invoice_number },
  });
  return c.json({ success: true, data: invoice });
});

invoices.post("/:id/mark-sent", requirePermission("invoices", "update"), async (c) => {
  const invoice = invoiceService.markSent(c.req.param("id"), signedIn(c));
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found or cannot be marked sent" }, 404);
  }
  logInvoiceActivity(c, "sent", invoice);
  tellWebhooks("invoice.sent", [invoice]);
  return c.json({ success: true, data: invoice });
});

invoices.post("/:id/duplicate", requirePermission("invoices", "create"), (c) => {
  const id = c.req.param("id");
  invoiceService.refuseCreditNote(
    id,
    "A credit note can't be duplicated. Create a new one from its invoice.",
  );
  const invoice = invoiceService.duplicateInvoice(id);
  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found" }, 404);
  }
  logInvoiceActivity(c, "created", invoice, { duplicated_from: id });
  tellWebhooks("invoice.created", [invoice]);
  return c.json({ success: true, data: invoice }, 201);
});

invoices.post(
  "/:id/duplicate-as-quote",
  requirePermission("invoices", "create"),
  requireApiScope("quotes", "write"),
  (c) => {
    const id = c.req.param("id");
    const result = quoteService.createQuoteFromInvoice(id);
    if (!result.success) {
      return c.json({ success: false, error: result.error }, 400);
    }
    logActivity({
      user_id: c.get("userId"),
      user_name: c.get("user")?.username,
      action: "created",
      resource_type: "quote",
      resource_id: result.data.id,
      metadata: { quote_number: result.data.quote_number, duplicated_from: id },
    });
    return c.json({ success: true, data: result.data }, 201);
  },
);

// Optional body: a partial credit note (chosen lines and quantities) and a reason.
const creditNoteSchema = z.object({
  items: z
    .array(z.object({ item_id: z.string().min(1), quantity: z.number().positive() }))
    .max(500)
    .optional(),
  reason: z.string().max(500).optional(),
});

invoices.post("/:id/credit-note", requirePermission("invoices", "create"), async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = creditNoteSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      { success: false, error: parsed.error.issues[0]?.message ?? "Invalid body" },
      400,
    );
  }
  const result = invoiceService.createCreditNote(c.req.param("id"), parsed.data);
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "create_credit_note",
    resource_type: "invoice",
    resource_id: result.data.id,
    metadata: { invoice_number: result.data.invoice_number },
  });
  return c.json({ success: true, data: result.data }, 201);
});

invoices.get("/:id/credit-notes", requirePermission("invoices", "read"), (c) => {
  const creditNotes = invoiceService.listCreditNotes(c.req.param("id"));
  return c.json({ success: true, data: creditNotes });
});

// The email the send dialog starts from: subject, text and the e-invoice file.
// A POST, since browsers send their Origin (which the link is built from) on
// POSTs but not on same-origin GETs, and it may give the invoice a share token.
invoices.post("/:id/email-draft", requirePermission("invoices", "publish"), (c) => {
  const draft = invoiceEmailDraft(c.req.param("id"), publicOrigin(c) || undefined);
  if (!draft) return c.json({ success: false, error: "Invoice not found" }, 404);
  return c.json({ success: true, data: draft });
});

// Send invoice via email
invoices.post("/:id/send", requirePermission("invoices", "publish"), async (c) => {
  const input = await c.req.json().catch(() => ({}));
  const text = (key: string) => (typeof input[key] === "string" ? input[key] : undefined);
  const cc = readCc(input.cc);
  if ("error" in cc) return c.json({ success: false, error: cc.error }, 400);
  const bcc = readBcc(input.bcc);
  if ("error" in bcc) return c.json({ success: false, error: bcc.error }, 400);
  const attachmentIds = z.array(z.string()).optional().safeParse(input.attachment_ids);
  if (!attachmentIds.success) {
    return c.json({ success: false, error: "attachment_ids must be a list of file ids" }, 400);
  }
  const result = await sendInvoiceEmail(c.req.param("id"), {
    to: text("to"),
    cc: cc.cc,
    bcc: bcc.bcc,
    subject: text("subject"),
    message: text("message"),
    body: text("body"),
    previewNumber: text("preview_number"),
    from: text("from"),
    replyTo: text("reply_to"),
    attachEinvoice: input.attach_einvoice !== false,
    attachPdf: typeof input.attach_pdf === "boolean" ? input.attach_pdf : undefined,
    attachmentIds: attachmentIds.data,
    origin: publicOrigin(c) || undefined,
  });

  if (!result.success) {
    return c.json(
      { success: false, error: result.error, ...(result.code ? { code: result.code } : {}) },
      result.status,
    );
  }
  // Every time it goes out, so that the log has the last one too.
  const id = c.req.param("id");
  const by = signedIn(c);
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action: "sent",
    resource_type: "invoice",
    resource_id: id,
    metadata: { invoice_number: invoiceService.getInvoice(id)?.invoice_number },
  });
  return c.json({ success: true, data: { message: "Invoice sent" } });
});

// Files on an invoice. They can change in every status: a paid invoice may
// still get the delivery note it was missing.
function logAttachment(
  c: Context,
  action: "file_added" | "file_changed" | "file_removed",
  attachment: InvoiceAttachment,
) {
  const id = c.req.param("id") as string;
  const by = signedIn(c);
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action,
    resource_type: "invoice",
    resource_id: id,
    metadata: {
      invoice_number: invoiceService.getInvoice(id)?.invoice_number,
      file: attachment.file_name,
      for_customer: attachment.for_customer,
    },
  });
}

invoices.get("/:id/attachments", requirePermission("invoices", "read"), (c) => {
  const id = c.req.param("id");
  if (!invoiceService.getInvoice(id)) {
    return c.json({ success: false, error: "Invoice not found" }, 404);
  }
  // A recurring invoice takes the files of the invoice it repeats along every time.
  return c.json({ success: true, data: listAttachments(id), recurring: isRepeated(id) });
});

// multipart/form-data with the file in `file`. `for_customer` is on unless it
// is false; anything unclear is refused, since it decides who gets the file.
invoices.post(
  "/:id/attachments",
  requirePermission("invoices", "update"),
  uploadLimit(MAX_UPLOAD_BYTES),
  async (c) => {
    refuseUploadInDemo();
    const id = c.req.param("id");
    if (!invoiceService.getInvoice(id)) {
      return c.json({ success: false, error: "Invoice not found" }, 404);
    }
    const { file, form } = await readUpload(c, "file");
    const forCustomer = z
      .enum(["true", "1", "false", "0"])
      .default("true")
      .parse(form.for_customer);
    if (file.size > MAX_UPLOAD_BYTES) throw fileTooLarge();
    const attachment = addAttachment(
      id,
      { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) },
      {
        forCustomer: forCustomer === "true" || forCustomer === "1",
        createdBy: signedIn(c).name,
      },
    );
    logAttachment(c, "file_added", attachment);
    return c.json({ success: true, data: attachment }, 201);
  },
);

const attachmentChangeSchema = z.object({
  file_name: z.string().trim().min(1).max(255).optional(),
  for_customer: z.boolean().optional(),
});

invoices.patch(
  "/:id/attachments/:attachmentId",
  requirePermission("invoices", "update"),
  async (c) => {
    const change = attachmentChangeSchema.parse(await c.req.json());
    const { id, attachmentId } = c.req.param();
    const attachment = updateAttachment(id, attachmentId, change);
    logAttachment(c, "file_changed", attachment);
    return c.json({ success: true, data: attachment });
  },
);

// Shown in the browser by default; `?download=1` asks it to save the file.
invoices.get("/:id/attachments/:attachmentId", requirePermission("invoices", "read"), (c) => {
  const { id, attachmentId } = c.req.param();
  const file = invoiceService.getInvoice(id) && getAttachmentContent(id, attachmentId);
  if (!file) return c.json({ success: false, error: "File not found" }, 404);
  return uploadResponse(c, file, !!c.req.query("download"));
});

invoices.delete("/:id/attachments/:attachmentId", requirePermission("invoices", "update"), (c) => {
  const { id, attachmentId } = c.req.param();
  logAttachment(c, "file_removed", deleteAttachment(id, attachmentId));
  return c.json({ success: true });
});

// Payment routes
const paymentSchema = z.object({
  amount: z.number().positive(),
  payment_date: isoDay,
  method: z.enum(["bank_transfer", "cash", "card", "check", "credit", "other"]).optional(),
  reference: z.string().max(255).optional(),
  notes: z.string().max(1000).optional(),
  apply_cash_discount: z.boolean().optional(),
  send_confirmation: sendConfirmation,
});

const groupPaymentSchema = z.object({
  payment_date: isoDay,
  method: z.enum(["bank_transfer", "cash", "card", "check", "credit", "other"]).optional(),
  reference: z.string().max(255).optional(),
  notes: z.string().max(1000).optional(),
  allocations: z
    .array(z.object({ invoice_id: z.string().min(1), amount: z.number() }))
    .min(1)
    .max(200),
  send_confirmation: sendConfirmation,
});

// One payment that covers several invoices of one customer.
invoices.post("/group-payments", requirePermission("invoices", "update"), async (c) => {
  const { send_confirmation, ...data } = groupPaymentSchema.parse(await c.req.json());
  if (!maySendConfirmation(c, send_confirmation)) {
    return c.json({ success: false, error: "Forbidden" }, 403);
  }
  for (const { invoice_id } of data.allocations) refuseInTrash("invoices", invoice_id);
  const result = paymentService.recordGroupPayment(data, signedIn(c));
  if (!result.success) return c.json(result, result.code ? 409 : 400);
  // Each row is a payment of its own, so the customer hears about each, and an
  // invoice the payment settled is reported as paid.
  paymentMade(
    result.data.payments.map((payment) => ({
      invoiceId: payment.invoice_id,
      payment,
      settled: result.data.settled.includes(payment.invoice_id),
    })),
    signedIn(c),
    { confirm: send_confirmation, origin: publicOrigin(c) || undefined },
  );
  return c.json({ success: true, data: result.data }, 201);
});

invoices.post("/:id/payments", requirePermission("invoices", "update"), async (c) => {
  const body = await c.req.json();
  const { send_confirmation, ...data } = paymentSchema.parse(body);
  if (!maySendConfirmation(c, send_confirmation)) {
    return c.json({ success: false, error: "Forbidden" }, 403);
  }
  const invoiceId = c.req.param("id");
  const result = paymentService.recordPayment(invoiceId, data);
  if (!result.success) return c.json(result, result.code ? 409 : 400);
  const invoice = invoiceService.getInvoice(invoiceId)!;
  paymentService.logPayment("payment_recorded", invoice, result.data, 1, signedIn(c));
  const made = { invoiceId, payment: result.data, settled: result.settled };
  const followUp = await followPayment(c, made, send_confirmation);
  return c.json({ success: true, data: result.data, ...followUp }, 201);
});

invoices.get("/:id/payments", requirePermission("invoices", "read"), (c) => {
  const id = c.req.param("id");
  const confirmations = listConfirmations(id);
  const payments = paymentService
    .listPaymentsWithGroup(id)
    .map((payment) => ({ ...payment, confirmation: confirmations.get(payment.id) ?? null }));
  return c.json({ success: true, data: payments });
});

// Emails the customer that the payment arrived, later or once more.
invoices.post(
  "/:id/payments/:paymentId/send-confirmation",
  requirePermission("invoices", "publish"),
  async (c) => {
    const paymentId = c.req.param("paymentId");
    if (!paymentService.listPayments(c.req.param("id")).some((p) => p.id === paymentId)) {
      return c.json({ success: false, error: "Payment not found" }, 404);
    }
    const origin = publicOrigin(c) || undefined;
    const result = await sendPaymentConfirmation(paymentId, { asked: true, origin });
    if (!result.success) return c.json({ success: false, error: result.error }, result.status);
    return c.json({ success: true, data: { message: "Confirmation sent" } });
  },
);

invoices.delete("/:id/payments/:paymentId", requirePermission("invoices", "update"), (c) => {
  const result = paymentService.deletePayment(c.req.param("id"), c.req.param("paymentId"));
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 404);
  }
  for (const payment of result.deleted) {
    const invoice = getDb()
      .query("SELECT invoice_number, currency FROM invoices WHERE id = ?")
      .get(payment.invoice_id) as { invoice_number: string; currency: string };
    paymentService.logPayment(
      "payment_deleted",
      invoice,
      payment,
      result.deleted.length,
      signedIn(c),
    );
  }
  return c.json({ success: true });
});

invoices.get("/:id/reminders", requirePermission("invoices", "read"), (c) => {
  const log = getReminderLog(c.req.param("id"));
  return c.json({ success: true, data: log });
});

invoices.post("/:id/restore", requirePermission("invoices", "delete"), (c) => {
  const result = invoiceService.restoreInvoice(c.req.param("id"), signedIn(c));
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  return c.json({ success: true });
});

invoices.delete("/:id/permanent", requirePermission("invoices", "delete"), (c) => {
  const result = invoiceService.permanentlyDeleteInvoice(c.req.param("id"), signedIn(c));
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  return c.json({ success: true });
});

invoices.get("/:id/preview", requirePermission("invoices", "read"), async (c) => {
  const { renderInvoiceHtml } = await import("../services/pdf.service");
  const id = c.req.param("id");
  const html = renderInvoiceHtml(id);
  if (!html) {
    return c.json({ success: false, error: "Invoice not found" }, 404);
  }
  c.header("Content-Security-Policy", `${RENDERED_DOCUMENT_CSP};`);
  return c.html(html);
});

// The invoice as a PDF, printed by the PDF renderer (501 without one: print the preview instead).
invoices.get("/:id/pdf", requirePermission("invoices", "read"), async (c) => {
  const { renderInvoiceHtml } = await import("../services/pdf.service");
  const { documentPdfFileName, documentPdfResponse } = await import("../services/html-pdf.service");
  const invoice = invoiceService.getInvoice(c.req.param("id"));
  const html = invoice ? renderInvoiceHtml(invoice.id) : null;
  if (!invoice || !html) return c.json({ success: false, error: "Invoice not found" }, 404);
  return documentPdfResponse(html, documentPdfFileName(invoice.invoice_number));
});

// XML export endpoints
invoices.get("/xml-profiles", requirePermission("invoices", "read"), (c) => {
  return c.json({ success: true, data: listProfiles() });
});

invoices.get("/:id/xml/:profileId", requirePermission("invoices", "read"), (c) => {
  const { id, profileId } = c.req.param();
  const profile = getProfile(profileId);
  if (!profile) return c.json({ success: false, error: "XML profile not found" }, 400);

  try {
    const data = buildXmlInvoiceData(id);
    const refused = refusalIssue(data, profileId);
    if (refused) {
      return c.json({ success: false, error: refused.message, code: refused.code }, 422);
    }
    const xml = profile.generateXml(data);
    c.header("Content-Type", profile.getMimeType());
    c.header(
      "Content-Disposition",
      contentDisposition("attachment", `${data.invoice_number}-${profileId}.xml`),
    );
    return c.body(xml);
  } catch (err: any) {
    return c.json({ success: false, error: err.message }, 404);
  }
});

// The messages with the customer (staff side). The customer's side, the portal,
// is in public.ts. `notice` says whether they get an email about the next one.
invoices.get("/:id/comments", requirePermission("invoices", "read"), async (c) => {
  const invoice = invoiceService.getInvoice(c.req.param("id"));
  if (!invoice) return c.json({ success: false, error: "Invoice not found" }, 404);
  return c.json({
    success: true,
    data: listMessages(invoice.id),
    notice: await messageNotice(invoice),
  });
});

// E-invoice emission (XRechnung / ZUGFeRD). Emit stores the generated XML
// (and the ZUGFeRD hybrid PDF) in einvoice_documents for later download,
// email delivery and archival.
invoices.post("/:id/einvoice/emit", requirePermission("invoices", "publish"), async (c) => {
  const id = c.req.param("id");
  const exists = getDb()
    .query("SELECT id, invoice_number FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { id: string; invoice_number: string } | null;
  if (!exists) return c.json({ success: false, error: "Invoice not found" }, 404);
  // A draft still has a placeholder number; the e-invoice needs the real one.
  if (isDraftNumber(exists.invoice_number)) {
    return c.json(
      {
        success: false,
        error: "Mark the invoice as sent (or send it) first, so it has its final number.",
      },
      400,
    );
  }

  try {
    // The PDF stays out of the answer: as JSON its bytes take over ten times
    // their size, and one a renderer printed can be many MB. Clients download
    // it from /einvoices/:recordId/pdf.
    const { pdf: _pdf, ...result } = await emitEinvoice(id);
    logActivity({
      user_id: c.get("userId"),
      user_name: c.get("user")?.username,
      action: "create",
      resource_type: "einvoice",
      resource_id: id,
      metadata: { invoice_number: exists.invoice_number, format: result.format },
    });
    return c.json({ success: true, data: result });
  } catch (err: any) {
    if (err instanceof EinvoiceRefusedError) {
      return c.json(
        { success: false, error: err.message, code: err.issue.code, issues: [err.issue] },
        422,
      );
    }
    return c.json({ success: false, error: err.message }, 400);
  }
});

// What the e-invoice would be missing, without creating one, and which file an
// email would attach. The send dialog uses it to warn before an e-invoice with
// errors goes out and to name the file.
invoices.get("/:id/einvoice/check", requirePermission("invoices", "read"), (c) => {
  const id = c.req.param("id");
  const exists = getDb()
    .query("SELECT id FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id);
  if (!exists) return c.json({ success: false, error: "Invoice not found" }, 404);
  try {
    return c.json({ success: true, data: checkEinvoice(id) });
  } catch (err: any) {
    return c.json({ success: false, error: err.message }, 400);
  }
});

invoices.get("/:id/einvoices", requirePermission("invoices", "read"), (c) => {
  const id = c.req.param("id");
  const exists = getDb().query("SELECT id FROM invoices WHERE id = ?").get(id);
  if (!exists) return c.json({ success: false, error: "Invoice not found" }, 404);
  return c.json({ success: true, data: listEinvoiceRecords(id) });
});

invoices.get("/:id/einvoices/:recordId/xml", requirePermission("invoices", "read"), (c) => {
  const { recordId } = c.req.param();
  const xml = getEinvoiceXml(recordId);
  if (!xml) return c.json({ success: false, error: "E-invoice not found" }, 404);
  c.header("Content-Type", "application/xml; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="einvoice-${recordId}.xml"`);
  return c.body(xml);
});

invoices.get("/:id/einvoices/:recordId/pdf", requirePermission("invoices", "read"), (c) => {
  const { recordId } = c.req.param();
  const pdf = getEinvoicePdf(recordId);
  if (!pdf) return c.json({ success: false, error: "E-invoice PDF not found" }, 404);
  c.header("Content-Type", "application/pdf");
  c.header("Content-Disposition", `attachment; filename="einvoice-${recordId}.pdf"`);
  return c.body(new Uint8Array(pdf));
});

invoices.delete("/:id/einvoices/:recordId", requirePermission("invoices", "delete"), (c) => {
  const { recordId } = c.req.param();
  if (!deleteEinvoiceRecord(recordId)) {
    return c.json({ success: false, error: "E-invoice not found" }, 404);
  }
  return c.json({ success: true });
});

invoices.post("/:id/comments", requirePermission("invoices", "update"), async (c) => {
  const invoice = invoiceService.getInvoice(c.req.param("id"));
  if (!invoice) return c.json({ success: false, error: "Invoice not found" }, 404);

  const body = (await c.req.json()) as { body?: string };
  const text = (body.body ?? "").trim();
  if (!text) return c.json({ success: false, error: "Comment body required" }, 400);
  if (text.length > MAX_MESSAGE_LENGTH) {
    return c.json({ success: false, error: "Comment too long" }, 400);
  }

  // The link in the email carries the portal credential, so its host is never the request's alone.
  const message = await writeToCustomer(invoice, signedIn(c), text, publicOrigin(c));
  return c.json({ success: true, data: message }, 201);
});

export { invoices };
