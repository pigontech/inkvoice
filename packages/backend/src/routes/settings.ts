import { type Context, Hono } from "hono";
import Mustache from "mustache";
import { z } from "zod";
import { getDb } from "../database/connection";
import { seedDemoData } from "../database/seed";
import { logActivity } from "../services/activity.service";
import { cardFeeStatus, confirmCardFee, touchesCardFee } from "../services/card-fee.service";
import { isEmailConfigured, sendEmail, testConnection } from "../services/email.service";
import { builtInEmailTemplates, EMAIL_TEMPLATE_KEYS } from "../services/email-templates";
import { loadRates } from "../services/exchange-rate.service";
import { getGateway } from "../services/payment-gateways/registry";
import { createDefaultRule } from "../services/reminder.service";
import {
  convertRates,
  needsReportingRate,
  reportingCurrencyOf,
} from "../services/reporting-currency.service";
import { resetDemoData } from "../services/scheduler";
import {
  getAllSettings,
  PALETTES,
  stripInternalSettings,
  updateSettings,
} from "../services/settings.service";
import {
  nextRunAfterSave,
  statementScheduleError,
  statementScheduleStatus,
} from "../services/statement-schedule.service";
import { checkSepaSetup, checkWebhookEvents, isStripeConfigured } from "../services/stripe.service";
import {
  getDefaultTaxDefinition,
  getTaxDefinition,
  setDefaultTaxDefinition,
} from "../services/tax.service";
import { getUpdateCheck } from "../services/update-check.service";
import { checkedCurrency } from "../utils/currency-code";
import { readBcc } from "../utils/email-address";
import { getEnv } from "../utils/env";
import { isValidBic, isValidIban, normalizeBic, normalizeIban } from "../utils/epc-qr";
import { HttpError } from "../utils/http-error";
import {
  NUMBER_KINDS,
  type NumberKind,
  nextSequenceError,
  numberSequence,
  setNextSequence,
} from "../utils/invoice-number";
import { requestLanguage } from "../utils/request-language";
import { refuseUploadInDemo } from "../utils/uploaded-file";
import { isDestructiveDbOpsEnabled } from "./export";

const settings = new Hono();

/**
 * The default tax is the tax definition marked as the default. Settings show
 * it as default_tax_id, and default_tax_rate repeats its rate for clients that
 * read only settings (the mobile app). Neither is stored here.
 */
function taxDefaults(): { default_tax_id: string; default_tax_rate: string } {
  const def = getDefaultTaxDefinition();
  return { default_tax_id: def?.id ?? "", default_tax_rate: def ? String(def.rate) : "0" };
}

/**
 * Where each numbering sequence stands, as invoice_number_next (the sequence
 * the next invoice gets) and invoice_number_next_min (the lowest it can be set
 * to), and the same for the other documents. Empty for a pattern without
 * {SEQ}. Not stored: setting invoice_number_next stores invoice_number_start.
 */
function numberSequences(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kind of NUMBER_KINDS) {
    const { next, min } = numberSequence(kind);
    out[`${kind}_number_next`] = next === null ? "" : String(next);
    out[`${kind}_number_next_min`] = min === null ? "" : String(min);
  }
  return out;
}

/** Whether each payment gateway has its keys, as stripe_configured and paypal_configured. */
function gatewayStatus(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of ["stripe", "paypal"]) {
    out[`${id}_configured`] = getGateway(id)?.isConfigured() ? "true" : "false";
  }
  return out;
}

settings.get("/", async (c) => {
  const data = stripInternalSettings(getAllSettings());
  const emailConfigured = await isEmailConfigured();
  return c.json({
    success: true,
    data: {
      ...data,
      ...taxDefaults(),
      ...numberSequences(),
      ...gatewayStatus(),
      email_configured: emailConfigured ? "true" : "false",
      destructive_db_ops: isDestructiveDbOpsEnabled() ? "true" : "false",
      demo_mode: getEnv().DEMO_MODE ? "true" : "false",
    },
  });
});

const ALLOWED_SETTINGS = new Set([
  "company_name",
  "company_email",
  "company_phone",
  "company_address",
  "company_street",
  "company_city",
  "company_postal_code",
  "company_state",
  "company_country",
  "company_tax_id",
  "company_tax_number",
  "company_bank_details",
  "company_logo",
  "currency",
  "base_currency",
  "exchange_rate_auto_fetch",
  "public_url",
  "pdf_qr_code_enabled",
  "pdf_epc_qr_enabled",
  "company_iban",
  "company_bic",
  "company_account_holder",
  "company_bank_name",
  "tax_label",
  "invoice_number_pattern",
  "quote_number_pattern",
  "proforma_number_pattern",
  "credit_note_number_pattern",
  "default_payment_terms",
  "default_notes",
  "default_quote_validity_days",
  "default_quote_notes",
  "markdown_enabled",
  "locale",
  "email_from_name",
  "email_reply_to",
  "email_bcc",
  "email_footer_text",
  "notify_on_invoice_view",
  "notify_on_quote_answer",
  "notify_on_customer_message",
  "notify_on_auto_bill_failure",
  "invoice_email_subject",
  "invoice_email_body",
  "quote_email_subject",
  "quote_email_body",
  "payment_confirmation_enabled",
  "payment_email_subject",
  "payment_email_body",
  "mileage_unit",
  "mileage_rate",
  "late_fee_enabled",
  "late_fee_type",
  "late_fee_value",
  "late_fee_grace_days",
  "late_fee_frequency",
  "statement_auto_enabled",
  "statement_auto_frequency",
  "statement_auto_day",
  "statement_auto_filter",
  "stripe_enabled",
  "stripe_sepa_enabled",
  "card_fee_enabled",
  "card_fee_percent",
  "paypal_enabled",
  "accent_color",
  "date_format",
  "number_format",
  "prices_include_tax",
  "peppol_endpoint_id",
  "peppol_scheme_id",
  "default_xml_profile",
  "pdf_embed_xml",
  "einvoice_format",
  "einvoice_enabled",
  "einvoice_attach_pdf",
  "einvoice_kleinunternehmer",
  "einvoice_franchise_fr",
  "company_peppol_id",
  "company_peppol_scheme",
  "fiscal_year_start_month",
  "watermark_image",
  "watermark_enabled",
  "onboarding_completed",
  // Set by skipping the first setup: the first invoice asks for the country.
  "ask_company_country",
  "peppol_enabled",
  "peppol_transport",
  "peppol_sender_scheme",
  "peppol_sender_id",
  "peppol_auto_send",
  "peppol_environment",
  "peppol_company_id",
  "france_enabled",
  "france_transport",
  "france_sender_siren",
  "french_notes_enabled",
  "french_operation_kind",
  "french_note_recovery_costs",
  "french_note_late_payment",
  "french_note_no_discount",
  "french_note_discount_vat",
  "plugin_catalog_url",
  "default_palette",
]);

/** One entry per save in the activity log: which settings changed, never their values. */
function logSettingsChange(c: Context, changed: string[]) {
  // The setup's own marks, which nobody sets by hand.
  const names = changed.filter(
    (key) => key !== "onboarding_completed" && key !== "ask_company_country",
  );
  if (!names.length) return;
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "changed",
    resource_type: "settings",
    metadata: { changed: names },
  });
}

// Number patterns with neither a sequence nor a random token render the same
// string every time, and invoice_number/quote_number are UNIQUE, so the second
// document would die on insert. An empty value is fine: it means "use the
// built-in default".
const NUMBER_PATTERN_SETTINGS = [
  "invoice_number_pattern",
  "quote_number_pattern",
  "proforma_number_pattern",
  "credit_note_number_pattern",
];
const PATTERN_COUNTER_TOKEN = /\{SEQ\d*\}|\{RAND4\}/;

settings.put("/", async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = z.record(z.string(), z.unknown()).safeParse(raw);
  if (!parsed.success || raw === null || typeof raw !== "object") {
    return c.json({ success: false, error: "Invalid JSON body" }, 400);
  }

  const filtered: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (!ALLOWED_SETTINGS.has(k)) continue;
    if (typeof v !== "string") {
      return c.json({ success: false, error: `Setting "${k}" must be a string` }, 400);
    }
    filtered[k] = v;
  }

  // Not stored: it marks a tax definition as the default ("" for none).
  const defaultTaxId = parsed.data.default_tax_id;
  if (defaultTaxId !== undefined) {
    if (typeof defaultTaxId !== "string") {
      return c.json({ success: false, error: 'Setting "default_tax_id" must be a string' }, 400);
    }
    if (defaultTaxId !== "" && !getTaxDefinition(defaultTaxId)) {
      return c.json({ success: false, error: "The default tax no longer exists" }, 400);
    }
  }

  // Only reject values that actually change, so an install that already stored
  // a bad pattern can still save the rest of its settings (and fix the pattern).
  const current = getAllSettings();
  for (const key of NUMBER_PATTERN_SETTINGS) {
    const value = filtered[key];
    if (value === undefined || value === current[key] || value === "") continue;
    if (!PATTERN_COUNTER_TOKEN.test(value)) {
      return c.json(
        {
          success: false,
          error: `Setting "${key}" must contain a {SEQ} or {RAND4} token, otherwise every document would get the same number`,
        },
        400,
      );
    }
  }

  // The logo and watermark are set by uploading (which checks the bytes); a
  // plain save may keep the stored value or clear it, nothing else.
  for (const key of ["company_logo", "watermark_image"] as const) {
    const value = filtered[key];
    if (value === undefined || value === current[key] || value === "") continue;
    refuseUploadInDemo();
    if (!IMAGE_DATA_URI.test(value)) {
      return c.json(
        { success: false, error: `Setting "${key}" must be set by uploading an image` },
        400,
      );
    }
  }

  // Bank details feed the EPC payment QR code, where a typo would send money to
  // the wrong account. Reject bad values at the door rather than silently
  // dropping the QR code off the invoice later. Both are stored normalized.
  if (filtered.company_iban !== undefined && filtered.company_iban.trim() !== "") {
    const iban = normalizeIban(filtered.company_iban);
    if (!isValidIban(iban)) {
      throw new HttpError(
        400,
        `"${filtered.company_iban}" is not a valid IBAN`,
        undefined,
        "IBAN_INVALID",
      );
    }
    filtered.company_iban = iban;
  }
  if (filtered.company_bic !== undefined && filtered.company_bic.trim() !== "") {
    if (!isValidBic(filtered.company_bic)) {
      throw new HttpError(
        400,
        `"${filtered.company_bic}" is not a valid BIC`,
        undefined,
        "BIC_INVALID",
      );
    }
    filtered.company_bic = normalizeBic(filtered.company_bic);
  }

  // The catalog source URL doubles as the documented off switch: an empty value
  // turns all catalog egress off, so it must be accepted as-is. Anything else
  // has to be an HTTPS URL the server can actually fetch, so a typo cannot
  // silently break the Plugins tab.
  //
  // HTTPS only, matching the policy every other server-side fetch of a
  // user-supplied URL follows (utils/ssrf-protection.ts). This value makes the
  // server issue a request, so it is reachable by whoever can write settings;
  // the fetch itself is additionally guarded (private ranges refused, redirects
  // re-validated, body capped) in utils/safe-fetch.ts. An overlay that lets
  // untrusted tenants administer their own settings must block this key
  // outright rather than rely on those guards.
  if (filtered.plugin_catalog_url !== undefined && filtered.plugin_catalog_url !== "") {
    const url = filtered.plugin_catalog_url;
    if (url.length > 2048) {
      return c.json(
        {
          success: false,
          error: `Setting "plugin_catalog_url" must be at most 2048 characters`,
        },
        400,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return c.json(
        { success: false, error: `Setting "plugin_catalog_url" must be a valid https URL` },
        400,
      );
    }
    if (parsed.protocol !== "https:") {
      return c.json(
        { success: false, error: `Setting "plugin_catalog_url" must be a valid https URL` },
        400,
      );
    }
  }

  // The install-wide color theme is handed to signed-out visitors (GET
  // /public/config), so only a known palette may be stored. An unchanged value
  // passes, so an install holding a palette this version does not know (after a
  // downgrade) can still save its other settings.
  if (
    filtered.default_palette !== undefined &&
    filtered.default_palette !== current.default_palette &&
    !z.enum(PALETTES).safeParse(filtered.default_palette).success
  ) {
    return c.json(
      {
        success: false,
        error: `Setting "default_palette" must be one of: ${PALETTES.join(", ")}`,
      },
      400,
    );
  }

  // How long a new quote is valid: whole days, or empty for no end date.
  const validity = filtered.default_quote_validity_days;
  if (
    validity !== undefined &&
    validity !== "" &&
    validity !== current.default_quote_validity_days
  ) {
    const days = /^\d{1,3}$/.test(validity) ? Number(validity) : 0;
    if (days < 1 || days > 365) {
      return c.json(
        {
          success: false,
          error:
            'Setting "default_quote_validity_days" must be a number of days from 1 to 365, or empty for no end date',
        },
        400,
      );
    }
  }

  // Every email sent takes the global BCC list, so a typo in it must not be saved.
  if (filtered.email_bcc && filtered.email_bcc !== current.email_bcc) {
    const bcc = readBcc(filtered.email_bcc);
    if ("error" in bcc) return c.json({ success: false, error: bcc.error }, 400);
  }

  // A saved email template must parse, or every email sent with it would fail.
  for (const key of EMAIL_TEMPLATE_KEYS) {
    const template = filtered[key];
    if (!template || template === current[key]) continue;
    try {
      Mustache.parse(template);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "it does not parse";
      return c.json(
        { success: false, error: `Setting "${key}" is not a valid template: ${reason}` },
        400,
      );
    }
  }

  if (!["true", "false", undefined].includes(filtered.payment_confirmation_enabled)) {
    return c.json(
      { success: false, error: 'Setting "payment_confirmation_enabled" must be "true" or "false"' },
      400,
    );
  }

  // The statement schedule emails customers, so all of it has to make sense
  // together: the day is a weekday or a day of the month, by the frequency. The
  // next run date is worked out here and never taken from the request.
  if (Object.keys(filtered).some((key) => key.startsWith("statement_auto_"))) {
    const after = { ...current, ...filtered };
    const error = statementScheduleError(after);
    if (error) return c.json({ success: false, error }, 400);
    const nextRun = nextRunAfterSave(current, after);
    if (nextRun !== undefined) filtered.statement_next_run_date = nextRun;
  }

  // The card fee is confirmed by the person who switches it on. Who that was,
  // and when, is kept, and never taken from the request.
  const cardFeeConfirmed = parsed.data.card_fee_confirm === "true";
  if (touchesCardFee(current, filtered, cardFeeConfirmed)) {
    const by = cardFeeConfirmed ? (c.get("user")?.username ?? "") : null;
    Object.assign(filtered, confirmCardFee(current, { ...current, ...filtered }, by));
  }

  // Not stored as sent: "Next number" for each sequence, checked against the
  // pattern this request saves. A value equal to the sequence it is already at
  // changes nothing.
  const nextSequences: { kind: NumberKind; next: number; pattern?: string }[] = [];
  for (const kind of NUMBER_KINDS) {
    const key = `${kind}_number_next`;
    const value = parsed.data[key];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      return c.json({ success: false, error: `Setting "${key}" must be a string` }, 400);
    }
    const pattern = filtered[`${kind}_number_pattern`];
    if (value === String(numberSequence(kind, pattern).next ?? "")) continue;
    if (!/^\d{1,9}$/.test(value) || Number(value) < 1) {
      return c.json(
        { success: false, error: `Setting "${key}" must be a whole number from 1` },
        400,
      );
    }
    const error = nextSequenceError(kind, Number(value), pattern);
    if (error) return c.json({ success: false, error: `Setting "${key}" ${error}` }, 400);
    nextSequences.push({ kind, next: Number(value), pattern });
  }

  for (const key of ["currency", "base_currency"]) {
    if (filtered[key]) filtered[key] = checkedCurrency(filtered[key], current[key]);
  }

  // Every invoice and expense keeps its rate to the reporting currency, so a
  // change of that one needs the rate between the two. Before the first
  // document there is nothing to convert.
  const reportsFrom = reportingCurrencyOf(current);
  let reportsTo = reportingCurrencyOf({ ...current, ...filtered });
  let reportingRate: number | null = null;
  if (reportsTo !== reportsFrom && needsReportingRate(reportsFrom, reportsTo)) {
    const given = parsed.data.base_currency_rate;
    if (given !== undefined) {
      reportingRate = typeof given === "string" && given.trim() !== "" ? Number(given) : Number.NaN;
      if (!(reportingRate > 0 && Number.isFinite(reportingRate))) {
        return c.json(
          { success: false, error: 'Setting "base_currency_rate" must be a number above 0' },
          400,
        );
      }
    } else if (
      filtered.onboarding_completed === "true" &&
      current.onboarding_completed !== "true"
    ) {
      // The first-run setup has no question for it, so reports stay as they are.
      filtered.base_currency = reportsFrom;
      reportsTo = reportsFrom;
    } else {
      throw new HttpError(
        400,
        `Reports change from ${reportsFrom} to ${reportsTo}, and the exchange rates of your invoices and expenses with them. Send "base_currency_rate" too: what 1 ${reportsFrom} is in ${reportsTo}, such as "0.92"${filtered.base_currency ? "" : `. To keep reports in ${reportsFrom}, send "base_currency": "${reportsFrom}"`}`,
        undefined,
        "BASE_CURRENCY_RATE_MISSING",
      );
    }
  }

  const changed = Object.keys(filtered).filter(
    (key) =>
      ALLOWED_SETTINGS.has(key) &&
      filtered[key] !== (current[key] ?? "") &&
      // This one has an entry of its own, with both currencies and the rate.
      !(key === "base_currency" && reportingRate !== null),
  );
  if (typeof defaultTaxId === "string" && defaultTaxId !== taxDefaults().default_tax_id) {
    changed.push("default_tax_id");
  }
  for (const { kind } of nextSequences) changed.push(`${kind}_number_next`);

  getDb().transaction(() => {
    updateSettings(filtered);
    if (reportsTo === reportsFrom) return;
    const converted = convertRates(reportsFrom, reportsTo, reportingRate ?? 1);
    if (reportingRate === null) return;
    logActivity({
      user_id: c.get("userId"),
      user_name: c.get("user")?.username,
      action: "base_currency_changed",
      resource_type: "settings",
      metadata: { from: reportsFrom, to: reportsTo, rate: reportingRate, ...converted },
    });
  })();
  // Automatic rates start with today's, not after the scheduler's next run.
  if (filtered.exchange_rate_auto_fetch === "true" && current.exchange_rate_auto_fetch !== "true") {
    void loadRates();
  }
  // The first-run setup just finished: the workspace gets its first reminder
  // rule now, when the language it works in is known.
  if (filtered.onboarding_completed === "true" && current.onboarding_completed !== "true") {
    createDefaultRule(filtered.locale ?? current.locale);
  }
  if (typeof defaultTaxId === "string") setDefaultTaxDefinition(defaultTaxId || null);
  for (const { kind, next, pattern } of nextSequences) setNextSequence(kind, next, pattern);
  logSettingsChange(c, changed);
  const data = stripInternalSettings(getAllSettings());
  const emailConfigured = await isEmailConfigured();
  return c.json({
    success: true,
    data: {
      ...data,
      ...taxDefaults(),
      ...numberSequences(),
      ...gatewayStatus(),
      email_configured: emailConfigured ? "true" : "false",
      destructive_db_ops: isDestructiveDbOpsEnabled() ? "true" : "false",
    },
  });
});

const MAX_IMAGE_SIZE = 2 * 1024 * 1024; // 2MB

/**
 * The image type the bytes themselves say, never the type the browser
 * declared, so nothing but an image ends up stored as one. An SVG is
 * accepted only when it is a plain drawing: the built-in templates show the
 * logo through <img>, where SVG scripts never run, but a stored SVG with a
 * script or an event handler would only be waiting for a template that puts
 * it somewhere else.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP"
  ) {
    return "image/webp";
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, MAX_IMAGE_SIZE));
  const head = text
    .replace(/^\uFEFF/, "")
    .replace(/^\s*<\?xml[\s\S]*?\?>/, "")
    .replace(/^(\s*(<!--[\s\S]*?-->|<!DOCTYPE[^>]*>))*/i, "")
    .trimStart();
  if (/^<svg[\s>]/i.test(head)) {
    if (/<script|<foreignObject|\son[a-z]+\s*=|javascript:|<!ENTITY/i.test(text)) return null;
    return "image/svg+xml";
  }
  return null;
}

/** A stored logo/watermark value: empty, or an image data URI. */
const IMAGE_DATA_URI = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/;

async function readImageUpload(
  file: unknown,
): Promise<{ ok: true; dataUri: string } | { ok: false; status: 400; error: string }> {
  if (!file || !(file instanceof File)) {
    return { ok: false, status: 400, error: "No file provided" };
  }
  if (file.size > MAX_IMAGE_SIZE) {
    return { ok: false, status: 400, error: "Image must be under 2MB" };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(bytes);
  if (!type) {
    return {
      ok: false,
      status: 400,
      error: "Invalid image type. Allowed: PNG, JPEG, GIF, SVG, WebP",
    };
  }
  return {
    ok: true,
    dataUri: `data:${type};base64,${Buffer.from(bytes).toString("base64")}`,
  };
}

settings.post("/logo", async (c) => {
  refuseUploadInDemo();
  const body = await c.req.parseBody();
  const result = await readImageUpload(body.logo);
  if (!result.ok) return c.json({ success: false, error: result.error }, result.status);
  updateSettings({ company_logo: result.dataUri });
  logSettingsChange(c, ["company_logo"]);
  return c.json({ success: true, data: { logo: result.dataUri } });
});

settings.post("/watermark", async (c) => {
  refuseUploadInDemo();
  const body = await c.req.parseBody();
  const result = await readImageUpload(body.watermark);
  if (!result.ok) return c.json({ success: false, error: result.error }, result.status);
  updateSettings({ watermark_image: result.dataUri });
  logSettingsChange(c, ["watermark_image"]);
  return c.json({ success: true, data: { watermark: result.dataUri } });
});

const TEST_EMAIL = {
  en: { subject: "Test email from Inkvoice", text: "Your email settings work." },
  de: { subject: "Test-E-Mail von Inkvoice", text: "Ihre E-Mail-Einstellungen funktionieren." },
  fr: { subject: "E-mail de test d'Inkvoice", text: "Vos paramètres d'e-mail fonctionnent." },
  es: { subject: "Correo de prueba de Inkvoice", text: "Sus ajustes de correo funcionan." },
  tr: { subject: "Inkvoice test e-postası", text: "E-posta ayarlarınız çalışıyor." },
};

settings.post("/test-email", async (c) => {
  const body = await c.req.json();
  const to = body.to;
  if (!to) return c.json({ success: false, error: "Recipient email is required" }, 400);

  const verifyResult = await testConnection();
  if (!verifyResult.success) {
    return c.json({ success: false, error: verifyResult.error }, 400);
  }

  const { subject, text } = TEST_EMAIL[requestLanguage(c)];
  const result = await sendEmail({ to, subject, html: `<p>${text}</p>`, text });

  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  return c.json({ success: true, data: { message: "Test email sent" } });
});

// Whether this install runs the latest open-source release. Admin-only like the
// rest of /settings; cached server-side, so calling it on every page load is fine.
// The number a pattern gives next, for the live preview while it is edited:
// ?kind=invoice|quote|proforma|credit_note&pattern=...&next=457 (next is optional).
settings.get("/number-preview", (c) => {
  const kind = c.req.query("kind") as NumberKind;
  if (!NUMBER_KINDS.includes(kind)) {
    return c.json(
      { success: false, error: `kind must be one of: ${NUMBER_KINDS.join(", ")}` },
      400,
    );
  }
  const pattern = c.req.query("pattern");
  if (pattern !== undefined && pattern.length > 100) {
    return c.json({ success: false, error: "pattern is too long" }, 400);
  }
  const next = c.req.query("next");
  if (next !== undefined && (!/^\d{1,9}$/.test(next) || Number(next) < 1)) {
    return c.json({ success: false, error: "next must be a whole number from 1" }, 400);
  }
  return c.json({
    success: true,
    data: numberSequence(kind, pattern, next === undefined ? undefined : Number(next)),
  });
});

// The built-in emails that a saved template takes the place of, with their
// variables, in ?language=de; the form shows them in its empty fields.
settings.get("/email-templates", (c) => {
  return c.json({ success: true, data: builtInEmailTemplates(c.req.query("language")) });
});

settings.get("/update-check", async (c) => {
  return c.json({ success: true, data: await getUpdateCheck() });
});

// Who the statement schedule would reach now and when it runs next, for the
// choices in the form (?frequency=weekly&day=1&filter=overdue), and how its
// latest run went.
settings.get("/statement-schedule", (c) => {
  const choices: Record<string, string> = {};
  for (const name of ["frequency", "day", "filter"]) {
    const value = c.req.query(name);
    if (value) choices[`statement_auto_${name}`] = value;
  }
  const error = statementScheduleError({ ...getAllSettings(), ...choices });
  if (error) return c.json({ success: false, error }, 400);
  return c.json({ success: true, data: statementScheduleStatus(choices) });
});

// What is still missing in the workspace's own Stripe account before SEPA
// Direct Debit works (the capability and the webhook events a debit settles
// with). Shown when the owner turns SEPA on.
settings.get("/stripe-sepa-check", async (c) => {
  if (!isStripeConfigured()) {
    return c.json({ success: false, error: "Stripe is not configured" }, 400);
  }
  try {
    return c.json({ success: true, data: await checkSepaSetup() });
  } catch {
    return c.json({ success: false, error: "Could not reach Stripe" }, 502);
  }
});

// What the card fee settings have to say for a place (?country=US&state=NY, else
// the stored one): the highest percent there or why there is none, and what is
// still missing in Stripe.
settings.get("/card-fee", async (c) => {
  const country = c.req.query("country");
  const stored = getAllSettings();
  const status = cardFeeStatus(
    country === undefined
      ? stored
      : { ...stored, company_country: country, company_state: c.req.query("state") ?? "" },
  );
  const events = status.has_key
    ? await checkWebhookEvents(["payment_intent.succeeded"])
    : { webhooks_checked: false, missing_events: [] };
  return c.json({ success: true, data: { ...status, ...events } });
});

// Reset the database to seeded demo state. Only available when DEMO_MODE=true
// so this can never wipe a real customer's data.
settings.post("/reset-demo", async (c) => {
  if (!getEnv().DEMO_MODE) {
    return c.json({ success: false, error: "Demo mode is not enabled" }, 403);
  }
  await resetDemoData();
  return c.json({ success: true, data: { message: "Demo data reset" } });
});

// Populate the current database with sample customers/products/invoices.
// Refuses if the database already contains invoices so it can't clobber real data.
settings.post("/seed-sample-data", (c) => {
  const db = getDb();
  const existing = db.query("SELECT COUNT(*) as count FROM invoices").get() as { count: number };
  if (existing.count > 0) {
    return c.json(
      { success: false, error: "Cannot load sample data into a non-empty database" },
      400,
    );
  }
  seedDemoData();
  const customers = db.query("SELECT COUNT(*) as count FROM customers").get() as { count: number };
  const products = db.query("SELECT COUNT(*) as count FROM products").get() as { count: number };
  const invoices = db.query("SELECT COUNT(*) as count FROM invoices").get() as { count: number };
  return c.json({
    success: true,
    data: {
      customers: customers.count,
      products: products.count,
      invoices: invoices.count,
    },
  });
});

export { settings };
