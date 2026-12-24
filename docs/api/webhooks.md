# Webhooks

Inkvoice can tell your own service, or a Slack channel, when something happens:
an invoice is paid, a quote is accepted, a customer is added. Set webhooks up
under **Settings → API and webhooks → Outgoing webhooks**. The address has to be
a public `https://` one. Each webhook picks the events it wants:

| Event | Fires when |
| --- | --- |
| `invoice.created` | An invoice is created or duplicated |
| `invoice.sent` | An invoice is sent or marked as sent |
| `invoice.viewed` | The customer opens the invoice link |
| `invoice.paid` | An invoice is settled: marked as paid, or paid in full by a recorded, online, automatic or imported payment, or by a credit note or a small difference written off for the rest after a partial payment. Not for a partial payment |
| `invoice.overdue` | An invoice with something left to pay passes its due date (checked hourly and whenever invoices are listed) |
| `invoice.voided` | An invoice is voided |
| `invoice.auto_bill_failed` | An automatic card or SEPA charge fails |
| `payment.received` | A payment is recorded, by hand, online, automatically or from a bank statement, also a partial one. Not when a customer's credit is used up |
| `quote.accepted` | A quote is accepted, by the customer or in Inkvoice. For a quote with [optional lines](./quotes.md#optional-lines), `chosen_options` lists the ones that were taken |
| `quote.rejected` | A quote is rejected, by the customer or in Inkvoice |
| `customer.created` | A customer is added, in Inkvoice or over the API. Not for an import |
| `einvoice.transmitted` | An e-invoice is handed to the e-invoicing network |
| `einvoice.delivered` | The network confirms delivery |
| `einvoice.rejected` | The recipient or the network rejects the e-invoice |
| `einvoice.failed` | Sending an e-invoice failed for good |
| `einvoice.received` | An e-invoice arrives in the inbox |

The **Slack** preset posts a readable `{ "text" }` message to a Slack incoming
webhook. The rest of this page is about the **Generic JSON** preset.

## What is sent

Each event is one `POST` with a JSON body:

```http
POST /inkvoice HTTP/1.1
Content-Type: application/json
X-Inkvoice-Delivery: 7c1f0f1f6b7f4a0c9e2d5b8a3c6e9f10
X-Inkvoice-Signature: sha256=5b0f8c7d...

{
  "event": "payment.received",
  "data": {
    "payment_id": "8f14e45fceea167a5a36dedd4bea2543",
    "invoice_id": "c9f0f895fb98ab9159f51fd0297e236d",
    "invoice_number": "INV-2026-0042",
    "amount": 250,
    "currency": "EUR",
    "method": "bank_transfer",
    "payment_date": "2026-12-05",
    "payment_group_id": null,
    "surcharge_amount": 0,
    "customer_name": "Ada Ltd",
    "action": "payment.received"
  },
  "timestamp": "2026-12-05T09:30:00.000Z"
}
```

`data` holds the ids and a few basics, and `action` in it repeats the event. If
the invoice, quote or new customer has custom fields, they are in
`custom_fields`. Read the rest over the [REST API](/api/integrations), for example with
`GET /api/v1/invoices/:id`. New fields can be added, so ignore those you don't
know.

When [one payment covers several invoices](/api/invoices#record-one-payment-for-several-invoices),
there is one `payment.received` per invoice, each with its share in `amount`, and all of them have
the same `payment_group_id`. It is `null` for any other payment.

`surcharge_amount` is the [card fee](/features/payments#card-fee) that the customer paid on top of
`amount`, and `0` without one.

**Send test** posts a `webhook.test` event, even while the webhook is off.

## Checking the signature

Anyone who knows your address can post to it. The signature shows that a request
comes from your Inkvoice and that nobody changed it on the way: it is the
HMAC-SHA256 of the raw body, with the webhook's signing secret as the key, in
hex. You see the secret once, when you add the webhook. The key button next to a
webhook makes a new one, which counts from the next request on. A webhook from
before version 0.9.0 has a secret too: make a new one to see it.

Take the body as it arrived, before you parse it, and compare in constant time.

::: code-group

```js [Node.js]
import { createHmac, timingSafeEqual } from "node:crypto";

export function isFromInkvoice(rawBody, header, secret) {
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(header ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}
```

```python [Python]
import hashlib
import hmac


def is_from_inkvoice(raw_body: bytes, header: str | None, secret: str) -> bool:
    digest = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(f"sha256={digest}", header or "")
```

```php [PHP]
function isFromInkvoice(string $rawBody, ?string $header, string $secret): bool
{
    return hash_equals('sha256=' . hash_hmac('sha256', $rawBody, $secret), $header ?? '');
}
```

:::

## Answers and retries

Answer with any `2xx` status within 10 seconds, and do longer work afterwards.
Everything else counts as failed.

A redirect counts as failed too. Inkvoice doesn't follow it and doesn't send the
delivery again by itself, as the answer would be the same: enter the address it
leads to. A Google Apps Script always answers with a redirect after it has run, so
its deliveries show as failed although they arrived.

Any other failed delivery is sent again after 30 seconds, 5 minutes, 1 hour, 6 hours and
24 hours. After the sixth attempt it is given up. You can send it again yourself
from the webhook's recent deliveries, where each one is kept for 30 days with the
last answer.

- **The same event can arrive twice**, for example when your answer got lost. All
  attempts have the same `X-Inkvoice-Delivery`, so remember the ones you have
  handled.
- **Events can arrive out of order** when one had to be sent again. `timestamp`
  says when it happened.
- A webhook gets one request at a time, and a slow receiver holds up only its own
  events.
- While a webhook is off, nothing new is noted down for it. What already waited
  goes out once it is on again, if that is within two days.

## Managing webhooks over the API

For owners and Admins, with the token rules of the
[REST API](/api/integrations):

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/v1/outgoing-webhooks/events` | The events there are |
| `GET` | `/api/v1/outgoing-webhooks` | All webhooks, without their secrets |
| `POST` | `/api/v1/outgoing-webhooks` | Adds one from `name`, `url`, `events` and, if you like, `preset` (`generic` or `slack`) and `is_active`. The answer holds its `secret`. There can be up to 50, one more is refused with `409` and the code `TOO_MANY_WEBHOOKS` |
| `PUT` | `/api/v1/outgoing-webhooks/:id` | Changes the fields you send |
| `POST` | `/api/v1/outgoing-webhooks/:id/secret` | Makes a new `secret` and returns it |
| `POST` | `/api/v1/outgoing-webhooks/:id/test` | Sends a test event and returns the delivery |
| `DELETE` | `/api/v1/outgoing-webhooks/:id` | Removes the webhook and its deliveries |
| `GET` | `/api/v1/outgoing-webhooks/:id/deliveries` | The latest deliveries (`?limit=`, 50 by default, 200 at most) with `status` (`pending`, `delivered` or `failed`), `attempt_count` and `next_attempt_at` |
| `POST` | `/api/v1/outgoing-webhooks/deliveries/:id/retry` | Sends a delivery again now and returns it |
