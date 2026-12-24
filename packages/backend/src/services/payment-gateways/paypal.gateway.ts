import { todayIso } from "../../utils/date";
import { getEnv } from "../../utils/env";
import {
  logUnrecordedGatewayPayment,
  PAYPAL_NOTE,
  type RecordPaymentResult,
  recordGatewayPayment,
} from "../payment.service";
import { BY_CLIENT, paymentMade } from "../payment-follow-up.service";
import type { CheckoutContext, PaymentGateway, WebhookRequest, WebhookResult } from "./types";

// PayPal integration via the Orders v2 API. The flow mirrors Stripe Checkout:
//   1. createCheckout() creates an order and returns its `approve` link.
//   2. The payer approves on PayPal and is redirected back to the invoice.
//   3. PayPal fires a CHECKOUT.ORDER.APPROVED webhook; handleWebhook() verifies
//      it, captures the order, and records the payment.
// Capturing inside the webhook keeps confirmation server-side and is naturally
// idempotent — a retried webhook hits "order already captured" and records
// nothing further.

// --- Pure helpers (no network; unit-tested) -------------------------------

export function paypalBaseUrl(environment: string): string {
  return environment === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
}

/** PayPal requires amounts as a string with exactly two decimal places. */
export function formatAmount(amount: number): string {
  return amount.toFixed(2);
}

const DISCOUNT = ";discount=";

export function buildOrderBody(ctx: CheckoutContext) {
  return {
    intent: "CAPTURE" as const,
    purchase_units: [
      {
        reference_id: ctx.invoiceId,
        // The one field for data of ours. PayPal sends it back with the event.
        custom_id: ctx.cashDiscount
          ? `${ctx.shareToken}${DISCOUNT}${formatAmount(ctx.cashDiscount)}`
          : ctx.shareToken,
        amount: {
          currency_code: ctx.currency.toUpperCase(),
          value: formatAmount(ctx.amount),
        },
      },
    ],
    application_context: {
      return_url: ctx.successUrl,
      cancel_url: ctx.cancelUrl,
      user_action: "PAY_NOW" as const,
      shipping_preference: "NO_SHIPPING" as const,
    },
  };
}

export function extractApproveUrl(order: { links?: Array<{ rel: string; href: string }> }): string {
  const link = order.links?.find((l) => l.rel === "approve");
  if (!link) throw new Error("PayPal order has no approval link");
  return link.href;
}

/** The invoice id is carried in the order's purchase_unit reference_id. */
export function extractInvoiceId(event: {
  resource?: { purchase_units?: Array<{ reference_id?: string }> };
}): string | null {
  return event.resource?.purchase_units?.[0]?.reference_id ?? null;
}

/** The early-payment discount in the custom_id an order was made with, else 0. */
export function extractDiscount(customId: string | undefined): number {
  return Number(customId?.split(DISCOUNT)[1]) || 0;
}

export function extractCapture(captureResponse: {
  purchase_units?: Array<{
    payments?: {
      captures?: Array<{ id: string; amount: { value: string }; custom_id?: string }>;
    };
  }>;
}): { amount: number; captureId: string; customId?: string } | null {
  const capture = captureResponse.purchase_units?.[0]?.payments?.captures?.[0];
  if (!capture) return null;
  return {
    amount: Number.parseFloat(capture.amount.value),
    captureId: capture.id,
    ...(capture.custom_id ? { customId: capture.custom_id } : {}),
  };
}

export function isAlreadyCaptured(errorBody: { details?: Array<{ issue?: string }> }): boolean {
  return (errorBody.details ?? []).some((d) => d.issue === "ORDER_ALREADY_CAPTURED");
}

// --- Networked PayPal client ----------------------------------------------

async function getAccessToken(): Promise<string> {
  const env = getEnv();
  const credentials = btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_SECRET}`);
  const res = await fetch(`${paypalBaseUrl(env.PAYPAL_ENV)}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error(`PayPal auth failed (${res.status})`);
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

async function paypalFetch(
  path: string,
  token: string,
  body?: object | string,
): Promise<{ ok: boolean; status: number; data: any }> {
  const env = getEnv();
  const res = await fetch(`${paypalBaseUrl(env.PAYPAL_ENV)}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function verifyWebhookSignature(
  headers: Record<string, string>,
  rawBody: string,
  token: string,
): Promise<boolean> {
  const env = getEnv();
  const fields = JSON.stringify({
    transmission_id: headers["paypal-transmission-id"],
    transmission_time: headers["paypal-transmission-time"],
    cert_url: headers["paypal-cert-url"],
    auth_algo: headers["paypal-auth-algo"],
    transmission_sig: headers["paypal-transmission-sig"],
    webhook_id: env.PAYPAL_WEBHOOK_ID,
  });
  // The event goes back exactly as it came: written anew, a letter that PayPal
  // had escaped would look different and the check would fail.
  const { ok, data } = await paypalFetch(
    "/v1/notifications/verify-webhook-signature",
    token,
    `${fields.slice(0, -1)},"webhook_event":${rawBody}}`,
  );
  return ok && data.verification_status === "SUCCESS";
}

// --- Gateway implementation -----------------------------------------------

export const paypalGateway: PaymentGateway = {
  id: "paypal",
  label: "PayPal",

  isConfigured(): boolean {
    const env = getEnv();
    return !!(env.PAYPAL_CLIENT_ID && env.PAYPAL_SECRET && env.PAYPAL_WEBHOOK_ID);
  },

  async createCheckout(ctx: CheckoutContext): Promise<{ url: string }> {
    const token = await getAccessToken();
    const { ok, status, data } = await paypalFetch(
      "/v2/checkout/orders",
      token,
      buildOrderBody(ctx),
    );
    if (!ok) throw new Error(`PayPal order creation failed (${status})`);
    return { url: extractApproveUrl(data) };
  },

  async handleWebhook({ rawBody, headers }: WebhookRequest): Promise<WebhookResult> {
    const event = JSON.parse(rawBody) as {
      event_type?: string;
      resource?: {
        id?: string;
        purchase_units?: Array<{ reference_id?: string; custom_id?: string }>;
      };
    };

    if (event.event_type !== "CHECKOUT.ORDER.APPROVED") {
      return { handled: false, recorded: false };
    }

    const token = await getAccessToken();
    const verified = await verifyWebhookSignature(headers, rawBody, token);
    if (!verified) throw new Error("PayPal webhook signature verification failed");

    const invoiceId = extractInvoiceId(event);
    const orderId = event.resource?.id;
    if (!invoiceId || !orderId) return { handled: true, recorded: false };

    const capture = await paypalFetch(`/v2/checkout/orders/${orderId}/capture`, token);
    if (!capture.ok) {
      // A retried webhook for an already-captured order is expected — no-op.
      if (isAlreadyCaptured(capture.data)) return { handled: true, recorded: false };
      throw new Error(`PayPal capture failed (${capture.status})`);
    }

    const result = extractCapture(capture.data);
    if (!result) return { handled: true, recorded: false };

    let recorded: RecordPaymentResult;
    try {
      recorded = recordGatewayPayment(
        invoiceId,
        {
          amount: result.amount,
          payment_date: todayIso(),
          method: "card",
          reference: result.captureId,
          notes: PAYPAL_NOTE,
        },
        extractDiscount(event.resource?.purchase_units?.[0]?.custom_id ?? result.customId),
      );
    } catch (err) {
      // Same capture id already booked (a redelivery that raced the first):
      // already recorded, as for Stripe.
      if ((err as { code?: string } | null)?.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return { handled: true, recorded: false };
      }
      throw err;
    }
    if (!recorded.success) {
      // The order is already captured, so the money has moved.
      logUnrecordedGatewayPayment({
        invoiceId,
        gateway: "PayPal",
        amount: result.amount,
        reference: result.captureId,
        error: recorded.error,
      });
      return { handled: true, recorded: false };
    }
    paymentMade({ invoiceId, payment: recorded.data, settled: recorded.settled }, BY_CLIENT);
    return { handled: true, recorded: true };
  },
};
