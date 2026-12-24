import {
  constructWebhookEvent,
  createCheckoutSession,
  isStripeConfigured,
  processStripeEvent,
  chargeOffSession as stripeChargeOffSession,
} from "../stripe.service";
import type {
  CheckoutContext,
  OffSessionContext,
  OffSessionResult,
  PaymentGateway,
  WebhookRequest,
  WebhookResult,
} from "./types";

// Adapter that exposes the existing Stripe service through the gateway
// interface. The exported functions of `stripe.service.ts` keep their
// signatures so a downstream overlay, which imports it directly, keeps working.
export const stripeGateway: PaymentGateway = {
  id: "stripe",
  label: "Stripe",
  supportsAutoBill: true,

  isConfigured: isStripeConfigured,

  createCheckout(ctx: CheckoutContext): Promise<{ url: string }> {
    return createCheckoutSession({
      invoiceId: ctx.invoiceId,
      shareToken: ctx.shareToken,
      amount: ctx.amount,
      cashDiscount: ctx.cashDiscount,
      currency: ctx.currency,
      customerEmail: ctx.customerEmail,
      // Stripe puts the id in. With it finishCheckout() books the payment when
      // the customer is back, whether or not a message from Stripe arrives.
      successUrl: `${ctx.successUrl}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: ctx.cancelUrl,
      save_card: ctx.save_card,
      customerId: ctx.customerId,
      consentText: ctx.consentText,
    });
  },

  async handleWebhook({ rawBody, headers }: WebhookRequest): Promise<WebhookResult> {
    const signature = headers["stripe-signature"];
    if (!signature) throw new Error("Missing stripe-signature header");

    const event = await constructWebhookEvent(rawBody, signature);
    return processStripeEvent(event);
  },

  chargeOffSession(ctx: OffSessionContext): Promise<OffSessionResult> {
    return stripeChargeOffSession(ctx);
  },
};
