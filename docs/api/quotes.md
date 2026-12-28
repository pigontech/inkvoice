# Quotes API

Quotes and [pro forma invoices](../features/quotes.md#pro-forma-invoices). Both are quotes here, told
apart by [`kind`](#pro-forma-invoices).

## List Quotes

```
GET /api/v1/quotes
```

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `status` | string | Filter by status (`draft`, `sent`, `accepted`, `rejected`, `expired`, `converted`) |
| `kind` | string | `quote`, `proforma` or `all` for both. Without it only quotes |
| `customer_id` | string | Filter by customer |
| `from` | string | Issued on or after this date (ISO 8601) |
| `to` | string | Issued on or before this date (ISO 8601) |
| `search` | string | Search in quote number and customer name |
| `tags` | string | Comma-separated tag names; matches quotes with any of them |
| `page` | number | Page number |
| `limit` | number | Items per page |

Draft and sent quotes, but no pro forma invoices, whose `valid_until` date has passed are marked `expired`
before the list is read, and once an hour by the server. The date has passed when
the day has ended in every time zone, 12 hours after midnight UTC.

## Count Quotes by Status

```
GET /api/v1/quotes/counts
```

Takes the list's `kind`, `customer_id`, `from`, `to`, `search` and `tags` filters and returns
how many match them in each status, plus in `total` how many there are of that `kind` without
the other filters. Without a `kind` both count quotes only. `by_kind` always has the number of
quotes and of pro forma invoices. A `status` in the query is ignored. The trash is not counted.

```json
{
  "success": true,
  "data": {
    "by_status": {
      "draft": 2,
      "sent": 3,
      "accepted": 1,
      "rejected": 0,
      "expired": 1,
      "converted": 2
    },
    "total": 9,
    "by_kind": { "quote": 9, "proforma": 2 }
  }
}
```

## Create Quote

```
POST /api/v1/quotes
```

**Request Body:**

```json
{
  "customer_id": "customer-uuid",
  "issue_date": "2026-01-15",
  "valid_until": "2026-02-15",
  "service_date": "2026-03-01",
  "currency": "USD",
  "notes": "This quote is valid for 30 days",
  "prices_include_tax": false,
  "tags": ["Website"],
  "items": [
    {
      "description": "Website Redesign",
      "quantity": 1,
      "unit_price": 5000,
      "unit": "lump_sum"
    }
  ]
}
```

`issue_date` and `valid_until` are days, written as `YYYY-MM-DD`. A time after the
day is dropped. Anything else, or a day that does not exist, is refused with
`400`. An empty `valid_until` means none.

`kind` is optional: `proforma` makes a [pro forma invoice](#pro-forma-invoices), anything
left out a `quote`.

`quote_number` is optional: without it the quote takes the next number of the
quote number pattern, and a pro forma invoice the next one of its own. A number another quote already has (one in the trash
included) is refused with `409` and `code: "CONFLICT"`, with the error under
`errors.quote_number`.

`currency` is optional: without it the quote is in the customer's currency, or in
the workspace's when the customer has none.

`locale` is optional: the quote's own language, such as `de-DE`, else the
customer's, else the workspace's. Quotes are returned with `issued_locale`, which
can't be set: the language the quote was sent or published in, `null` before that.
Updating the quote sets it again. A quote that went out before Inkvoice 0.9.0 has
`none` and keeps the words its template had then.

`markdown` says whether the descriptions and notes are printed as Markdown,
[as on invoices](./invoices.md#create-invoice). It is kept from when the quote
was sent or published, and updating the quote sets it again.

`custom_fields` holds the values of your [custom fields](./custom-fields.md#values), on the quote and on
each line.

Unit prices are net unless the body sets `prices_include_tax: true`; the lines
are stored net either way, as on invoices.

An entry of `items` can be a heading, a text or a subtotal, with the same `kind`
[as on invoices](./invoices.md#headings-texts-and-subtotals).

### Pro forma invoices

A quote with `kind: "proforma"` is a pro forma invoice. It takes the same body, has the same routes and is
returned in the same shape, with these differences:

- `kind` can't be changed later: another one in an update is refused with `400` and
  `code: "KIND_FIXED"`.
- Items with `is_optional: true`, [accepting](#accept), [rejecting](#reject) and instalments
  are refused with `400` and `code: "NOT_FOR_PROFORMA"`.
- It never becomes `expired`, and there are no reminders about it.
- It can be [converted](#convert-to-invoice) in any other status than `converted`. The quote it was
  made from is then `converted` too. When the invoice is deleted, a pro forma invoice is `sent` again.

Every quote is returned with `kind` and, on its own, with `from_quote`: the quote that a
pro forma invoice was [made from](#duplicate), or `null`. `proformas` lists the pro forma invoices of a quote.
Each entry has an `id`, a `quote_number` and a `status`. The public quote has neither. It has `invoice_issued`
instead, which is `true` once the invoice that a pro forma invoice became has gone out.

### Optional lines

An item with `is_optional: true` is one the customer can take or leave. The quote's `subtotal`,
`tax_total`, `total` and `tax_summary` leave it out until it is chosen, while its own `line_total` and
`tax_amount` say what it costs. Lines are returned with `is_optional` and `is_selected` (`0` or `1`), and
the quote with `total_with_options`: what it comes to with every option, or `null` when it has none or
nobody can choose any more. `is_selected` can't be set. It comes from [accepting](#accept) the quote.

An update that leaves `is_optional` out of a line keeps it for the line with the same description, so
clients that don't know options don't lose them. `false` turns it off.

The service date (date of supply) is `service_date`, or a period from
`service_period_start` to `service_period_end`, with the same rules as on
invoices.

## Get Quote

```
GET /api/v1/quotes/:id
```

`sent_at` is when the quote was last emailed or marked as sent (UTC), and
`sent_to` the To and Cc addresses of that email, separated by commas. Both are
`null` for a quote that never went out, and `sent_to` also for one that was marked
as sent without an email. The public quote has no `sent_to`.

`share_token` is the end of a published quote's link (`/public/quote/<token>`). Here and in the
list it is `null` for a user or token that
[may not have it](./integrations.md#links-for-the-customer), and the quote's preview and PDF then have no
QR code.

## Update Quote

```
PUT /api/v1/quotes/:id
```

Same body as create. Only draft quotes can be edited. A body without
`quote_number` or `currency` keeps the stored one, and one without any of the
service date fields keeps the stored dates. A body read with `GET` can be sent back as
it is: the `0` or `1` in `prices_include_tax` says that its unit prices are net, and
`true` that they are gross, as [on invoices](/api/invoices#update-invoice).

Quote lines take [combined taxes](/api/invoices#combined-taxes) as invoice lines
do: `GET` returns each line's `taxes` and the quote's `tax_summary`, and a quote
converted to an invoice keeps them.

## Set Tags

```
PUT /api/v1/quotes/:id/tags
```

Replaces the quote's tags (`{"tags": ["Website"]}`) in any status.

## Delete Quote

```
DELETE /api/v1/quotes/:id
```

Moves the quote to the trash, whatever its status. Its public link stops working, the lists leave it
out, and its number stays taken. Unlike an invoice, it can't be restored from there. It can still be
read, but every request that would change it is refused with `409` and `IN_TRASH`. `400` when there
is no such quote or it is in the trash already.

## Publish

```
POST /api/v1/quotes/:id/publish
```

## Send by Email

```
POST /api/v1/quotes/:id/send
```

Publishes the quote, marks it sent and emails it to the customer. Takes the same body as
[sending an invoice](./invoices.md#send-by-email), without `preview_number` and
`attach_einvoice`. With `attach_pdf` left out, the quote PDF goes along when the server has a
PDF renderer.

## Download PDF

```
GET /api/v1/quotes/:id/pdf
GET /api/v1/public/quotes/:shareToken/pdf   (no sign-in)
```

Like [an invoice's PDF](./invoices.md#download-pdf).

## Email Draft

```
POST /api/v1/quotes/:id/email-draft
```

The email **Send** would send now: `number`, `subject`, the plain-text `body` (both from your
template, else built in and in the language of the quote, else of the customer, else of the
workspace), `pdf_file`
(`{ "name" }` of the quote PDF, or `null` without a PDF renderer), `missing_fields` (the labels of the
required [custom fields](./custom-fields.md#values) that are empty) and `global_bcc` (the addresses
of the `email_bcc` setting). Nothing is sent or published, but a quote without a share token gets one, so the text carries the link the
email will have.

## Accept

```
POST /api/v1/quotes/:id/accept
```

For a quote with [optional lines](#optional-lines) the body says which ones the customer takes, by the
`id` of the line, or `[]` for none:

```json
{ "option_ids": ["3f2a..."] }
```

Without `option_ids` such a quote is refused with `400` and `code: "QUOTE_CHOICE_NEEDED"`, because the
choice can't be changed later.

The totals then have what was chosen, and stay that way. An id that isn't an optional line of this
quote is refused with `400` and `code: "QUOTE_OPTION_UNKNOWN"`. A quote of nothing but options needs one
of them, else `400` and `code: "QUOTE_OPTION_REQUIRED"`.

## Reject

```
POST /api/v1/quotes/:id/reject
```

Accepting and rejecting fire the `quote.accepted` and `quote.rejected`
[webhooks](./webhooks.md).

## Answer as the Customer

```
POST /api/v1/public/quotes/:shareToken/accept   (no sign-in)
POST /api/v1/public/quotes/:shareToken/reject   (no sign-in)
```

What the buttons on the quote's page call. They fire the same webhooks and email
the company address, unless `notify_on_quote_answer` is off (see
[Settings](./settings.md#notifications-about-quotes)). A customer who accepts gets an email that
[confirms it](../features/quotes.md#when-a-customer-answers). After the quote's last valid day they are refused
with `400` and `code: "QUOTE_EXPIRED"`, and once the quote can't be answered any more, or was accepted
with other options, with `code: "QUOTE_CLOSED"`.

For a quote with [optional lines](#optional-lines), `GET /api/v1/public/quotes/:shareToken` returns
`options` (each with its `id`, `description`, `quantity`, `unit` and `adds`, what it adds to the total,
tax included) and `version`, which stands for the lines of the quote. With `?options=<id>,<id>` it
returns the quote as it would be with these options, and so does `/preview`. Nothing is stored. The
answer has both:

```json
{ "option_ids": ["3f2a..."], "version": "9c41d0e2b7f3a586" }
```

If the quote was edited in the meantime, a request with the old `version` is refused with `409` and
`code: "QUOTE_CHANGED"`. The page sends the `version` for every quote.

## Reminders Sent

```
GET /api/v1/quotes/:id/reminders
```

The reminders the [reminder rules](./settings.md#reminder-rules) sent about the
quote, newest first:

```json
{
  "success": true,
  "data": [
    {
      "id": "5d0c...",
      "rule_id": "a81e...",
      "rule_name": "Follow up on the quote",
      "for_date": "2026-12-22",
      "sent_to": "emma@example.com, accounts@example.com",
      "status": "sent",
      "attempts": 1,
      "error": null,
      "created_at": "2026-12-22 09:00:02",
      "sent_at": "2026-12-22 09:00:03"
    }
  ]
}
```

`status` is `sending`, `sent` or `failed`, with the reason in `error`. `for_date` is
the day an `after_sent` rule sent on, or the last valid day a `before_expiry` rule
was about.

## Duplicate

```
POST /api/v1/quotes/:id/duplicate
```

Without a body it copies the quote or the pro forma invoice. With this one it makes a pro forma invoice for
a quote:

```json
{ "kind": "proforma" }
```

It gets the quote's customer, currency, language, template, service date, discount, tags, custom fields and lines, with the
chosen ones of its [optional lines](#optional-lines), today's date and a number of its own, but not the notes
and `valid_until`. The answer is the new quote with `201`, or `400` for a quote that can't be converted either.

## Convert to Invoice

```
POST /api/v1/quotes/:id/convert
```

Creates a new draft invoice from the accepted quote, with the chosen ones of its
[optional lines](#optional-lines): none if nobody accepted the quote. The invoice keeps the
quote's tax-inclusive pricing, service date, tags and notes. A quote without notes
gives it the default notes from Settings. It gets the default payment terms from
Settings and, for **Net** terms and **Due on receipt**, the due date they give.
A scoped token needs [`invoices:write`](./integrations.md#requests-that-take-a-second-scope) for it too.

## Next Quote Number

```
GET /api/v1/quotes/next-number?customer_id=...
```

`kind=proforma` gives the next number of a pro forma invoice. `customer_id` is optional. It fills in `{CUSTOMER}` when the number pattern has it.
