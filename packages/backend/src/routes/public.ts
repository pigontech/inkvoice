import { type Context, Hono } from "hono";
import { z } from "zod";
import { getDb } from "../database/connection";
import { bucketRateLimiter } from "../middleware/rate-limiter";
import { backupImportLimits } from "../services/backup-import.service";
import { cardFeeNotice } from "../services/card-fee.service";
import {
  confirmCardPayment,
  dueOnline,
  finishCardPayment,
  prepareCardPayment,
} from "../services/card-payment.service";
import { withoutCustomFields } from "../services/custom-fields.service";
import { deleteMethod, listMethodsForCustomer } from "../services/customer-payment-method.service";
import { toPay } from "../services/discount-offer";
import { documentLocale } from "../services/document-words";
import { refusalIssue } from "../services/einvoice-validator.service";
import {
  documentPdfFileName,
  documentPdfResponse,
  isPdfRendererConfigured,
} from "../services/html-pdf.service";
import * as invoiceService from "../services/invoice.service";
import { getAttachmentContent, listCustomerFiles } from "../services/invoice-attachment.service";
import {
  listMessagesForCustomer,
  MAX_MESSAGE_LENGTH,
  writeToBusiness,
} from "../services/invoice-message.service";
import { BY_CLIENT } from "../services/invoice-paid";
import { notifyInvoiceViewed } from "../services/invoice-view.service";
import { creditedAmount, LIVE_CREDIT_NOTE, OPEN_AMOUNT } from "../services/open-amount";
import { listCardFeesPaid } from "../services/payment.service";
import {
  getGateway,
  isGatewayEnabled,
  listEnabledGatewayMeta,
} from "../services/payment-gateways/registry";
import { stripeGateway } from "../services/payment-gateways/stripe.gateway";
import { getProcessingPayment } from "../services/payment-processing.service";
import { portalCustomer, portalLink, portalQuotes } from "../services/portal.service";
import { documentsOf, downloadPeriods, YEAR_MAX, zipOf } from "../services/portal-download.service";
import * as quoteService from "../services/quote.service";
import { quoteAnswered } from "../services/quote-answer.service";
import {
  isChoiceOf,
  isOpenQuote,
  type QuoteChoice,
  quoteOptions,
  quoteVersion,
  withChoice,
} from "../services/quote-options";
import {
  BUILT_IN_PALETTE,
  getAllSettings,
  getDefaultPalette,
  getSetting,
  type Palette,
} from "../services/settings.service";
import {
  checkoutPaymentMethodTypes,
  finishCheckout,
  isStripeConfigured,
} from "../services/stripe.service";
import type { InvoiceStatus, InvoiceWithItems } from "../types/invoice";
import type { QuoteWithItems } from "../types/quote";
import { companyAddressText } from "../utils/company-details";
import { contentDisposition } from "../utils/content-disposition";
import { amountLocale } from "../utils/currency";
import { DEMO_ADMIN_PASS, DEMO_ADMIN_USER, getEnv } from "../utils/env";
import { RENDERED_DOCUMENT_CSP } from "../utils/html";
import { HttpError } from "../utils/http-error";
import { statusForCustomer } from "../utils/invoice-status";
import { keepOpen } from "../utils/keep-open";
import { logger } from "../utils/logger";
import { publicOrigin } from "../utils/public-origin";
import { uploadResponse } from "../utils/uploaded-file";
import { isLikelyBot } from "../utils/user-agent";
import { APP_VERSION } from "../utils/version";
import { buildXmlInvoiceData } from "../xml/build-data";
import { getProfile } from "../xml/profile-registry";
import { passwordResetAvailable } from "./auth";

const publicRoutes = new Hono();

// Bumped when the mobile app needs to know the API changed shape. Level 1 is
// the first contract the app is written against (server info, device sessions).
export const API_LEVEL = 1;

// Extension point: a deployment can merge extra fields into the public config
// (e.g. its OAuth providers or workspace info). It receives the default data
// object and returns the extended one. Mirrors setResetUrlBuilder and
// setHealthChecks.
type PublicConfigExtender = (data: Record<string, unknown>) => Record<string, unknown>;

let publicConfigExtender: PublicConfigExtender | null = null;

export function setPublicConfigExtender(fn: PublicConfigExtender | null): void {
  publicConfigExtender = fn;
}

// The palette is the one field of the public config read from the database,
// and it is only cosmetic. Where no settings table answers the request (the
// shared sign-in host of a multi-tenant deployment), report the built-in look
// instead of failing the whole config.
function publicDefaultPalette(): Palette {
  try {
    return getDefaultPalette();
  } catch {
    return BUILT_IN_PALETTE;
  }
}

// The date and number formats Settings sets, so the app writes dates and
// amounts the way documents do for every role (Settings itself is admin
// only). Where no settings table answers, as for the palette, there are none.
function publicDisplayFormats(): { date_format: string | null; number_format: string | null } {
  try {
    return { date_format: getSetting("date_format"), number_format: getSetting("number_format") };
  } catch {
    return { date_format: null, number_format: null };
  }
}

// What an unauthenticated visitor is allowed to know about this instance.
// Everything here answers before auth, so it is permanently public — keep the
// payload minimal.
publicRoutes.get("/config", async (c) => {
  const env = getEnv();

  // Only ever publish the well-known demo pair. Someone who turns DEMO_MODE on
  // for its other features (sample data, periodic reset) on a box with real
  // credentials must not have those credentials handed out here, so this fails
  // closed rather than echoing whatever ADMIN_PASS happens to be.
  const isThrowawayAdmin = env.ADMIN_USER === DEMO_ADMIN_USER && env.ADMIN_PASS === DEMO_ADMIN_PASS;

  const data: Record<string, unknown> = {
    demo_mode: env.DEMO_MODE,
    demo_credentials:
      env.DEMO_MODE && isThrowawayAdmin
        ? { username: DEMO_ADMIN_USER, password: DEMO_ADMIN_PASS }
        : null,
    oidc_enabled: env.OIDC_ENABLED,
    oidc_provider_name: env.OIDC_PROVIDER_NAME || null,
    // The install-wide color theme, so the pages shown before sign-in (login,
    // customer portal, shared invoices and quotes) already wear it.
    default_palette: publicDefaultPalette(),
    display_formats: publicDisplayFormats(),
    // What a client (the mobile app) needs before it can sign in.
    server: { version: APP_VERSION, api_level: API_LEVEL },
    auth: {
      password: true,
      // A "Forgot password?" link only helps when the reset email can go out.
      password_reset: await passwordResetAvailable(),
      device_sessions: true,
      // A password sign-in can answer 403 TWO_FACTOR_REQUIRED.
      two_factor: true,
      oidc: {
        enabled: env.OIDC_ENABLED,
        label: env.OIDC_PROVIDER_NAME || null,
        // The browser SSO handoff for the app is not implemented yet.
        mobile: false,
      },
      oauth: [],
    },
    features: {
      push: false,
      // Files on invoices: /api/v1/invoices/:id/attachments.
      attachments: true,
      idempotency: false,
      // POST/GET/DELETE /api/v1/expenses/:id/receipt
      receipt_upload: true,
      // Partly paid invoices can be published and stay reachable by share link.
      partial_share_links: true,
      // Invoice and quote emails can attach a PDF (attach_pdf on the send routes).
      pdf_attachments: isPdfRendererConfigured(),
      // GET .../pdf on invoices, quotes, statements and share links returns a PDF.
      pdf_download: isPdfRendererConfigured(),
      // Tax definitions can combine taxes (components); lines with one carry
      // every part in `taxes`, and documents list each tax in `tax_summary`.
      combined_taxes: true,
      tax_per_rate: true,
      // POST /api/v1/invoices/import/backup reads backups of Crater,
      // InvoiceShelf and Invoice Ninja. The import dialog offers them only while this is true, so a
      // deployment that turns the routes off says false here.
      backup_import: true,
    },
    // The largest files this server takes, for the app to check before it sends one.
    limits: {
      backup_import_bytes: backupImportLimits().zipBytes,
      backup_import_database_bytes: backupImportLimits().databaseBytes,
    },
    mobile: { min_app_version: null },
  };

  return c.json({
    success: true,
    data: publicConfigExtender ? publicConfigExtender(data) : data,
  });
});

// Extension point: a deployment can report whether an online "Pay now"
// session is available for portal invoices (e.g. a platform-managed payment
// account). Standalone installs return false unless a checker is registered.
let portalOnlinePaymentChecker: (() => boolean) | null = null;

export function setPortalOnlinePaymentChecker(fn: (() => boolean) | null): void {
  portalOnlinePaymentChecker = fn;
}

/** What the amounts beside a document are written in, so that they look like those on it. */
const documentAmounts = (
  document: InvoiceWithItems | QuoteWithItems,
  settings: Record<string, string>,
) =>
  amountLocale(
    settings,
    documentLocale(document, document.customer?.language, settings).localeOverride,
  );

publicRoutes.get("/invoices/:shareToken", (c) => {
  const shareToken = c.req.param("shareToken");
  const invoice = invoiceService.getInvoiceByShareToken(shareToken);

  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found" }, 404);
  }

  // Stamp the view (skipping obvious bots/link-unfurlers). On the first real
  // view, fire notifications — but never let that delay the client's response.
  if (!isLikelyBot(c.req.header("user-agent"))) {
    const { isFirstView } = invoiceService.recordInvoiceView(invoice.id);
    if (isFirstView) {
      void notifyInvoiceViewed(invoice);
    }
  }

  const settings = getAllSettings();
  // Tags are the business's own labels, a write-off, a dispute, a refund, the
  // drafts it merged and the rate its reports use are its own affair, and the
  // link may reach someone who shouldn't see the customer's other addresses.
  // Custom fields are on the document itself, as far as customers may see them.
  const {
    tags: _tags,
    email_to: _emailTo,
    recipients: _recipients,
    write_off: _writeOff,
    disputed_at: _disputedAt,
    dispute_note: _disputeNote,
    refunded_amount: _refundedAmount,
    refunded_on: _refundedOn,
    refund_method: _refundMethod,
    refundable_amount: _refundableAmount,
    exchange_rate: _exchangeRate,
    custom_fields: _customFields,
    custom_field_labels: _customFieldLabels,
    consolidation: _consolidation,
    merged_into: _mergedInto,
    unpublished_at: _unpublishedAt,
    ...publicInvoice
  } = invoice;

  return c.json({
    success: true,
    data: {
      invoice: {
        ...publicInvoice,
        items: invoice.items.map(withoutCustomFields),
        status: statusForCustomer(invoice),
        payment_processing: getProcessingPayment(invoice.id),
        credited_amount: creditedAmount(invoice.id),
        credit_notes: publicCreditNotes(invoice.id),
        card_fees_paid: listCardFeesPaid(invoice.id),
      },
      amount_locale: documentAmounts(invoice, settings),
      settings: {
        company_name: settings.company_name,
        company_email: settings.company_email,
        company_phone: settings.company_phone,
        company_address: companyAddressText(settings, invoice.locale || settings.locale || "en-US"),
        company_tax_id: settings.company_tax_id,
        company_logo: settings.company_logo,
        currency: settings.currency,
        tax_label: settings.tax_label,
      },
      // `payment_methods` lists every enabled gateway; `stripe_enabled` is kept
      // for backward compatibility with older public-page bundles.
      payment_methods: listEnabledGatewayMeta(),
      stripe_enabled: isStripeConfigured() && getSetting("stripe_enabled") === "true",
      sepa_debit_offered:
        isStripeConfigured() &&
        getSetting("stripe_enabled") === "true" &&
        checkoutPaymentMethodTypes(invoice.currency).includes("sepa_debit"),
      card_fee: cardFeeNotice(invoice),
    },
  });
});

/** The code tells the customer's page what to say in their language. */
const paymentUnavailable = (c: Context, error: string) =>
  c.json({ success: false, error, code: "PAYMENT_UNAVAILABLE" }, 400);

publicRoutes.post("/invoices/:shareToken/pay", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    gateway?: string;
    save_card?: boolean;
    consent_text?: string;
  };
  const gateway = getGateway(body.gateway || "stripe");
  if (!gateway || !isGatewayEnabled(gateway)) {
    return paymentUnavailable(c, "Online payments are not enabled");
  }

  const shareToken = c.req.param("shareToken");
  const invoice = invoiceService.getInvoiceByShareToken(shareToken);
  if (!invoice) return c.json({ success: false, error: "Invoice not found" }, 404);
  const { amount, cashDiscount } = dueOnline(invoice);

  // The payer's browser returns to these URLs with the share token on them,
  // so they must point at this install, not at whatever Origin was sent.
  const origin = publicOrigin(c);
  if (!origin) {
    logger.warn(
      { invoiceId: invoice.id },
      "Online payment refused: set PUBLIC_BASE_URL so the payment return address is known",
    );
    return paymentUnavailable(c, "Online payment is not available right now");
  }
  try {
    const result = await gateway.createCheckout({
      invoiceId: invoice.id,
      shareToken,
      amount,
      cashDiscount,
      currency: invoice.currency,
      customerEmail: invoice.customer?.email || null,
      successUrl: `${origin}/payment/success?token=${shareToken}`,
      cancelUrl: `${origin}/public/invoice/${shareToken}`,
      save_card: body.save_card === true,
      customerId: invoice.customer_id ?? null,
      consentText: body.save_card === true ? (body.consent_text ?? "").slice(0, 480) : null,
    });
    return c.json({ success: true, data: result });
  } catch (err) {
    // The provider's message can carry account details; it belongs in the log.
    logger.error({ err, invoiceId: invoice.id }, "Could not start online payment");
    return c.json({ success: false, error: "Could not start payment" }, 502);
  }
});

// The customer is back from Stripe's page. Only the id of the session counts of
// what the browser sends, and an id of anything else says nothing about the invoice.
publicRoutes.post(
  "/invoices/:shareToken/checkout/finish",
  bucketRateLimiter("public-checkout", 20, 60),
  async (c) => {
    const invoice = invoiceService.getInvoiceByShareToken(c.req.param("shareToken") ?? "");
    const id = z
      .object({ session_id: z.string().regex(/^cs_\w{1,200}$/) })
      .safeParse(await c.req.json().catch(() => ({}))).data?.session_id;
    try {
      const state = invoice && id && isStripeConfigured() && (await finishCheckout(invoice.id, id));
      if (state) return c.json({ success: true, data: { state } });
    } catch (err) {
      logger.error({ err, invoiceId: invoice?.id }, "Stripe did not answer about a payment");
      return c.json({ success: false, error: "The payment could not be confirmed yet" }, 502);
    }
    return c.json({ success: false, error: "Payment not found" }, 404);
  },
);

// The card form on our own page, for invoices with a card fee. Someone who tries
// out stolen cards would need many requests, so an address gets a few a minute.
const cardLimit = bucketRateLimiter("public-card", 20, 60);
const paymentIntentSchema = z.object({ payment_intent: z.string().regex(/^pi_\w{1,120}$/) });

/** The invoice of a card payment, while cards can be paid online here at all. */
function invoiceForCard(c: Context) {
  const invoice = invoiceService.getInvoiceByShareToken(c.req.param("shareToken") ?? "");
  if (!invoice) throw new HttpError(404, "Invoice not found", undefined, "NOT_FOUND");
  if (!isGatewayEnabled(stripeGateway)) {
    throw new HttpError(400, "Online payments are not enabled", undefined, "PAYMENT_UNAVAILABLE");
  }
  return invoice;
}

publicRoutes.post("/invoices/:shareToken/card/prepare", cardLimit, async (c) => {
  const invoice = invoiceForCard(c);
  const { payment_method } = z
    .object({ payment_method: z.string().regex(/^pm_\w{1,120}$/) })
    .parse(await c.req.json().catch(() => ({})));
  return c.json({ success: true, data: await prepareCardPayment(invoice, payment_method) });
});

publicRoutes.post("/invoices/:shareToken/card/confirm", cardLimit, async (c) => {
  const invoice = invoiceForCard(c);
  const { payment_intent } = paymentIntentSchema.parse(await c.req.json().catch(() => ({})));
  return c.json({ success: true, data: await confirmCardPayment(invoice.id, payment_intent) });
});

publicRoutes.post("/invoices/:shareToken/card/finish", cardLimit, async (c) => {
  const invoice = invoiceForCard(c);
  const { payment_intent } = paymentIntentSchema.parse(await c.req.json().catch(() => ({})));
  return c.json({ success: true, data: await finishCardPayment(invoice.id, payment_intent) });
});

publicRoutes.get("/invoices/:shareToken/preview", async (c) => {
  const shareToken = c.req.param("shareToken");
  const invoice = invoiceService.getInvoiceByShareToken(shareToken);

  if (!invoice) {
    return c.json({ success: false, error: "Invoice not found" }, 404);
  }

  const { renderInvoiceHtml } = await import("../services/pdf.service");
  const html = renderInvoiceHtml(invoice.id);
  if (!html) {
    return c.json(
      {
        success: false,
        error:
          "This invoice could not be rendered. The template may be missing or invalid — please try again later.",
      },
      503,
    );
  }
  c.header("Content-Security-Policy", `${RENDERED_DOCUMENT_CSP}; frame-ancestors 'self';`);
  c.header("X-Frame-Options", "SAMEORIGIN");
  return c.html(html);
});

/** The options a customer has ticked on the page of a quote: `?options=<id>,<id>&version=<version>`. */
const tickedOptions = (c: Context, quote: QuoteWithItems): QuoteChoice => ({
  option_ids: isOpenQuote(quote) ? c.req.query("options")?.split(",").filter(Boolean) : undefined,
  version: isOpenQuote(quote) ? c.req.query("version") : undefined,
});

publicRoutes.get("/quotes/:shareToken", (c) => {
  const shareToken = c.req.param("shareToken");
  const stored = quoteService.getQuoteByShareToken(shareToken);

  if (!stored) {
    return c.json({ success: false, error: "Quote not found" }, 404);
  }

  const ticked = tickedOptions(c, stored);
  const quote = ticked.option_ids ? withChoice(stored, ticked) : stored;
  const settings = getAllSettings();
  // Tags are the business's own labels, whom it emailed is its own affair, and
  // so is what else it made of the quote. Custom fields are on the document
  // itself, as far as customers may see them.
  const {
    tags: _tags,
    sent_to: _sentTo,
    from_quote_id: _fromQuoteId,
    from_quote: _fromQuote,
    proformas: _proformas,
    ...publicQuote
  } = withoutCustomFields(quote);

  return c.json({
    success: true,
    data: {
      quote: { ...publicQuote, items: quote.items.map(withoutCustomFields) },
      amount_locale: documentAmounts(quote, settings),
      // The invoice that a pro forma has become went out.
      invoice_issued: quote.kind === "proforma" && quoteService.isInvoiceIssued(quote),
      options: quoteOptions(quote),
      version: quoteVersion(quote),
      settings: {
        company_name: settings.company_name,
        company_email: settings.company_email,
        company_phone: settings.company_phone,
        company_address: companyAddressText(settings, quote.locale || settings.locale || "en-US"),
        company_tax_id: settings.company_tax_id,
        company_logo: settings.company_logo,
        currency: settings.currency,
        tax_label: settings.tax_label,
      },
    },
  });
});

const QUOTE_EXPIRED = { success: false, error: "This quote has expired", code: "QUOTE_EXPIRED" };
const quoteClosed = (error: string) => ({ success: false, error, code: "QUOTE_CLOSED" });

const choiceSchema = z.object({
  option_ids: z.array(z.string().max(64)).max(500).optional(),
  version: z.string().max(64).optional(),
});

publicRoutes.post("/quotes/:shareToken/accept", async (c) => {
  const quote = quoteService.getQuoteByShareToken(c.req.param("shareToken"));
  if (!quote) return c.json({ success: false, error: "Quote not found" }, 404);
  if (quote.status === "expired") return c.json(QUOTE_EXPIRED, 400);

  // A page from before there were options sends nothing, and takes none.
  const choice = choiceSchema.parse(await c.req.json().catch(() => ({})));
  if (quote.status === "accepted") {
    // Pressed twice, or somebody else was first and took other options.
    return isChoiceOf(quote, choice)
      ? c.json({ success: true, data: { status: "accepted" } })
      : c.json(quoteClosed("This quote was accepted with other options"), 400);
  }
  const updated = quoteService.acceptQuote(quote.id, choice);
  if (!updated) return c.json(quoteClosed("This quote can no longer be accepted"), 400);
  quoteAnswered(updated, BY_CLIENT);
  return c.json({ success: true, data: { status: updated.status } });
});

// Each download prints a page in the renderer's browser, so a share link gets a few a minute.
const publicPdfLimit = bucketRateLimiter("public-pdf", 20, 60);

publicRoutes.get("/invoices/:shareToken/pdf", publicPdfLimit, async (c) => {
  const invoice = invoiceService.getInvoiceByShareToken(c.req.param("shareToken") ?? "");
  if (!invoice) return c.json({ success: false, error: "Invoice not found" }, 404);
  const { renderInvoiceHtml } = await import("../services/pdf.service");
  const html = renderInvoiceHtml(invoice.id);
  if (!html) return c.json({ success: false, error: "This invoice could not be rendered" }, 503);
  return documentPdfResponse(html, documentPdfFileName(invoice.invoice_number));
});

// The invoice's files for the customer. They are always saved, never shown,
// so that nothing uploaded opens as a page of this site.
const publicFileLimit = bucketRateLimiter("public-file", 20, 60);

publicRoutes.get("/invoices/:shareToken/attachments", (c) => {
  const invoice = invoiceService.getInvoiceByShareToken(c.req.param("shareToken"));
  if (!invoice) return c.json({ success: false, error: "Invoice not found" }, 404);
  return c.json({ success: true, data: listCustomerFiles(invoice.id) });
});

publicRoutes.get("/invoices/:shareToken/attachments/:attachmentId", publicFileLimit, (c) => {
  const { shareToken, attachmentId } = c.req.param() as Record<string, string>;
  const invoice = invoiceService.getInvoiceByShareToken(shareToken);
  const file = invoice && getAttachmentContent(invoice.id, attachmentId, { forCustomer: true });
  if (!file) return c.json({ success: false, error: "File not found" }, 404);
  return uploadResponse(c, file, true);
});

publicRoutes.get("/quotes/:shareToken/pdf", publicPdfLimit, async (c) => {
  const quote = quoteService.getQuoteByShareToken(c.req.param("shareToken") ?? "");
  if (!quote) return c.json({ success: false, error: "Quote not found" }, 404);
  const { renderQuoteHtml } = await import("../services/pdf.service");
  const html = renderQuoteHtml(quote.id);
  if (!html) return c.json({ success: false, error: "This quote could not be rendered" }, 503);
  return documentPdfResponse(html, documentPdfFileName(quote.quote_number));
});

publicRoutes.post("/quotes/:shareToken/reject", (c) => {
  const quote = quoteService.getQuoteByShareToken(c.req.param("shareToken"));
  if (!quote) return c.json({ success: false, error: "Quote not found" }, 404);
  if (quote.status === "rejected") return c.json({ success: true, data: { status: "rejected" } });
  if (quote.status === "expired") return c.json(QUOTE_EXPIRED, 400);

  const updated = quoteService.rejectQuote(quote.id);
  if (!updated) return c.json(quoteClosed("This quote can no longer be rejected"), 400);
  quoteAnswered(updated, BY_CLIENT);
  return c.json({ success: true, data: { status: updated.status } });
});

publicRoutes.get("/quotes/:shareToken/preview", async (c) => {
  const shareToken = c.req.param("shareToken");
  const quote = quoteService.getQuoteByShareToken(shareToken);

  if (!quote) {
    return c.json({ success: false, error: "Quote not found" }, 404);
  }

  const ticked = tickedOptions(c, quote);
  if (ticked.option_ids) withChoice(quote, ticked);
  const { renderQuoteHtml } = await import("../services/pdf.service");
  const html = renderQuoteHtml(quote.id, ticked.option_ids);
  if (!html) {
    return c.json(
      {
        success: false,
        error:
          "This quote could not be rendered. The template may be missing or invalid — please try again later.",
      },
      503,
    );
  }
  c.header("Content-Security-Policy", `${RENDERED_DOCUMENT_CSP}; frame-ancestors 'self';`);
  c.header("X-Frame-Options", "SAMEORIGIN");
  return c.html(html);
});

// Public XML export
publicRoutes.get("/invoices/:shareToken/xml/:profileId", (c) => {
  const { shareToken, profileId } = c.req.param();
  const profile = getProfile(profileId);
  if (!profile) return c.json({ success: false, error: "XML profile not found" }, 400);

  const invoice = invoiceService.getInvoiceByShareToken(shareToken);
  if (!invoice) return c.json({ success: false, error: "Invoice not found" }, 404);

  try {
    const data = buildXmlInvoiceData(invoice.id);
    const refused = refusalIssue(data, profileId);
    if (refused) {
      return c.json({ success: false, error: refused.message, code: refused.code }, 422);
    }
    const xml = profile.generateXml(data);
    c.header("Content-Type", profile.getMimeType());
    const fileName = `${data.invoice_number}-${profileId}.xml`.replace(/[^\x20-\x7e]|["\\]/g, "_");
    c.header("Content-Disposition", `attachment; filename="${fileName}"`);
    return c.body(xml);
  } catch (err) {
    logger.error({ err, invoiceId: invoice.id, profileId }, "Public XML export failed");
    return c.json({ success: false, error: "Could not build the e-invoice" }, 500);
  }
});

// --- Client Portal (per-customer portal via token) ---

const NO_OFFER = { reduced: null, until: null };

publicRoutes.get("/portal/:token", (c) => {
  const customer = portalCustomer(c.req.param("token"));
  if (!customer) return c.json({ success: false, error: "Portal link not found or expired" }, 404);

  // Get all non-draft, non-deleted invoices for this customer
  const rows = getDb()
    .query(
      `SELECT i.id, i.type, i.invoice_number, i.status, i.total, i.amount_paid,
              ${OPEN_AMOUNT} AS open_amount, i.currency, i.issue_date, i.due_date,
              i.is_published, i.share_token, i.unpublished_at, i.discount_offer_until,
              (SELECT COUNT(*) FROM invoice_comments m WHERE m.invoice_id = i.id) AS message_count
       FROM invoices i
       WHERE i.customer_id = ? AND i.deleted_at IS NULL AND i.status != 'draft'
       ORDER BY i.issue_date DESC`,
    )
    .all(customer.id) as Array<{
    id: string;
    type: string;
    invoice_number: string;
    status: InvoiceStatus;
    total: number;
    amount_paid: number;
    open_amount: number;
    currency: string;
    issue_date: string;
    due_date: string | null;
    is_published: number;
    share_token: string | null;
    unpublished_at: string | null;
    discount_offer_until: string | null;
    message_count: number;
  }>;
  const invoices = rows.map((row) => {
    const {
      amount_paid,
      is_published,
      share_token,
      unpublished_at,
      discount_offer_until,
      ...invoice
    } = row;
    const opens = opensInPortal({ status: invoice.status, unpublished_at });
    const { reduced, until } = discount_offer_until ? toPay(invoice.id) : NO_OFFER;
    return {
      ...invoice,
      // What settles it until a day, while its early-payment discount runs.
      early_payment: until && { amount: reduced, until },
      status: statusForCustomer({ ...invoice, amount_paid }),
      // Without a public link of its own it opens for this portal alone.
      share_token: opens
        ? (is_published && share_token) || portalLink(customer, "invoice", invoice.id)
        : null,
      files: opens ? listCustomerFiles(invoice.id) : [],
    };
  });

  // Whether an online "Pay now" session can be offered for these invoices.
  let stripeEnabled = false;
  try {
    stripeEnabled = portalOnlinePaymentChecker?.() ?? false;
  } catch {
    stripeEnabled = false;
  }

  quoteService.autoExpireQuotes();
  const quotes = portalQuotes(customer);
  const settings = getAllSettings();
  return c.json({
    success: true,
    data: {
      customer: { name: customer.name, email: customer.email },
      // Whose portal it is, as on the page of an invoice.
      settings: { company_name: settings.company_name, company_logo: settings.company_logo },
      // Amounts are written as on the customer's documents.
      amount_locale: amountLocale(settings, customer.language ?? undefined),
      invoices,
      quotes,
      downloads: downloadPeriods(customer.id),
      stripe_enabled: stripeEnabled,
      // A card is saved while paying, here or on the page of an invoice.
      save_card_offered:
        stripeEnabled || listEnabledGatewayMeta().some((gateway) => gateway.id === "stripe"),
    },
  });
});

publicRoutes.get("/portal/:token/payment-methods", (c) => {
  const customer = portalCustomer(c.req.param("token"));
  if (!customer) return c.json({ success: false, error: "Portal link not found or expired" }, 404);

  // Display metadata only. Gateway identifiers stay server-side, they are
  // chargeable references, not something a browser ever needs.
  const data = listMethodsForCustomer(customer.id).map((m) => ({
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

publicRoutes.delete("/portal/:token/payment-methods/:id", async (c) => {
  const customer = portalCustomer(c.req.param("token"));
  if (!customer) return c.json({ success: false, error: "Portal link not found or expired" }, 404);

  const result = await deleteMethod(c.req.param("id"), customer.id);
  if (!result.success) {
    // "Not found" is the caller's fault, anything else is the gateway's.
    const status = result.error === "Payment method not found" ? 404 : 502;
    return c.json({ success: false, error: result.error }, status);
  }
  return c.json({ success: true, data: { message: "Payment method removed" } });
});

// A download can print up to a few hundred pages, so a customer gets a few of them.
const portalZipLimit = bucketRateLimiter("portal-zip", 10, 600);

publicRoutes.get("/portal/:token/invoices.zip", portalZipLimit, (c) => {
  const year = Number(c.req.query("year") || new Date().getFullYear());
  if (!Number.isInteger(year) || year < 2000 || year > 2200) {
    return c.json({ success: false, error: "Invalid year" }, 400);
  }
  const quarter = c.req.query("quarter") ? Number(c.req.query("quarter")) : null;
  if (quarter !== null && ![1, 2, 3, 4].includes(quarter)) {
    return c.json({ success: false, error: "Invalid quarter" }, 400);
  }

  const customer = portalCustomer(c.req.param("token") ?? "");
  if (!customer) return c.json({ success: false, error: "Portal link not found or expired" }, 404);

  const documents = documentsOf(customer.id, { year, quarter });
  if (documents.length === 0) {
    return c.json({ success: false, error: "No invoices for this period" }, 404);
  }
  if (!quarter && documents.length > YEAR_MAX) {
    return c.json(
      {
        success: false,
        error: `More than ${YEAR_MAX} documents, download them by the quarter`,
        code: "TOO_MANY_DOCUMENTS",
      },
      422,
    );
  }

  keepOpen(c);
  const safeCustomer = customer.name.normalize().replace(/[^\p{L}\p{N}._-]/gu, "_");
  const period = quarter ? `${year}-Q${quarter}` : year;
  return new Response(zipOf(documents, customer), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": contentDisposition(
        "attachment",
        `invoices-${safeCustomer}-${period}.zip`,
      ),
      "Cache-Control": "private, no-store",
    },
  });
});

/** Whether the customer can open an invoice in the portal: not voided, and its link not taken back. */
function opensInPortal(invoice: { status: string; unpublished_at: string | null }): boolean {
  return !invoice.unpublished_at && invoiceService.SHAREABLE_STATUSES.includes(invoice.status);
}

/** Whether an invoice's public link works: published, and not voided. */
function hasPublicLink(invoice: { status: string; is_published: number }): boolean {
  return invoice.is_published === 1 && invoiceService.SHAREABLE_STATUSES.includes(invoice.status);
}

/**
 * The credit notes that take something off an invoice, each with its public link where it has one.
 * One that was given to another customer (possible as a draft up to 0.7.1) is theirs alone.
 */
function publicCreditNotes(invoiceId: string) {
  const rows = getDb()
    .query(
      `SELECT cn.invoice_number, cn.status, cn.is_published, cn.share_token
       FROM invoices i JOIN invoices cn ON ${LIVE_CREDIT_NOTE} AND cn.status != 'draft'
       WHERE i.id = ? AND cn.customer_id = i.customer_id ORDER BY cn.issue_date, cn.invoice_number`,
    )
    .all(invoiceId) as {
    invoice_number: string;
    status: string;
    is_published: number;
    share_token: string;
  }[];
  return rows.map((note) => ({
    invoice_number: note.invoice_number,
    share_token: hasPublicLink(note) ? note.share_token : null,
  }));
}

publicRoutes.get(
  "/portal/:token/invoices/:invoiceId/attachments/:attachmentId",
  publicFileLimit,
  (c) => {
    const { token, invoiceId, attachmentId } = c.req.param() as Record<string, string>;
    const customer = portalCustomer(token);
    if (!customer) {
      return c.json({ success: false, error: "Portal link not found or expired" }, 404);
    }
    const invoice = invoiceService.getInvoice(invoiceId);
    const file =
      invoice?.customer_id === customer.id && !invoice.deleted_at && opensInPortal(invoice)
        ? getAttachmentContent(invoiceId, attachmentId, { forCustomer: true })
        : null;
    if (!file) return c.json({ success: false, error: "File not found" }, 404);
    return uploadResponse(c, file, true);
  },
);

// --- Messages about an invoice ---

/** The portal customer's own invoice, as the portal lists it, or the answer to send instead. */
function portalInvoice(c: Context) {
  const customer = portalCustomer(c.req.param("token") ?? "");
  if (!customer) {
    return c.json({ success: false, error: "Portal link not found or expired" }, 404);
  }
  const owns = getDb()
    .query(
      `SELECT id FROM invoices
       WHERE id = ? AND customer_id = ? AND deleted_at IS NULL AND status != 'draft'`,
    )
    .get(c.req.param("invoiceId") ?? "", customer.id) as { id: string } | null;
  if (!owns) return c.json({ success: false, error: "Invoice not found" }, 404);
  return { customer, invoiceId: owns.id };
}

publicRoutes.get("/portal/:token/invoices/:invoiceId/comments", (c) => {
  const found = portalInvoice(c);
  if (found instanceof Response) return found;
  return c.json({ success: true, data: listMessagesForCustomer(found.invoiceId) });
});

// Each message is an email to the business, so a link gets a few of them.
const portalMessageLimit = bucketRateLimiter("portal-message", 10, 600);

publicRoutes.post("/portal/:token/invoices/:invoiceId/comments", portalMessageLimit, async (c) => {
  const found = portalInvoice(c);
  if (found instanceof Response) return found;

  const body = (await c.req.json()) as { body?: string };
  const text = (body.body ?? "").trim();
  if (!text) return c.json({ success: false, error: "Comment body required" }, 400);
  if (text.length > MAX_MESSAGE_LENGTH) {
    return c.json({ success: false, error: "Comment too long" }, 400);
  }
  const invoice = invoiceService.getInvoice(found.invoiceId);
  if (!invoice) return c.json({ success: false, error: "Invoice not found" }, 404);
  return c.json({ success: true, data: writeToBusiness(invoice, found.customer.name, text) }, 201);
});

export { publicRoutes };
