# Online Payments

Accept payments directly from invoice links using **Stripe** or **PayPal**. Customers click a **Pay now** button on their shared invoice page and complete payment through the gateway's hosted checkout.

You can enable either gateway or both. Each is configured with its own credentials (below) and turned on per workspace under **Settings → Payments** once its credentials are set. When more than one is enabled, the customer chooses which to pay with on the invoice page.

Settings → Payments shows for each gateway whether its keys were found. Its **Setup** section lists the environment variables, the webhook URL and the webhook events, each with a copy button; it starts open while keys are missing, and a gateway without keys can't be switched on.

## Stripe

### 1. Create a Stripe Account

Sign up at [stripe.com](https://stripe.com) if you don't have an account.

### 2. Get Your API Keys

From the Stripe Dashboard, go to **Developers > API Keys** and copy:

- **Publishable key** (`pk_...`)
- **Secret key** (`sk_...`)

### 3. Configure Webhook

Create a webhook endpoint in the Stripe Dashboard:

- **URL**: `https://your-domain.com/api/v1/webhooks/stripe`
- **Events**: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `payment_intent.succeeded` and `payment_intent.payment_failed` (the last four are needed for SEPA Direct Debit, which settles days later)
- Copy the **Signing secret** (`whsec_...`)

### 4. Set Environment Variables

```bash
STRIPE_SECRET_KEY=sk_live_...
STRIPE_PUBLISHABLE_KEY=pk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

## PayPal

### 1. Create a PayPal App

In the [PayPal Developer Dashboard](https://developer.paypal.com), create a REST app and copy its **Client ID** and **Secret**.

### 2. Configure Webhook

Add a webhook to the app:

- **URL**: `https://your-domain.com/api/v1/webhooks/paypal`
- **Event**: `CHECKOUT.ORDER.APPROVED`
- Copy the **Webhook ID** — Inkvoice uses it to verify webhook signatures

### 3. Set Environment Variables

```bash
PAYPAL_CLIENT_ID=...
PAYPAL_SECRET=...
PAYPAL_WEBHOOK_ID=...
PAYPAL_ENV=live   # or "sandbox" (default) for testing
```

## How It Works

1. You publish an invoice and share the link with your customer
2. The customer opens the link and clicks **Pay now** (choosing a gateway if more than one is enabled)
3. They're redirected to Stripe Checkout or PayPal to complete payment
4. On successful payment, the gateway's webhook marks the invoice as paid automatically
5. Both you and the customer see the updated status

## Payment Flow

```
Customer opens invoice link
  → Clicks "Pay now"
  → Stripe / PayPal checkout created
  → Customer completes payment on the gateway
  → Gateway sends webhook to Inkvoice
  → Invoice marked as paid
  → Customer redirected back to the invoice
```

## Partial Payments

Online payments through the public invoice link always pay everything that is still open, less an early payment discount that can still be taken. For partial payments, use the **Record payment** action from the invoice detail page in the admin UI.

## Early Payment Discount

While an invoice offers an [early payment discount](./invoices.md#early-payment-discount-skonto), Stripe and PayPal take the reduced amount. The invoice link and the customer portal show both amounts and the last day.

The amount is fixed when the customer starts to pay. A payment started on the last day settles the invoice also when the gateway confirms it later, such as a SEPA debit. If something else was paid in the meantime, the discount is never more than what is still open.

## One Payment for Several Invoices

When a customer pays several invoices with one transfer or cheque, tick the invoices on the **Invoices** list and click **Record payment**. Enter the amount received and how much of it goes to each invoice (it is filled in oldest invoice first). The shares must add up to the amount received: a payment that is more than the invoices need is refused.

- The invoices must be open (sent, partly paid or overdue), belong to one customer and be in one currency. The button is greyed out, with the reason in its tooltip, when the selection does not fit.
- Each invoice gets its own payment, so each shows in its payment history and settles on its own. The payments share one id, and every invoice's history says which others the payment also covered.
- Deleting one of them deletes the whole payment from every invoice it covered, so no money is left without an invoice. While one of these invoices is in the trash, restore it first.
- While an invoice offers an [early payment discount](./invoices.md#early-payment-discount-skonto), the dialog says what settles it and until when. A share of exactly that amount, in time, settles the invoice with the discount. To record such an amount without the discount, use **Record payment** on the invoice itself.
- The box in the dialog decides whether the customer gets a [confirmation email](#payment-confirmations) for each invoice.

## Payment Confirmations

Inkvoice can email the customer when a payment arrives: what you received, when and how, and what is still open. It is off until you tick **Email customers when a payment arrives** under **Settings → Reminders**, and needs [outgoing email](/guide/configuration).

- **Payments you record** start with the box **Email a confirmation to** ticked when the setting is on, and you can change it for each payment. The same box is in the **Mark paid** dialog of an invoice with something open, in **Mark paid** for several invoices and on the bank import page. It shows only when email is set up, the customer has an address and your role may send invoices.
- **Online payments** and payments taken by **Auto-bill** follow the setting. A payment gets one automatic confirmation, even when Stripe or PayPal reports it twice.
- **Customer credit** used on an invoice is no money received, so the box starts unticked for it and nothing goes out on its own.

The confirmation goes to the addresses the invoice goes to, in the language of the invoice, else of the customer, else of your **Region** setting, with a button that opens the invoice when it is published. The payment's reference and notes are yours and never in it. You can write your own subject and text under **Settings → Email → Email templates**.

Credit notes, an early-payment discount and earlier payments each get a line of their own, so that the lines add up to what is still open.

The payment history on the invoice shows under each payment when its confirmation went out and to whom, or why it didn't. The mail button next to a payment sends it, also a second time. An email that fails never undoes the payment. When three in a row fail while several invoices are marked paid at once, Inkvoice stops and leaves the rest for you to send by hand.

It carries no attachment, with one exception: when Auto-bill charged an invoice that never went out by email, the confirmation brings the invoice. With **Auto-send** on too, that email goes out even while the setting is off (see [Recurring Invoices](./recurring.md#how-it-works)).

Stripe can email its own receipt to customers (in the Stripe Dashboard, under the customer email settings). With both on, a customer who pays online gets two emails.

## Saved Cards and Auto-Billing

This is currently a Stripe-only capability, PayPal checkout does not support it.

### Saving a card at checkout

When a customer pays an invoice through Stripe Checkout, they see a "save this card" option alongside the consent text they are agreeing to. If they tick it, Inkvoice stores the card's display details (brand, last 4 digits, expiry) and a Stripe reference token, never the card number itself, for future charges. They can review and remove their saved cards at any time from their client portal (`/portal/:token`), and an admin can do the same from the customer's page in the admin app. Removing a card revokes it at Stripe as well as locally.

A customer's saved card is what makes the **Auto-bill** toggle on a recurring invoice profile (see Recurring Invoices) usable: the toggle stays disabled until the selected customer has at least one saved card.

Turning Stripe off under **Settings → Payments** (the same switch that hides the **Pay now** button and blocks the public pay endpoint) also stops auto-billing: a recurring profile with Auto-bill on is skipped rather than charged while the gateway is disabled, and the customer is emailed a payment link as if the charge had failed, exactly like a saved card that stops working.

### Retry schedule

If an automatic charge is declined for a retryable reason (for example insufficient funds), Inkvoice retries it, for three attempts in total: the initial attempt when the invoice is generated, a second attempt 1 day after that if it was declined, and a third attempt 3 days after the second if that one was declined too. Once the third attempt also fails, the failure is treated as final and the customer is emailed a payment link so they can pay by hand.

### Strong Customer Authentication and hard declines

Some charges cannot succeed without the customer present, most commonly a bank requiring Strong Customer Authentication (SCA), and some declines are permanent (an expired or blocked card, for instance). Both are treated as final on the very first attempt: there is no retry schedule for them, since retrying would not change the outcome. The customer is immediately emailed a payment link so they can complete the payment themselves, with SCA if required.

### Environment variables and settings

- `PUBLIC_BASE_URL`: the public URL Inkvoice uses to build the payment link it emails a customer after a failed or non-retryable auto-bill charge. Set this to your instance's public URL if it is not already configured for outgoing email links generally.
- `notify_on_auto_bill_failure`: a business setting (off by default) that, when enabled, also emails the company's own address on a terminal (non-retryable) failed or unrecorded auto-bill charge, in addition to the customer's payment-link email. It is in the language of your **Region** setting. A soft decline with retries still pending does not notify. A successful charge does not email you either: it shows in the notifications, and the customer gets a [payment confirmation](#payment-confirmations) when those are on.

### SEPA Direct Debit

Customers in the euro area can pay from their bank account instead of a card. Turn on SEPA Direct Debit in your Stripe Dashboard (Settings, Payment methods), then tick **Offer SEPA Direct Debit on euro invoices** under **Settings → Payments**. Stripe Checkout then offers it next to cards on every invoice in euros, and shows the customer the mandate text they agree to. Invoices in other currencies stay card only.

Your Stripe webhook must also send `checkout.session.async_payment_succeeded`, `payment_intent.succeeded` and `payment_intent.payment_failed` (see the events list above). Without them a debit never leaves processing and the invoice is never marked paid. When you tick the setting, Inkvoice checks your Stripe account and warns you if SEPA Direct Debit is not active there or if no enabled webhook endpoint sends these events. A restricted key may not be allowed to read either; the warning then says it could not check. If SEPA Direct Debit is ticked here but not active in Stripe, Checkout offers cards only, so customers can still pay.

A debit takes about 5 business days to settle, so:

- **The invoice is marked paid only when Stripe reports `payment_intent.succeeded`.** Until then the invoice shows **Payment processing**, the public invoice page tells the customer their payment is processing, and no second payment can be started for it.
- **A saved mandate works like a saved card.** If the customer ticks the box to save their details, the mandate shows in the client portal as "SEPA Direct Debit, account ending 1234" and a recurring profile with **Auto-bill** on collects by direct debit. Each debit is shown as processing until it settles.
- **A failed debit** (for example insufficient funds) leaves the invoice open. An auto-billed one is retried on the schedule above.
- **A revoked mandate** (Stripe failure code `debit_not_authorized`, the customer cancelled the mandate at their bank) is never retried. Inkvoice forgets the mandate and emails the customer the invoice with a request to pay it and save their details again, which sets up a new mandate.

### Chargebacks

Auto-billing charges the customer's card through your own Stripe account. Chargeback liability, and any dispute process that follows one, sits with the merchant operating that Stripe account, the same as it would for any other Stripe charge you take. Inkvoice does not handle disputes on your behalf.

## Testing

- **Stripe** — use test-mode keys (`sk_test_...`, `pk_test_...`) and Stripe's [test card numbers](https://stripe.com/docs/testing#cards).
- **PayPal** — leave `PAYPAL_ENV=sandbox` and use sandbox app credentials with a [sandbox test account](https://developer.paypal.com/tools/sandbox/accounts/) to simulate payments.
