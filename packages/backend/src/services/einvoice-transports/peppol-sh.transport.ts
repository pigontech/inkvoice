// peppol.sh transport driver. Speaks the provider's HTTP API and knows
// nothing about invoices: it receives the structured invoice data (the same
// model the archived UBL XML is built from) and returns receipts / normalised
// webhook results.
//
// HTTP contract (our side of the peppol.sh v1 API, api.peppol.sh/v1/openapi.json):
//
//   Auth:            Authorization: Bearer <PEPPOL_SH_API_KEY>
//   Provision:       POST /v1/companies  → 201 { id, name, tax_id, country }
//                    (lazy: once per install, id cached in the `peppol_company_id`
//                    setting; the caller's company must be KYC'd in the
//                    peppol.sh dashboard before it can send)
//   Identity:        GET /v1/companies/{id} → { peppol_id, ... } before each send;
//                    PATCH /v1/companies/{id} { peppol_id, country, tax_id }
//                    when Settings has another one. A document whose sender is
//                    not the company's Peppol ID is refused (sender_not_registered).
//   Send:            POST /v1/documents
//                    Body: { company_id, idempotency_key, type, number,
//                           issue_date, due_date, currency, buyer_reference,
//                           from: Party, to: Party, lines: LineItem[],
//                           allowances, charges, tax_code, vatex, vatex_note,
//                           payment_means, note, amount_due }
//                    200 → { id, status: "queued"|"sending"|"delivered"|"failed" }
//   Lookup:          GET /v1/lookup/{scheme}:{value}?domain=sml|smk
//                    200 → { participant_id, services: [{ document_type_id, ... }] }
//                    404 → participant not on the network (exists: false)
//   Registration:    NOT exposed by the provider API. peppol.sh registers its
//                    own companies (KYC in the dashboard); the transport throws.
//
//   Webhooks (API 2.1, "Webhooks" in the OpenAPI document; HMAC over the RAW
//   body, so any re-serialisation breaks the signature):
//     Header:  X-Peppol-Signature-V2 = "t=<unix seconds>,v1=<hex>[,v1=<hex>]",
//              v1 = hex(HMAC-SHA256(secret, "<t>.<raw body>")), one v1 per
//              active secret during a rotation. t must be within 5 min.
//              The legacy X-Peppol-Signature (body only, no replay
//              protection) is not accepted.
//     Payload: { id: "evt_…", type: "document.delivered"|"document.failed"|
//                "document.queued"|"document.sending"|…, created_at,
//                data: { document_id, company_id, status, number, error_message } }
//       delivered → status delivered; failed → rejected (detail =
//       error_message); the rest are ignored. The body's `id` is the replay
//       key (it is signed; X-Peppol-Delivery-Id is not).
//     Older payload shapes (top-level document_id; document.received /
//     document.status / participant.status) are still parsed, once the V2
//     signature has been verified.
//
// Endpoint paths are isolated below (one line each) so a provider API change
// is a one-file patch, and the fetch is injected for testability.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getEnv } from "../../utils/env";
import { logger } from "../../utils/logger";
import { cleanIban, type En16931VatGroup, lineTexts, prepareEn16931 } from "../../xml/en16931";
import { ublNote } from "../../xml/ubl-text";
import { getSetting, updateSettings } from "../settings.service";
import {
  type EinvoiceTransport,
  type ParticipantCapability,
  type ParticipantId,
  type ParticipantStatus,
  type RegisterParticipantRequest,
  type RegistrationState,
  type SendContext,
  type SendReceipt,
  type TransmissionStatus,
  TransportHttpError,
  type TransportWebhookRequest,
  type TransportWebhookResult,
} from "./types";

export const PEPPOL_SH_DEFAULT_BASE_URL = "https://api.peppol.sh";
/** Webhook timestamps older/newer than this are rejected (replay guard). */
const WEBHOOK_TIMESTAMP_WINDOW_MS = 5 * 60 * 1000;

// The provider's raw JSON keys are documented above; the mapping functions at
// the bottom of this file own the shape-to-type translation.
const endpoints = {
  companies: () => "/v1/companies",
  company: (id: string) => `/v1/companies/${encodeURIComponent(id)}`,
  documents: () => "/v1/documents",
  lookup: (scheme: string, value: string, domain: string) =>
    `/v1/lookup/${encodeURIComponent(scheme)}:${encodeURIComponent(value)}?domain=${domain}`,
};

interface PeppolShPayload {
  /** Event id (evt_…), inside the signed body. */
  id?: string;
  type?: string;
  /** Documented envelope for document.* events. */
  data?: {
    document_id?: string;
    status?: string;
    error_message?: string | null;
  };
  /** Current event shape (GET /v1/events): delivered/failed/queued/sending/retry. */
  document_id?: string;
  message?: string | null;
  /** Legacy inbound-document shape (document.received). */
  document?: {
    id?: string;
    sender?: { scheme?: string; value?: string };
    file_name?: string;
    content_type?: string;
    xml?: string;
    status?: string;
    detail?: string | null;
  };
  /** Legacy registration shape (participant.status). */
  registration?: { id?: string; status?: string; detail?: string | null };
}

export const peppolShTransport: EinvoiceTransport = {
  id: "peppol-sh",
  label: "peppol.sh",
  networks: ["PEPPOL"],
  // peppol.sh sends only: its API has no way to register a receiver.
  canReceive: false,

  isConfigured: () => !!getEnv().PEPPOL_SH_API_KEY,

  async send(ctx: SendContext): Promise<SendReceipt> {
    const companyId = await ensureCompanyId(ctx);
    const res = await callApi("POST", endpoints.documents(), {
      body: buildDocumentBody(ctx, companyId),
    });
    // The spec returns the Document object directly; tolerate a wrapped
    // { document: ... } as a compat fallback.
    const document = (res.document ?? res) as { id?: string; status?: string };
    if (!document.id) {
      throw new TransportHttpError(
        "Provider response missing document.id",
        res.httpStatus ?? 200,
        res.body,
      );
    }
    const status = normalizeSendStatus(document.status);
    if (status !== "sent") {
      logger.warn(
        { providerStatus: document.status, transmissionId: ctx.transmissionId },
        "Provider accepted document with a non-sent status",
      );
    }
    return { providerMessageId: document.id, status };
  },

  async lookupParticipant(id: ParticipantId): Promise<ParticipantCapability> {
    const res = await callApi("GET", endpoints.lookup(id.scheme, id.value, lookupDomain()), {
      notFoundOk: true,
    });
    if (res.httpStatus === 404) {
      return { exists: false, documentTypes: [], accessPointName: null, servedElsewhere: false };
    }
    const services = Array.isArray(res.services)
      ? (res.services as Array<Record<string, unknown>>)
      : [];
    const documentTypes = services
      .map((s) => mapDocumentType(s.document_type_id, s.document_type_name))
      .filter((t): t is "invoice" | "credit-note" => t !== null);
    // The sandbox only asks that the receiver is registered. Its own test
    // receiver, 0208:1234567894, lists no document types.
    if (services.length === 0 && isSandboxKey()) {
      documentTypes.push("invoice", "credit-note");
    }
    return {
      exists: true,
      documentTypes: [...new Set(documentTypes)],
      accessPointName: null,
      servedElsewhere: false,
    };
  },

  async registerParticipant(_req: RegisterParticipantRequest): Promise<RegistrationState> {
    throw notSupported();
  },

  async getRegistration(): Promise<RegistrationState> {
    throw notSupported();
  },

  async deregisterParticipant(): Promise<void> {
    throw notSupported();
  },

  async parseWebhook(req: TransportWebhookRequest): Promise<TransportWebhookResult> {
    const secret = getEnv().PEPPOL_SH_WEBHOOK_SECRET;
    if (!secret) {
      throw new Error("PEPPOL_SH_WEBHOOK_SECRET is not configured");
    }

    const headers = lowercaseHeaders(req.headers);
    // X-Peppol-Signature-V2: "t=<unix seconds>,v1=<hex>[,v1=<hex>]", one v1 per
    // active secret during a rotation. Its MAC covers "<t>.<raw body>", so a
    // captured delivery cannot be replayed with a fresh timestamp. The legacy
    // X-Peppol-Signature covers the body alone and is deliberately not accepted.
    const parts = (headers["x-peppol-signature-v2"] ?? "").split(",").map((p) => p.trim());
    const timestamp = parts.find((p) => p.startsWith("t="))?.slice(2) ?? "";
    const signatures = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
    if (!/^\d{1,12}$/.test(timestamp) || signatures.length === 0) {
      throw new Error("Missing webhook signature headers");
    }

    // Constant-time compare over the raw body. A re-serialised body would
    // silently fail here, which is why the route hands us the raw text.
    const expected = createHmac("sha256", secret)
      .update(`${timestamp}.${req.rawBody}`)
      .digest("hex");
    if (!signatures.some((sig) => constantTimeEqualHex(expected, sig))) {
      throw new Error("Invalid webhook signature");
    }

    if (Math.abs(Date.now() / 1000 - Number(timestamp)) * 1000 > WEBHOOK_TIMESTAMP_WINDOW_MS) {
      throw new Error("Webhook timestamp outside the 5-minute window");
    }

    let payload: PeppolShPayload;
    try {
      payload = JSON.parse(req.rawBody) as PeppolShPayload;
    } catch {
      throw new Error("Webhook body is not valid JSON");
    }

    // The replay guard keys on something the MAC covers: the event id in the
    // body (stable across the provider's retries), else the body itself. The
    // X-Peppol-Delivery-Id header is not signed, so a fresh one proves nothing.
    const eventId =
      typeof payload.id === "string" && payload.id
        ? payload.id
        : `body:${createHash("sha256").update(req.rawBody).digest("hex")}`;

    // Documented envelope: { id, type: "document.delivered", data: {...} }.
    if (payload.data?.document_id && payload.type?.startsWith("document.")) {
      if (payload.type === "document.delivered" || payload.type === "document.failed") {
        return {
          kind: "status",
          eventId,
          providerMessageId: payload.data.document_id,
          status: payload.type === "document.delivered" ? "delivered" : "rejected",
          detail: payload.data.error_message ?? null,
        };
      }
      return { kind: "ignored", eventId }; // document.queued / document.sending
    }

    // Current event payloads: document.delivered / document.failed.
    if (payload.document_id) {
      if (payload.type === "delivered") {
        return {
          kind: "status",
          eventId,
          providerMessageId: payload.document_id,
          status: "delivered",
          detail: payload.message ?? null,
        };
      }
      if (payload.type === "failed") {
        return {
          kind: "status",
          eventId,
          providerMessageId: payload.document_id,
          status: "rejected",
          detail: payload.message ?? null,
        };
      }
      return { kind: "ignored", eventId }; // queued / sending / retry
    }

    // Legacy inbound-document shape (document.received) — receive path.
    if (payload.type === "document.received" && payload.document?.id) {
      return {
        kind: "document",
        eventId,
        providerMessageId: payload.document.id,
        sender: {
          scheme: payload.document.sender?.scheme ?? "",
          value: payload.document.sender?.value ?? "",
        },
        fileName: payload.document.file_name ?? "einvoice.xml",
        contentType: payload.document.content_type ?? "application/xml",
        xml: payload.document.xml ?? "",
      };
    }
    // Legacy delivery-status shape (document.status).
    if (payload.type === "document.status" && payload.document?.id) {
      const status = normalizeStatus(payload.document.status);
      if (status !== "delivered" && status !== "rejected") {
        return { kind: "ignored", eventId };
      }
      return {
        kind: "status",
        eventId,
        providerMessageId: payload.document.id,
        status,
        detail: payload.document.detail ?? null,
      };
    }
    if (payload.type === "participant.status" && payload.registration?.id) {
      return {
        kind: "participant",
        eventId,
        providerRef: payload.registration.id,
        status: normalizeParticipantStatus(payload.registration.status),
        detail: payload.registration.detail ?? null,
      };
    }

    logger.debug({ type: payload.type }, "Ignoring unknown peppol.sh webhook type");
    return { kind: "ignored", eventId };
  },
};

// ---------- helpers ----------

interface ApiCallOptions {
  idempotencyKey?: string;
  body?: unknown;
  /** 404 → return { status: 404 } instead of throwing (lookup miss). */
  notFoundOk?: boolean;
}

async function callApi(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  opts: ApiCallOptions = {},
): Promise<Record<string, unknown> & { httpStatus?: number; body?: string }> {
  const env = getEnv();
  const base = env.PEPPOL_SH_BASE_URL.replace(/\/$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.PEPPOL_SH_API_KEY}`,
    Accept: "application/json",
  };
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = {};
    }
    if (!res.ok && !(opts.notFoundOk && res.status === 404)) {
      const reason = (json.error as { message?: string } | undefined)?.message;
      throw new TransportHttpError(
        `peppol.sh ${method} ${path} failed (${res.status})${reason ? `: ${reason}` : ""}`,
        res.status,
        text.slice(0, 4000),
      );
    }
    return { ...json, httpStatus: res.status, body: text.slice(0, 4000) };
  } catch (err) {
    if (err instanceof TransportHttpError) throw err;
    // fetch threw: network failure or timeout. No status code → retryable.
    throw new TransportHttpError(
      err instanceof Error ? err.message : "Network error calling peppol.sh",
      null,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The sender company's provider-side id. The company is made once per install
 * and keeps the Peppol ID of that day, so it gets the current one when the
 * sender identity in Settings has changed.
 */
async function ensureCompanyId(ctx: SendContext): Promise<string> {
  const supplier = ctx.data.supplier;
  const cached = getSetting("peppol_company_id");
  if (cached) {
    const peppolId = `${ctx.sender.scheme}:${ctx.sender.value}`;
    const company = await callApi("GET", endpoints.company(cached));
    if (String(company.peppol_id ?? "").toLowerCase() !== peppolId.toLowerCase()) {
      // The provider checks the new one against the country and the VAT ID.
      await callApi("PATCH", endpoints.company(cached), {
        body: {
          peppol_id: peppolId,
          country: supplier.country ?? undefined,
          tax_id: supplier.tax_id ?? undefined,
        },
      });
      logger.info({ companyId: cached }, "Changed the Peppol ID of the peppol.sh company");
    }
    return cached;
  }

  const res = await callApi("POST", endpoints.companies(), {
    body: {
      name: supplier.name || "Inkvoice",
      peppol_id: `${ctx.sender.scheme}:${ctx.sender.value}`,
      tax_id: supplier.tax_id ?? undefined,
      country: supplier.country ?? undefined,
      address:
        supplier.city || supplier.street
          ? {
              street: supplier.street ?? undefined,
              city: supplier.city ?? undefined,
              postal_code: supplier.postal_code ?? undefined,
            }
          : undefined,
    },
  });
  const companyId = typeof res.id === "string" ? res.id : null;
  if (!companyId) {
    throw new TransportHttpError(
      "Provider response missing company.id",
      res.httpStatus ?? 200,
      res.body,
    );
  }
  updateSettings({ peppol_company_id: companyId });
  logger.info({ companyId }, "Provisioned peppol.sh company");
  return companyId;
}

/** DocumentCreate body for POST /v1/documents (JSON-in; the provider builds UBL). */
function buildDocumentBody(ctx: SendContext, companyId: string): Record<string, unknown> {
  const d = ctx.data;
  // Credit notes in positive amounts, the document discount split per VAT rate.
  const doc = prepareEn16931(d);
  // Between two German companies Peppol asks for a contact and payment
  // details (DE-R-001, -005, -006, -007).
  const german = [d.supplier.country, d.customer.country].every((c) => c?.toUpperCase() === "DE");
  // The request has no payment terms, and the customer has to know of a discount.
  const note = [...lineTexts(d).document, d.notes, d.early_payment?.text]
    .filter(Boolean)
    .join("\n");
  return {
    company_id: companyId,
    idempotency_key: ctx.transmissionId,
    type: ctx.documentType === "credit-note" ? "credit_note" : "invoice",
    number: d.invoice_number,
    issue_date: d.issue_date,
    due_date: d.due_date ?? undefined,
    currency: d.currency || "EUR",
    // The Leitweg-ID of a German public buyer, else the invoice number as in
    // XRechnung. Without one the provider writes "Unknown".
    buyer_reference:
      d.customer.leitweg_id ||
      (ctx.receiver.scheme === "0204" ? ctx.receiver.value : d.invoice_number),
    from: {
      name: d.supplier.name,
      tax_id: doc.sellerVatId ?? d.supplier.tax_number ?? undefined,
      peppol_id: `${ctx.sender.scheme}:${ctx.sender.value}`,
      address: {
        street: d.supplier.street ?? undefined,
        city: d.supplier.city ?? undefined,
        postal_code: d.supplier.postal_code ?? undefined,
        country: d.supplier.country ?? undefined,
      },
      email: d.supplier.email ?? undefined,
      // Refused without an email, which hides what else is missing.
      contact_name: german && d.supplier.email ? d.supplier.name : undefined,
      phone: (german && d.supplier.phone) || undefined,
    },
    to: {
      name: d.customer.name,
      tax_id: doc.buyerVatId ?? d.customer.tax_number ?? undefined,
      peppol_id: `${ctx.receiver.scheme}:${ctx.receiver.value}`,
      address: {
        street: d.customer.address_line1 ?? undefined,
        city: d.customer.city ?? undefined,
        postal_code: d.customer.postal_code ?? undefined,
        country: d.customer.country ?? undefined,
      },
      email: d.customer.email ?? undefined,
    },
    lines: doc.lines.map((l) => ({
      // It has no note for a line either.
      description: [l.name, l.note].filter(Boolean).join("\n"),
      quantity: l.quantity,
      unit: mapUnitCode(l.unit),
      unit_price: l.price,
      tax_rate: l.rate,
    })),
    allowances: discountShares(doc.groups.filter((g) => g.allowance > 0)),
    // The share of a rate whose lines add up to less than zero.
    charges: discountShares(doc.groups.filter((g) => g.allowance < 0)),
    ...vatCategory(doc.groups),
    payment_means: german
      ? {
          method: "bank_transfer",
          iban: cleanIban(d.supplier.iban) || undefined,
          bic: d.supplier.bic?.replace(/\s+/g, "") || undefined,
          reference: d.invoice_number,
        }
      : undefined,
    note: note ? ublNote(note) : undefined,
    // Only for an invoice already paid in part or in full; it is the total otherwise.
    amount_due: doc.prepaid ? doc.due : undefined,
  };
}

/**
 * The document's VAT category and exemption reason. The provider takes one
 * category per document, so an invoice it can't express is refused here
 * rather than sent as something else.
 */
function vatCategory(groups: En16931VatGroup[]) {
  // Without one the provider uses S, or Z when every line is zero-rated.
  if (groups.every((g) => g.category === "S" || g.category === "Z")) return {};
  const [first] = groups;
  if (groups.some((g) => g.category !== first.category)) {
    throw new TransportHttpError(
      "peppol.sh takes one VAT category per document. Put exempt and reverse charge lines on an invoice of their own.",
      422,
    );
  }
  if (first.category === "K") {
    throw new TransportHttpError(
      "peppol.sh can't send an intra-community supply (VAT category K): its API has no delivery address. Send this invoice by email instead.",
      422,
    );
  }
  return {
    tax_code: first.category,
    vatex: first.exemptionCode ?? undefined,
    vatex_note: first.exemptionReason ?? undefined,
  };
}

function discountShares(groups: En16931VatGroup[]) {
  if (groups.length === 0) return undefined;
  return groups.map((g) => ({
    amount: Math.abs(g.allowance),
    reason: "Discount",
    tax_rate: g.rate,
  }));
}

/** A sandbox key only ever reaches the provider's sandbox, which delivers nothing. */
function isSandboxKey(): boolean {
  return getEnv().PEPPOL_SH_API_KEY.startsWith("ps_test_");
}

/**
 * Which SMP domain to query: smk (test) or sml (production). The sandbox looks
 * receivers up in sml. With a live key, Test stays on smk, where real
 * receivers are not found, so nothing goes out for real.
 */
function lookupDomain(): string {
  return getSetting("peppol_environment") === "test" && !isSandboxKey() ? "smk" : "sml";
}

/** Map the provider's full document-type ids to our vocabulary. */
function mapDocumentType(id: unknown, name: unknown): "invoice" | "credit-note" | null {
  const haystack = `${String(id ?? "")} ${String(name ?? "")}`.toLowerCase();
  if (haystack.includes("credit")) return "credit-note";
  if (haystack.includes("invoice")) return "invoice";
  return null;
}

function mapUnitCode(unit: string): string {
  const map: Record<string, string> = {
    piece: "C62",
    hour: "HUR",
    day: "DAY",
    kg: "KGM",
    meter: "MTR",
    distance_km: "KMT",
    distance_mi: "SMI",
    lump_sum: "LS",
    month: "MON",
  };
  return map[unit] || "C62";
}

function normalizeSendStatus(raw: string | undefined): TransmissionStatus {
  const s = (raw ?? "").toLowerCase();
  if (s === "delivered") return "delivered";
  if (s === "failed") return "failed";
  return "sent"; // queued / sending / sent → accepted, delivery pending
}

function normalizeStatus(raw: string | undefined): TransmissionStatus {
  const s = (raw ?? "").toLowerCase();
  if (["sent", "delivered", "rejected"].includes(s)) return s as TransmissionStatus;
  return "sent";
}

function normalizeParticipantStatus(raw: string | undefined): ParticipantStatus {
  const s = (raw ?? "").toLowerCase();
  if (["kyc_pending", "active", "conflict", "rejected", "suspended", "deregistered"].includes(s)) {
    return s as ParticipantStatus;
  }
  return "kyc_pending";
}

function notSupported(): TransportHttpError {
  return new TransportHttpError(
    "peppol.sh no longer exposes participant registration through its API; register the company's participant in the peppol.sh dashboard.",
    404,
  );
}

function lowercaseHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = v;
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length !== bb.length || ab.length === 0) return false;
  return timingSafeEqual(ab, bb);
}
