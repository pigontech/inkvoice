import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { getDb } from "../database/connection";
import { requireApiScope } from "../middleware/api-token-scope";
import { requirePermission } from "../middleware/auth";
import { notInTrash } from "../middleware/not-in-trash";
import { mayHaveQuoteLink } from "../middleware/public-links";
import { logActivity, logEdit } from "../services/activity.service";
import { customFieldValues } from "../services/custom-fields.service";
import { isEmailConfigured, sendEmail } from "../services/email.service";
import { plainTextEmailHtml } from "../services/email-templates";
import { isPdfRendererConfigured } from "../services/html-pdf.service";
import type { PaidBy } from "../services/invoice-paid";
import { bccForSend, oneLine } from "../services/invoice-send.service";
import * as quoteService from "../services/quote.service";
import { quoteAnswered } from "../services/quote-answer.service";
import { needsChoice } from "../services/quote-options";
import { listQuoteReminders } from "../services/quote-reminder.service";
import {
  linkToken,
  quoteEmail,
  quoteEmailDraft,
  quotePdfAttachment,
  quotePublicUrl,
} from "../services/quote-send.service";
import { getTagsForItem, setItemTags } from "../services/tag.service";
import type { QuoteKind } from "../types/quote";
import { currencyFor } from "../utils/currency-code";
import { readBcc, readCc } from "../utils/email-address";
import { RENDERED_DOCUMENT_CSP } from "../utils/html";
import { isoDay, optionalIsoDay } from "../utils/iso-date";
import { lineSchema } from "../utils/line-schema";
import { logger } from "../utils/logger";
import { publicOrigin } from "../utils/public-origin";
import { checkServicePeriod, serviceDateFields } from "../utils/service-period";

const quotes = new Hono();
quotes.use("/:id/*", notInTrash("quotes"));

const signedIn = (c: Context): PaidBy => ({ id: c.get("userId"), name: c.get("user")?.username });

/** What the activity log says about a pro forma invoice; without it, it is a quote. */
const kindOf = ({ kind }: { kind?: QuoteKind }) => (kind === "proforma" ? { kind } : {});

/** Records a quote event with the acting user, mirroring the invoice routes. */
function logQuoteActivity(
  c: Context,
  action: string,
  quote: { id: string; quote_number?: string | null; kind?: QuoteKind },
  extraMetadata?: Record<string, unknown>,
) {
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action,
    resource_type: "quote",
    resource_id: quote.id,
    metadata: {
      ...(quote.quote_number ? { quote_number: quote.quote_number } : {}),
      ...kindOf(quote),
      ...extraMetadata,
    },
  });
}

const kindSchema = z.enum(["quote", "proforma"]);

quotes.get("/", requirePermission("invoices", "read"), (c) => {
  const kind = c.req.query("kind");
  const status = c.req.query("status");
  const customer_id = c.req.query("customer_id");
  const from = c.req.query("from");
  const to = c.req.query("to");
  const search = c.req.query("search");
  const tags = c.req.query("tags");
  const updated_since = c.req.query("updated_since");
  const page = Math.max(1, parseInt(c.req.query("page") || "1", 10) || 1);
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "20", 10) || 20), 100);

  const data = quoteService.listQuotes({
    kind,
    status,
    customer_id,
    from,
    to,
    search,
    tags,
    updated_since,
    page,
    limit,
  });
  if (!mayHaveQuoteLink(c)) for (const quote of data.items) quote.share_token = null;
  return c.json({ success: true, data });
});

quotes.get("/counts", requirePermission("invoices", "read"), (c) => {
  const data = quoteService.countQuotes({
    kind: c.req.query("kind"),
    customer_id: c.req.query("customer_id"),
    from: c.req.query("from"),
    to: c.req.query("to"),
    search: c.req.query("search"),
    tags: c.req.query("tags"),
  });
  return c.json({ success: true, data });
});

quotes.get("/next-number", requirePermission("invoices", "read"), (c) => {
  const kind = kindSchema.optional().parse(c.req.query("kind"));
  const number = quoteService.getNextNumber(c.req.query("customer_id"), kind);
  return c.json({ success: true, data: { number } });
});

// Parameterized routes — after all literal path routes
const quoteSchema = z
  .object({
    kind: kindSchema.optional(),
    customer_id: z.string().min(1),
    issue_date: isoDay,
    valid_until: optionalIsoDay,
    ...serviceDateFields,
    // Left out or empty: a new quote takes the next number, an edit keeps its own.
    quote_number: z.string().trim().max(50).optional(),
    // As long as on an invoice, which a quote can be made from.
    notes: z.string().max(10_000).optional().nullable(),
    currency: z.string().max(3).optional(),
    discount_type: z.enum(["percentage", "amount"]).optional().nullable(),
    discount_value: z.number().min(0).optional(),
    // true: the prices in the body include tax. 0 or 1: what GET returned, with
    // the net prices of its lines.
    prices_include_tax: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
    locale: z.string().max(10).optional().nullable(),
    template_id: z.string().optional().nullable(),
    tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
    custom_fields: customFieldValues("document"),
    items: z.array(lineSchema).min(1),
  })
  .superRefine(checkServicePeriod);

const tagListSchema = z.object({
  tags: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
});

quotes.post("/", requirePermission("invoices", "create"), async (c) => {
  const body = await c.req.json();
  const parsed = quoteSchema.parse(body);
  parsed.currency = currencyFor("quotes", parsed.currency);
  const quote = quoteService.createQuote(parsed);
  logQuoteActivity(c, "created", quote);
  return c.json({ success: true, data: quote }, 201);
});

quotes.get("/:id", requirePermission("invoices", "read"), (c) => {
  const quote = quoteService.getQuote(c.req.param("id"));
  if (!quote) {
    return c.json({ success: false, error: "Quote not found" }, 404);
  }
  if (!mayHaveQuoteLink(c)) quote.share_token = null;
  return c.json({ success: true, data: quote });
});

quotes.put("/:id", requirePermission("invoices", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = quoteSchema.parse(body);
  parsed.currency = currencyFor("quotes", parsed.currency, c.req.param("id"));
  const quote = quoteService.updateQuote(c.req.param("id"), parsed);
  if (!quote) {
    return c.json({ success: false, error: "Quote not found or not editable" }, 404);
  }
  logEdit({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    resource_type: "quote",
    resource_id: quote.id,
    metadata: { quote_number: quote.quote_number, ...kindOf(quote) },
  });
  return c.json({ success: true, data: quote });
});

// Tags are labels, not content, so they can change in any status.
quotes.put("/:id/tags", requirePermission("invoices", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = tagListSchema.parse(body);
  const id = c.req.param("id");
  const exists = getDb().query("SELECT id FROM quotes WHERE id = ? AND deleted_at IS NULL").get(id);
  if (!exists) return c.json({ success: false, error: "Quote not found" }, 404);
  setItemTags(id, "quote", parsed.tags);
  return c.json({ success: true, data: { tags: getTagsForItem(id, "quote") } });
});

quotes.delete("/:id", requirePermission("invoices", "delete"), (c) => {
  const id = c.req.param("id");
  const quote = quoteService.getQuote(id);
  const result = quoteService.deleteQuote(id);
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  if (quote) logQuoteActivity(c, "deleted", quote);
  return c.json({ success: true });
});

quotes.post("/:id/publish", requirePermission("invoices", "publish"), (c) => {
  const quote = quoteService.publishQuote(c.req.param("id"));
  if (!quote) {
    return c.json({ success: false, error: "Quote not found or cannot be published" }, 400);
  }
  logQuoteActivity(c, "published", quote);
  return c.json({ success: true, data: quote });
});

// The email the send dialog starts from: subject and text. A POST for the
// same reasons as the invoice one: the browser's Origin, and a share token.
quotes.post("/:id/email-draft", requirePermission("invoices", "publish"), (c) => {
  const draft = quoteEmailDraft(c.req.param("id"), publicOrigin(c) || undefined);
  if (!draft) return c.json({ success: false, error: "Quote not found" }, 404);
  return c.json({ success: true, data: draft });
});

quotes.post("/:id/send", requirePermission("invoices", "publish"), async (c) => {
  const quote = quoteService.getQuote(c.req.param("id"));
  if (!quote) return c.json({ success: false, error: "Quote not found" }, 404);

  const input = await c.req.json().catch(() => ({}));
  const text = (key: string) =>
    typeof input[key] === "string" && input[key].trim() ? (input[key].trim() as string) : "";
  const cc = readCc(input.cc);
  if ("error" in cc) return c.json({ success: false, error: cc.error }, 400);
  const bcc = readBcc(input.bcc);
  if ("error" in bcc) return c.json({ success: false, error: bcc.error }, 400);
  const customerEmail = text("to") || quote.customer?.email;
  const emailConfigured = await isEmailConfigured();

  if (customerEmail && !emailConfigured) {
    return c.json({ success: false, error: "Email is not configured" }, 400);
  }

  // Auto-publish if not published
  if (!quote.is_published) quoteService.publishQuote(quote.id);

  // Mark as sent
  quoteService.sendQuote(quote.id);

  if (customerEmail && emailConfigured) {
    // Read again: publishing may just have given the quote its share token.
    const current = quoteService.getQuote(quote.id) ?? quote;
    const publicUrl = quotePublicUrl(linkToken(current), publicOrigin(c) || undefined);
    const email = quoteEmail(current, publicUrl, text("message") || undefined);
    const body = text("body");

    // The quote as a PDF, when a renderer is set up. Asked for with
    // attach_pdf: true, a failure stops the send; otherwise it only drops it.
    const attachments: Awaited<ReturnType<typeof quotePdfAttachment>>[] = [];
    const askedForPdf = typeof input.attach_pdf === "boolean" ? input.attach_pdf : undefined;
    if (askedForPdf !== false && isPdfRendererConfigured()) {
      try {
        attachments.push(await quotePdfAttachment(current));
      } catch (err) {
        logger.warn({ err, quoteId: current.id }, "The quote PDF could not be made");
        if (askedForPdf) {
          return c.json(
            { success: false, error: "The quote PDF could not be made", code: "PDF_RENDER_FAILED" },
            502,
          );
        }
      }
    }

    const result = await sendEmail({
      to: customerEmail,
      cc: cc.cc,
      bcc: bccForSend(bcc.bcc),
      subject: oneLine(text("subject")) || email.subject,
      html: body ? plainTextEmailHtml(body, email.lang) : email.html,
      text: body || email.text,
      from: text("from") || undefined,
      replyTo: text("reply_to") || undefined,
      attachments,
    });

    if (!result.success) {
      const msg = result.error || "Email could not be delivered";
      const status =
        msg === "SMTP is not configured"
          ? 400
          : msg.toLowerCase().includes("recipient") || msg.toLowerCase().includes("address")
            ? 400
            : 502;
      return c.json({ success: false, error: msg }, status);
    }
    quoteService.recordQuoteSent(quote.id, [customerEmail, ...cc.cc]);
  } else {
    quoteService.recordQuoteSent(quote.id);
  }

  const updated = quoteService.getQuote(c.req.param("id"));
  if (updated) logQuoteActivity(c, "sent", updated);
  return c.json({ success: true, data: updated });
});

const CHOICE_NEEDED = {
  success: false,
  error:
    "This quote has optional lines. Accept it in the browser, where you can say which ones the customer takes.",
  code: "QUOTE_CHOICE_NEEDED",
};

// The options the customer chose, when the business accepts in their name.
const acceptSchema = z.object({ option_ids: z.array(z.string().max(64)).max(500).optional() });

quotes.post("/:id/accept", requirePermission("invoices", "update"), async (c) => {
  const choice = acceptSchema.parse(await c.req.json().catch(() => ({})));
  // The choice can't be changed later, so an app that knows no options must not leave them all out.
  if (!choice.option_ids && needsChoice(quoteService.getQuote(c.req.param("id")))) {
    return c.json(CHOICE_NEEDED, 400);
  }
  const quote = quoteService.acceptQuote(c.req.param("id"), choice);
  if (!quote) {
    return c.json({ success: false, error: "Quote not found or cannot be accepted" }, 400);
  }
  quoteAnswered(quote, signedIn(c));
  return c.json({ success: true, data: quote });
});

quotes.post("/:id/reject", requirePermission("invoices", "update"), (c) => {
  const quote = quoteService.rejectQuote(c.req.param("id"));
  if (!quote) {
    return c.json({ success: false, error: "Quote not found or cannot be rejected" }, 400);
  }
  quoteAnswered(quote, signedIn(c));
  return c.json({ success: true, data: quote });
});

const duplicateSchema = z.object({ kind: z.literal("proforma").optional() });

// A copy, or with {"kind": "proforma"} a pro forma invoice for a quote.
quotes.post("/:id/duplicate", requirePermission("invoices", "create"), async (c) => {
  const id = c.req.param("id");
  const { kind } = duplicateSchema.parse(await c.req.json().catch(() => ({})));
  const source = quoteService.getQuote(id);
  if (source && kind && source.kind !== kind) {
    const result = quoteService.createProformaFromQuote(id);
    if (!result.success) return c.json({ success: false, error: result.error }, 400);
    logQuoteActivity(c, "created", result.data, { from_quote: source.quote_number });
    return c.json({ success: true, data: result.data }, 201);
  }
  const quote = quoteService.duplicateQuote(id);
  if (!quote) {
    return c.json({ success: false, error: "Quote not found" }, 404);
  }
  logQuoteActivity(c, "created", quote, { duplicated_from: id });
  return c.json({ success: true, data: quote }, 201);
});

quotes.get("/:id/preview", requirePermission("invoices", "read"), async (c) => {
  const { renderQuoteHtml } = await import("../services/pdf.service");
  const id = c.req.param("id");
  // The QR code on it is the same link.
  const html = renderQuoteHtml(id, undefined, { withoutLink: !mayHaveQuoteLink(c) });
  if (!html) {
    return c.json({ success: false, error: "Quote not found" }, 404);
  }
  c.header("Content-Security-Policy", `${RENDERED_DOCUMENT_CSP};`);
  return c.html(html);
});

// The quote as a PDF, printed by the PDF renderer (501 without one: print the preview instead).
quotes.get("/:id/pdf", requirePermission("invoices", "read"), async (c) => {
  const { renderQuoteHtml } = await import("../services/pdf.service");
  const { documentPdfFileName, documentPdfResponse } = await import("../services/html-pdf.service");
  const quote = quoteService.getQuote(c.req.param("id"));
  const html = quote
    ? renderQuoteHtml(quote.id, undefined, { withoutLink: !mayHaveQuoteLink(c) })
    : null;
  if (!quote || !html) return c.json({ success: false, error: "Quote not found" }, 404);
  return documentPdfResponse(html, documentPdfFileName(quote.quote_number));
});

// The path only proves a token's scope for quotes, and this makes an invoice.
quotes.post(
  "/:id/convert",
  requirePermission("invoices", "create"),
  requireApiScope("invoices", "write"),
  (c) => {
    const id = c.req.param("id");
    const result = quoteService.convertToInvoice(id);
    if (!result.success) {
      return c.json({ success: false, error: result.error }, 400);
    }
    logQuoteActivity(c, "converted", result.data.quote);
    return c.json({ success: true, data: result.data }, 201);
  },
);

quotes.get("/:id/reminders", requirePermission("invoices", "read"), (c) => {
  return c.json({ success: true, data: listQuoteReminders(c.req.param("id")) });
});

const instalmentSchema = z.object({
  value: z.number().positive(),
  unit: z.enum(["percent", "amount"]),
  due_offset_days: z.number().int().min(0),
  label: z.string().max(255).optional(),
});

// The invoices made of the quote, with their numbers, amounts and status.
quotes.get(
  "/:id/instalments",
  requirePermission("invoices", "read"),
  requireApiScope("invoices", "read"),
  (c) => {
    const rows = quoteService.listQuoteInstalments(c.req.param("id"));
    return c.json({ success: true, data: rows });
  },
);

quotes.post(
  "/:id/convert-invoices",
  requirePermission("invoices", "create"),
  requireApiScope("invoices", "write"),
  async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json();
    const parsed = z.array(instalmentSchema).min(1).parse(body);
    const result = quoteService.convertQuoteToInvoices(id, parsed);
    if (!result.success) {
      return c.json({ success: false, error: result.error }, 400);
    }
    const quote = quoteService.getQuote(id);
    logQuoteActivity(
      c,
      "converted",
      { id, quote_number: quote?.quote_number },
      { instalments: result.data.invoices.length },
    );
    return c.json({ success: true, data: result.data }, 201);
  },
);

export { quotes };
