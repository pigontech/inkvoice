# Invoices API

## List Invoices

```
GET /api/v1/invoices
```

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `status` | string | Filter by status (`draft`, `sent`, `paid`, `partially_paid`, `overdue`, `voided`, `written_off`, `complete`) |
| `type` | string | `invoice` (default), `credit_note` or `all` |
| `customer_id` | string | Filter by customer |
| `from` | string | Issued on or after this date (ISO 8601) |
| `to` | string | Issued on or before this date (ISO 8601) |
| `search` | string | Search in invoice number and customer name |
| `tags` | string | Comma-separated tag names; matches invoices with any of them |
| `disputed` | string | `true` for only the invoices marked as [disputed](#dispute) |
| `sort` | string | Sort all matching invoices by `invoice_number`, `customer_name`, `issue_date`, `due_date`, `total` or `status`. Without it the newest comes first |
| `order` | string | `asc` (default) or `desc`; only counts together with `sort` |
| `page` | number | Page number |
| `limit` | number | Items per page |

Each invoice has its [`open_amount`](#get-invoice), `0` for a credit note.

With `sort`, the pages follow each other in this order:

- Numbers in text are compared as numbers (`INV-9` before `INV-10`), and names follow the
  alphabet (`Öztürk` next to `Ozan`).
- `total` compares amounts in your own currency (`total * exchange_rate`).
- `status` follows the status names above, such as `overdue` before `paid`.
- Invoices without a due date come last in both directions.
- Invoices with the same value come newest first.

Any other `sort` or `order` is refused with `400`.

## Count Invoices by Status

```
GET /api/v1/invoices/counts
```

Takes the list's `customer_id`, `from`, `to`, `search`, `tags` and `disputed`
filters and returns how many invoices match them in each status, plus the size of the whole
list. A `status` in the query is ignored. Credit notes and the trash are not in
`by_status`.

```json
{
  "success": true,
  "data": {
    "by_status": {
      "draft": 1,
      "sent": 1,
      "paid": 21,
      "partially_paid": 0,
      "overdue": 2,
      "voided": 0,
      "written_off": 0,
      "complete": 0
    },
    "totals": { "invoices": 25, "credit_notes": 0 }
  }
}
```

## Create Invoice

```
POST /api/v1/invoices
```

**Request Body:**

```json
{
  "customer_id": "customer-uuid",
  "issue_date": "2026-01-15",
  "due_date": "2026-02-15",
  "service_period_start": "2026-01-01",
  "service_period_end": "2026-01-31",
  "currency": "USD",
  "notes": "Thank you for your business",
  "payment_terms": "Net 30",
  "discount_type": "percentage",
  "discount_value": 10,
  "cash_discount_type": "percentage",
  "cash_discount_value": 2,
  "cash_discount_days": 14,
  "template_id": "template-uuid",
  "email_to": "billing@acme.com, events@acme.com",
  "items": [
    {
      "product_id": "product-uuid",
      "description": "Web Development",
      "quantity": 40,
      "unit_price": 150,
      "unit": "hour",
      "tax_id": "tax-uuid"
    }
  ]
}
```

`issue_date` and `due_date` are days, written as `YYYY-MM-DD`. A time after the
day, as in `2026-01-15T10:00:00Z`, is dropped. Anything else, or a day that does
not exist, is refused with `400`. An empty `due_date` means none. `payment_date`
of a payment is read the same way.

`invoice_number` is optional: without it the invoice is a draft with a
placeholder and gets its number when it is sent. A number another invoice
already has (one in the trash included) is refused with `409` and
`code: "CONFLICT"`, with the error under `errors.invoice_number`.

`currency` is optional: without it the invoice is in the customer's currency, or
in the workspace's when the customer has none. A code that is no currency
answers `400` with `code: "UNKNOWN_CURRENCY"`, as it does on quotes, customers and
expenses.

`locale` is optional: the invoice's own language, such as `de-DE`. Without it the
invoice is in the customer's language, or in the workspace's when the customer has
none. Invoices are returned with `issued_locale`, which can't be set: the language
the invoice went out in, `null` on a draft. It stays when the customer's language
changes later. An invoice that went out before Inkvoice 0.9.0 has `none` and keeps
the words its template had then.

Set `"prices_include_tax": true` when the unit prices are gross (tax
included). The tax is then taken out of the lines, so the invoice total is the
gross amount sent, and the lines are stored and returned with their net unit
prices (up to six decimals). The invoice keeps `prices_include_tax: 1`.

`description`, `notes` and `payment_terms` are returned as typed. `markdown`, which can't be set, says
whether they are printed as [Markdown](../features/invoices.md#bold-links-and-lists): `1` or `0`. A draft
follows the setting `markdown_enabled`, an issued invoice keeps what it went out with. In the list of
invoices it is `null` on a draft.

`custom_fields` holds the values of your [custom fields](./custom-fields.md#values), on the invoice and on
each line.

### Headings, texts and subtotals

An entry of `items` can have a `kind`: `item` (the default), `heading`, `text` or `subtotal`. The other
kinds need only a `description`, and a subtotal not even that: without one it is called "Subtotal" in the
invoice's language.

```json
"items": [
  { "kind": "heading", "description": "Design" },
  { "description": "Logo", "quantity": 1, "unit_price": 400 },
  { "kind": "text", "description": "Three drafts, one of them in colour" },
  { "kind": "subtotal" }
]
```

They are stored with quantity, price and tax `0` and change no total. A document needs at least one item
(`400` otherwise). The amount of a subtotal is not in the response: it is the sum of the `line_total` of
the items above it, back to the last heading or subtotal.

An update that sends the lines without any `kind`, as clients from before do, keeps the headings,
texts and subtotals: a line with the same text and quantity 0 stays what it was. The same goes for
quotes.

### Tax rounding

The tax is rounded once per tax rate: the rate times the net total of its lines,
after the invoice's discount. 40 lines of 0.75 hours at €95 with 19 % VAT are
€2,850.00 + €541.50. Each line's `tax_amount` is its share of that, before the
discount, so two equal lines can be a cent apart. With tax-inclusive prices and
no document discount, the tax is what the gross total of a rate contains.

Invoices are returned with `tax_rounding`, which can't be set:

- `rate`: rounded once per rate, as above.
- `line`: rounded on every line and then added up, as all invoices were before.
  An issued invoice keeps its amounts, a draft changes to `rate` when it is
  updated, and a credit note uses the rounding of its invoice.

Rounding on every line can move the tax of a long invoice away from the rate
times the net total. From 1.00 at one rate, an e-invoice with it is rejected
(EN 16931, BR-S-09), so none is made: the e-invoice check reports the error
`vat_rounding`, or `vat_rounding_credit_note` on a credit note (with `rate`,
`stated` and `expected` in `params`), and emitting an e-invoice or downloading its
XML answers `422` with that `code`. The FatturaPA XML is refused from 0.02, as
Italy's SdI allows one cent.

### FatturaPA

`GET /invoices/:id/xml/fatturapa` returns the invoice in Italy's format. Italy's
SdI refuses a file with a character that is not in Latin-1, or with a text that
is too long, so texts are changed where they have to be: `50 €` is sent as
`50 EUR`, `Łódź` as `Lódz`, a line break as a space, and a description of more
than 1,000 characters ends at a word with `...`. Names end after 80 characters,
streets and cities after 60. A postcode without five digits is sent behind the
street, with `00000` in its place.

An invoice number can't be cut. One with more than 20 characters, without a digit
or with a letter that has no form in A to Z answers `422` with the code
`fatturapa_invoice_number`.

### Combined taxes

A line whose `tax_id` is a combined tax (a tax definition with `components`,
see [Tax definitions](/api/settings#tax-definitions)) is taxed with each of its
taxes, side by side on the net amount, each rounded on its own: $26.99
with GST 5 % and QST 9.975 % is $1.35 + $2.69 = $4.04 of tax. The line keeps the
combined tax as `tax_id`, the sum of the rates as `tax_rate` and the sum of the
taxes as `tax_amount`, and lists each tax in `taxes`.

An invoice with such a line can't be an e-invoice, because XRechnung, ZUGFeRD,
PEPPOL and FatturaPA allow one VAT rate per line: the e-invoice check reports
the error `multiple_taxes_per_line` (with the line numbers in `params.lines`),
and emitting an e-invoice or downloading its XML answers `422` with that `code`.

### Exchange rate

`exchange_rate` is what one unit of the invoice's currency is worth in the
reporting currency (**Settings → General**). It only counts in reports and
accounting exports, and is always `1` in the reporting currency. A rate you send
is stored as it is. Without one the invoice starts with today's rate of the
European Central Bank when **Auto-fetch rates** is on in Settings, else with the
rate of the newest invoice or expense in that currency, else with `1`.

```
GET /api/v1/exchange-rate/suggested?from=USD
```

returns that rate as `{ "from": "USD", "to": "EUR", "rate": 0.9 }`, with `null`
when there is none yet. It needs a token without scopes.

The rate can change in every status, because it is on no document:

```
PUT /api/v1/invoices/:id/exchange-rate
```

```json
{ "exchange_rate": 0.9 }
```

The invoice's credit notes get the same rate; a credit note has none of its own
and answers `400`, as does an invoice in the reporting currency.

```
PUT /api/v1/invoices/exchange-rate
```

```json
{ "currency": "USD", "exchange_rate": 0.9, "date_from": "2026-01-01", "date_to": "2026-12-31" }
```

gives one rate to the invoices in a currency that count 1:1, the ones behind
`unrated_count` in the [report by currency](/api/reports#by-currency). The dates
are optional. Returns how many it `updated`. Both need permission to update
invoices.

### Recipients

`email_to` says which of the customer's addresses (`email` and `extra_emails`)
the invoice's emails go to, separated by commas. That covers sending it, its
payment reminders and the invoices a recurring schedule makes from it. Without
`email_to` they go to `email`. An address that isn't one of the customer's gives
way to `email`, also when it is removed from the customer later. Invoices are
returned with the result as `recipients`, a list with `email` first.

On update, a body without `email_to` keeps the stored addresses, and `null` goes
back to `email`.

### Kind of operation (France)

`operation_kind` says what an invoice of a business in France bills: `services`,
`goods` or `both`. Without it the invoice goes by
[`french_operation_kind`](./settings.md#france) of the settings when it is issued,
and keeps that. On update, a body without the field keeps the stored one, and
`null` goes back to the settings. It does nothing for businesses elsewhere.

## Get Invoice

```
GET /api/v1/invoices/:id
```

Returns the invoice with all line items, customer details, and payment history.

`open_amount` is what is still open: the total less payments, the early-payment discount taken and
issued credit notes and a small difference written off, never below zero. `total` and `amount_paid`
do not change with a credit note. Drafts and voided invoices have one as well, although nobody owes
them: look at `status` before you add amounts up. The public invoice has it too.

`discount_offer` is the early-payment discount the invoice offers its customer, or `null`. The public
invoice has it too:

```json
"discount_offer": {
  "until": "2027-01-10",
  "full_amount": 1000,
  "reduced_amount": 980,
  "to_pay": 480,
  "running": true
}
```

`until` is the last day, and `full_amount` and `reduced_amount` are what the invoice itself says. They
stay as they were issued. `to_pay` is what settles the invoice with the discount now, after payments
and credit notes, and `running` whether the last day is not over yet. A draft shows the offer it would
make today. Which invoices make none is under
[Early Payment Discount](/features/invoices#early-payment-discount-skonto). The list does not have
the field.

`write_off` is what was [written off](#write-off), or `null`. `disputed_at` is the day the invoice was
marked as [disputed](#dispute), or `null`, and `dispute_note` the note. The list has them too, the
public invoice does not.

A credit note has the invoice it corrects as `reference_invoice_id` and `reference_invoice_number`.
`refunded_amount` is what went back to the customer for it, in its currency, `refunded_on` the day
and `refund_method` how, or `0` and `null`. `refundable_amount` is what [marking it as paid](#mark-as-paid) would record now: its
total, but not more than what its invoice has too much and its other credit notes did not pay back, nor
than the credit the customer has left. They are `0` or `null` on an invoice. The list has
all but `refundable_amount`, the public invoice has none of them.

Each line has `taxes`: every tax it carries, as `{ tax_id, tax_name, tax_rate,
tax_amount }`. That is one entry for a line with one tax, one per tax for a
combined tax, and none for a line without tax. `tax_summary` lists the
invoice's taxes as its totals show them, one row per tax after the document
discount, zero rates left out:

```json
"tax_summary": [
  { "tax_id": "gst-uuid", "name": "GST", "rate": 5, "amount": 1.35 },
  { "tax_id": "qst-uuid", "name": "QST", "rate": 9.975, "amount": 2.69 }
]
```

Each line has a `kind`: `item`, `heading`, `text` or `subtotal`
([Headings, texts and subtotals](#headings-texts-and-subtotals)).

`missing_fields`, only on a draft, has the labels of the required [custom fields](./custom-fields.md#values)
that are still empty.

A line that a [late fee](/features/invoices#late-fees) added has `is_late_fee: 1`, every other line `0`.
A duplicate, a quote made from the invoice and the next invoices of a schedule leave it out.

## Update Invoice

```
PUT /api/v1/invoices/:id
```

Same body as create. Only draft invoices can be edited, and no credit notes: delete a draft
[credit note](#credit-note) and create it again (`400` with `CREDIT_NOTE`).

A body read with `GET` can be sent back as it is, and leaves the invoice as it
was. `GET` returns net unit prices with `prices_include_tax` as `0` or `1`, and
the number means the same here: the prices in the body are net, and with `1` the
invoice stays tax-inclusive. With `true` they are gross. A body with `false` or
without the field holds net prices, and the invoice is no longer tax-inclusive.

A line keeps the `tax_rate` it is sent with. For a combined tax, send the
line's `taxes` back as `GET` returned them (`tax_id` and `tax_rate` of each) to
keep each tax's rate; without them the taxes take their definitions' current
rates.

The cash-discount fields (`cash_discount_type`, `cash_discount_value`,
`cash_discount_days`) are optional on update: a field left out of the body
keeps its stored value, and `null` clears it.

Without `currency` the invoice keeps its currency, also when the customer changes.
Without `exchange_rate` it keeps its [rate](#exchange-rate) while the
currency stays the same, and gets the new currency's when it changes.

The service date (date of supply) is `service_date`, or a period from
`service_period_start` to `service_period_end` (ISO dates; a period needs both
and may not end before it starts). On update the three are replaced together:
a body without any of them keeps the stored values, and a body with any of them
sets all three, so a missing one becomes `null`.

## Delete Invoice

```
DELETE /api/v1/invoices/:id
```

Moves the invoice to the [trash](#trash), whatever its status. Its public link stops working, lists and
reports leave it out, and its number stays taken. `400` when there is no such invoice or it is in the
trash already. To cancel an invoice the customer has, void it or issue a [credit note](#credit-note)
instead.

## Publish

```
POST /api/v1/invoices/:id/publish
```

Publishes the invoice and generates a share token for the public link
(`/api/v1/public/invoices/:shareToken`). Allowed for `sent`, `partially_paid`,
`paid`, `overdue`, `written_off` and `complete` invoices; drafts and voided
invoices cannot be published. The public page of a `written_off` invoice gives
the status it would have without the write-off. A partly paid invoice's public
page shows the payments received and the remaining balance, and online payment
charges only that balance. Servers that support partly paid share links report
`features.partial_share_links: true` in `GET /api/v1/public/config`.

## Unpublish

```
POST /api/v1/invoices/:id/unpublish
```

Revokes the share token and returns the invoice to `draft` status.

## Void

```
POST /api/v1/invoices/:id/void
```

Voids the invoice. Cannot be undone. `400` for a [written off](#write-off) invoice and for a credit
note with a [refund](#undo-a-refund) on it: undo that first.

What a voided or deleted credit note took off its invoice is open again. The invoice, also a
`complete` one, is then `overdue`, `partially_paid` or `sent`.

## Write Off

```
POST /api/v1/invoices/:id/write-off
DELETE /api/v1/invoices/:id/write-off
```

`POST` writes off all that is open on a `sent`, `partially_paid` or `overdue` invoice. It is a mark in
the books, not a waiver, and the customer is not told. Both need the permission to void invoices and
return the invoice.

**Request Body:**

```json
{
  "kind": "bad_debt",
  "date": "2026-12-22",
  "note": "Insolvent since November"
}
```

- `kind` is `small_difference`, which needs a payment on the invoice and makes it `paid`, or
  `bad_debt`, which makes it `written_off` and leaves its `open_amount` as it is.
- `date` is the day it counts from, today when left out. It can't be in the future or before the
  issue date.
- `note` is optional, up to 500 characters.

The server works out the amount. The invoice then has it as `write_off`:

```json
"write_off": {
  "kind": "bad_debt",
  "date": "2026-12-22",
  "amount": 600,
  "note": "Insolvent since November"
}
```

A payment recorded later lowers `amount`, and one for all of it makes the invoice `paid` with
`write_off` `null`.

`DELETE` takes the write-off back: the invoice is `overdue`, `partially_paid` or `sent` again. A
`written_off` invoice can't be voided, marked as paid or credited before that.

## Dispute

```
POST /api/v1/invoices/:id/dispute
DELETE /api/v1/invoices/:id/dispute
```

`POST` marks a `sent`, `partially_paid` or `overdue` invoice as disputed, with an optional
`{ "note": "..." }` of up to 500 characters. On an invoice that is already marked it replaces the note
and keeps the day. `DELETE` takes the mark off. Both need the permission to update invoices and return
the invoice.

The status stays as it is. While the mark is on, no reminder, late fee or automatic charge goes out
for the invoice. Reminder rules whose day passed in the meantime do not fire late. The mark goes away
on its own when the invoice is paid, written off or credited in full.

## Mark as Paid

```
POST /api/v1/invoices/:id/mark-paid
```

Marks the invoice as fully paid. A payment for the open amount, dated today, is recorded. With nothing
open, only the status changes.

**Request Body (optional):**

```json
{ "send_confirmation": true }
```

`send_confirmation` works as for [Record Payment](#record-payment).

On a credit note this says that the money went back to the customer. No payment is recorded. Its
`refundable_amount` becomes the `refunded_amount`, with today's date or the one in the body:

```json
{ "refunded_on": "2026-01-22", "refund_method": "bank_transfer" }
```

`refund_method` is `bank_transfer`, `cash`, `card`, `check` or `other`, and `null` on the credit note when it
is left out. `cash` is refused for a business in Germany, as for [a payment](#record-payment), with the code
`NO_CASH_REFUND`.

`refunded_on` is refused with `400` when it is in the future, before the credit note's own date, or a
day on which the customer had less credit than what goes back, and on an invoice. With nothing to pay
back, only the status changes, or it is refused with `409` and [`CREDIT_LIMIT`](#credit-note) when the
other credit notes already cover the invoice.

## Undo a Refund

```
DELETE /api/v1/invoices/:id/refund
```

Takes back that the money for a credit note went back to the customer. The credit note, `paid` or
`complete`, is `sent` again, with `refunded_amount` `0` and `refunded_on` `null`, and the customer has
the credit again. It needs the permission to update invoices and returns the credit note. `400` when
no refund is recorded on it.

## Mark as Sent

```
POST /api/v1/invoices/:id/mark-sent
```

Marks a draft invoice as sent without emailing.

## Send by Email

```
POST /api/v1/invoices/:id/send
```

Sends the invoice to the customer via email. Requires SMTP configuration. A draft gets its
number and is published first. An invoice that went out before can be sent again and keeps its status,
and every email is in the activity log.

**Request Body (all optional):**

```json
{
  "to": "billing@example.com",
  "cc": "boss@example.com, books@example.com",
  "bcc": "archive@example.com",
  "subject": "Your invoice INV-2026-0042",
  "body": "Hello,\n\nHere is your invoice: https://...",
  "preview_number": "INV-2026-0042",
  "message": "Thanks for your order",
  "from": "billing@example.com",
  "reply_to": "support@example.com",
  "attach_einvoice": true,
  "attach_pdf": true,
  "attachment_ids": ["3f9a..."]
}
```

- Without `to`, the email goes to the invoice's [`recipients`](#recipients): the first as To, the
  others as CC. With `to`, it goes only to the addresses in the body.
- `cc` takes up to 10 addresses, separated by commas, semicolons or spaces. So does `bcc`, for
  hidden copies; the addresses in the `email_bcc` setting always get one.
- `subject` and `body` replace the template's subject and plain-text body. Without `body`, the
  template's email goes out, with `message` as a note above the greeting. A credit note has no
  template of its own in Settings: it takes the built-in text.
- `preview_number` is the number the text was written with (see Email Draft). If another
  invoice took that number before this one was sent, it is replaced with the real number.
- `attach_einvoice: false` leaves the e-invoice out when e-invoicing is on.
- `attach_pdf` attaches the invoice as a PDF printed with its template, when the server has a
  PDF renderer (`features.pdf_attachments` in the [public config](./mobile.md)). Left out, the
  PDF goes along unless the ZUGFeRD PDF already does, and the email still goes out if the
  renderer fails. `true` attaches it in any case, and if it can't be made nothing is sent: the
  answer is `502` with the code `PDF_RENDER_FAILED`. `false` leaves it out.
- `attachment_ids` names the invoice's [files](#files) to send along. Left out, every file for the
  customer goes; an empty list sends none. An id that is not one of the invoice's files for the
  customer is refused with `400` and the code `ATTACHMENT_NOT_FOUND`, and nothing is sent.

## Email Draft

```
POST /api/v1/invoices/:id/email-draft
```

The email **Send** would send now: `number` (for a draft, the number sending gives it),
`subject`, the plain-text `body` (both from your template, else built in and in the language of the
invoice, else of the customer, else of the workspace), `einvoice_file` (`{ "name", "type" }` of the e-invoice the
email attaches, or `null`), `pdf_file` (`{ "name" }` of the invoice PDF, or `null` when the
server has no PDF renderer), `files` (`{ "id", "name", "size" }` of each [file](#files) for the
customer), `missing_fields` (the labels of the required [custom fields](./custom-fields.md#values) that
are empty) and `global_bcc` (the addresses of the `email_bcc` setting, which get a hidden copy). Nothing is sent or published, but an invoice without a share token
gets one, so the text carries the link the email will have.

## Download PDF

```
GET /api/v1/invoices/:id/pdf
GET /api/v1/public/invoices/:shareToken/pdf   (no sign-in; 20 a minute per address)
```

The invoice as a PDF, printed with its template by the server's PDF renderer
(`features.pdf_download` in the [public config](./mobile.md)), as a download named after the
number. Without a renderer it answers `501` with code `PDF_RENDERER_NOT_CONFIGURED`: print the
HTML from `GET /api/v1/invoices/:id/preview` instead. A renderer failure is `502`
`PDF_RENDER_FAILED`.

## Files

An invoice in any status can hold up to 10 files: JPEG, PNG and HEIC photos and PDFs, up to 10 MB each
and 12 MB together. Internal files count too. The files are stored in the database, so they are part
of every SQLite backup, but not of the JSON export. Servers that support this report
`features.attachments: true` in the [public config](./mobile.md).

### List

```
GET /api/v1/invoices/:id/attachments
```

```json
{
  "success": true,
  "data": [
    {
      "id": "3f9a...",
      "file_name": "Timesheet June.pdf",
      "content_type": "application/pdf",
      "size": 482113,
      "for_customer": true,
      "created_by": "ada",
      "created_at": "2026-06-30 16:20:00"
    }
  ],
  "recurring": false
}
```

A file with `for_customer: false` is internal: no email, share link or portal has it. `recurring` is
`true` while an active or paused [recurring invoice](/features/recurring) repeats this invoice, which
brings its files to every new one.

### Add

```
POST /api/v1/invoices/:id/attachments
Content-Type: multipart/form-data
```

| Field | Description |
|-------|-------------|
| `file` | The file |
| `for_customer` | `true` (default) or `false` |

The type is read from the content, not from the declared Content-Type or the file name. The name loses
paths, quotes and control characters, and gets the ending of its type when it has another one.

**Response (201):** the file, as in the list.

| Status | Code | When |
|--------|------|------|
| `400` | `FILE_TYPE_NOT_ALLOWED` | Not a JPEG, PNG, HEIC or PDF |
| `400` | `TOO_MANY_FILES` | The invoice has 10 files |
| `400` | | No file, an empty file, or a `for_customer` that is not a yes or no |
| `403` | `DEMO_UPLOADS_OFF` | The server runs in [demo mode](/guide/configuration#demo-mode) |
| `404` | | Invoice not found |
| `409` | `IN_TRASH` | The invoice is in the [trash](#trash) |
| `413` | `FILE_TOO_LARGE` | Larger than 10 MB |
| `413` | `FILES_TOO_LARGE` | More than 12 MB with the invoice's other files |

### Change

```
PATCH /api/v1/invoices/:id/attachments/:attachmentId
```

```json
{ "file_name": "Timesheet.pdf", "for_customer": false }
```

Both fields are optional. Returns the file. The name keeps the ending of the file's type.

### Download

```
GET /api/v1/invoices/:id/attachments/:attachmentId
GET /api/v1/invoices/:id/attachments/:attachmentId?download=1
```

The file with its `Content-Type` and `Content-Disposition: inline`, or `attachment` with `?download=1`.

### Delete

```
DELETE /api/v1/invoices/:id/attachments/:attachmentId
```

An unknown file is `404` with the code `ATTACHMENT_NOT_FOUND` when it is changed or deleted. Reading
needs the permission to read invoices (`invoices:read` for an API token), everything else the one to
update them (`invoices:write`).

### For the customer

```
GET /api/v1/public/invoices/:shareToken/attachments
GET /api/v1/public/invoices/:shareToken/attachments/:attachmentId   (20 a minute per address)
```

Without sign-in, for as long as the share link works: the files with `for_customer: true`, each with
`id`, `file_name`, `content_type` and `size`, and one of them as a download. In the
[customer portal](#customer-portal), each invoice lists them as `files`.

## Customer Portal

```
GET /api/v1/public/portal/:token
```

Without sign-in, for as long as the portal link works: the customer's `name` and `email`, the name and
logo of your business, and every invoice, credit note and quote that is not a draft and not in the
trash, newest first.

```json
{
  "success": true,
  "data": {
    "customer": { "name": "Harbor & Pine Ltd", "email": "emma@harborpine.example" },
    "settings": { "company_name": "Northwind Studio", "company_logo": "" },
    "invoices": [
      {
        "id": "5c1d...",
        "type": "invoice",
        "invoice_number": "INV-0049",
        "status": "partially_paid",
        "total": 1450,
        "open_amount": 950,
        "early_payment": { "amount": 921, "until": "2026-12-10" },
        "currency": "EUR",
        "issue_date": "2026-11-26",
        "due_date": "2026-12-26",
        "share_token": "9b27...",
        "message_count": 2,
        "files": []
      }
    ],
    "amount_locale": "en",
    "quotes": [
      {
        "id": "a83e...",
        "quote_number": "QT-0012",
        "status": "sent",
        "total": 4200,
        "currency": "EUR",
        "issue_date": "2026-12-01",
        "valid_until": "2026-12-31",
        "share_token": "77d0..."
      }
    ],
    "downloads": [{ "year": 2026, "quarter": null }],
    "stripe_enabled": false,
    "save_card_offered": true
  }
}
```

| Field | Description |
|-------|-------------|
| `settings` | `company_name` and `company_logo`, a `data:` address or empty, as for a shared invoice |
| `type` | `invoice` or `credit_note` |
| `early_payment` | What settles the invoice with its early-payment discount and the last day for it, or `null` when it offers none or the day is over |
| `share_token` | For the page of the invoice, `/public/invoice/:shareToken`, and the routes under `/api/v1/public/invoices/:shareToken`. For an invoice you never shared, it is a token that works only while this portal does. `null` when sharing was stopped or the invoice is voided |
| `message_count` | How many messages the customer and you have written about this invoice |
| `files` | The files for the customer, empty when `share_token` is `null`. `GET /api/v1/public/portal/:token/invoices/:invoiceId/attachments/:attachmentId` downloads one |
| `amount_locale` | The locale the customer's documents write amounts in, such as `de`. A shared invoice and a shared quote have it too, beside `invoice` or `quote` |
| `quotes` | The customer's quotes. `share_token` is for `/public/quote/:shareToken` and the routes under `/api/v1/public/quotes/:shareToken` |
| `downloads` | What can be downloaded at once: years, or quarters (`1` to `4`) of a year with more than 200 documents |
| `save_card_offered` | Whether the customer can save a card while paying |

### Download a Year

```
GET /api/v1/public/portal/:token/invoices.zip?year=2026
GET /api/v1/public/portal/:token/invoices.zip?year=2026&quarter=1   (both 10 in ten minutes per address)
```

A zip with the invoices and credit notes issued in that time, as PDFs when the server has a
[PDF renderer](/guide/configuration#pdf-attachments), else as HTML pages. An invoice with a ZUGFeRD PDF comes as the
one that was sent, named `<number>-zugferd.pdf`. The zip is sent while it is made, so its size is not
known before. A document that can't be printed is in it as a page.

| Status | `code` | When |
|--------|--------|------|
| `400` | | The year or the quarter is not one |
| `404` | | The portal link does not work, or nothing was issued in that time |
| `422` | `TOO_MANY_DOCUMENTS` | More than 200 documents in the year, ask for its quarters |

## Messages

What the customer and you [write to each other](../features/customers.md#messages-about-an-invoice)
about an invoice.

### List

```
GET /api/v1/invoices/:id/comments
```

Oldest first. Also for an invoice in the trash.

```json
{
  "success": true,
  "data": [
    {
      "id": "7f0a...",
      "author_type": "customer",
      "author_name": "Harbor & Pine Ltd",
      "body": "Which project is this?",
      "created_at": "2026-12-23 09:14:02"
    }
  ],
  "notice": { "status": "email", "to": "emma@harborpine.example" }
}
```

`author_type` is `customer` or `staff`. `notice` says whether the customer gets an email about the
next message you write:

| `status` | Description |
|----------|-------------|
| `email` | Yes, at `to` |
| `draft` | No, the customer doesn't see a draft |
| `no_portal` | No, the portal is off or its link has expired |
| `no_address` | No, the customer has no email address |
| `not_configured` | No, email is not set up |

### Write

```
POST /api/v1/invoices/:id/comments
```

**Request Body**

```json
{ "body": "The one in Porto." }
```

Up to 4,000 characters of plain text. The answer, `201`, is the message and what became of its email:

```json
{
  "success": true,
  "data": {
    "id": "91bc...",
    "author_type": "staff",
    "author_name": "maria",
    "body": "The one in Porto.",
    "created_at": "2026-12-23 09:20:41",
    "email": { "status": "sent", "error": null }
  }
}
```

`email.status` is `sent`, `sending` when the mail server takes longer than a few seconds, `failed`
with the reason in `error`, or `none` when `notice` said so. The message is saved in every case.

### For the customer

```
GET /api/v1/public/portal/:token/invoices/:invoiceId/comments
POST /api/v1/public/portal/:token/invoices/:invoiceId/comments
```

Without sign-in, for as long as the portal link works. The same fields, without `notice` and `email`,
and `author_name` is the name of the business on its own messages. A message from here is emailed to
the company address, unless `notify_on_customer_message` is off (see
[Settings](./settings.md#notifications-about-messages)). The portal takes 10 messages in 10 minutes
from one IP address, then it answers `429`.

## Duplicate

```
POST /api/v1/invoices/:id/duplicate
```

Creates a new draft invoice with the same customer and line items. It is issued
today and due as many days later as the original was. Late fees that were added to the
original are left out. A credit note can't be
duplicated (`400` with `CREDIT_NOTE`).

`POST /api/v1/invoices/:id/duplicate-as-quote` makes a draft quote of the invoice instead. A scoped
token needs [`quotes:write`](./integrations.md#requests-that-take-a-second-scope) for it too.

## Consolidate Drafts

```
POST /api/v1/invoices/consolidate
```

Merges two or more draft invoices of a customer into a new draft. See
[Consolidated Invoice](/features/invoices#consolidated-invoice) for what it takes from them and how it
is printed. The line items follow the order of `invoice_ids`.

**Request Body:**

```json
{
  "customer_id": "customer-uuid",
  "invoice_ids": ["uuid-1", "uuid-2"],
  "discount_type": "percentage",
  "discount_value": 10
}
```

`discount_type` (`percentage` or `amount`) and `discount_value` are optional. Without `discount_type` a
percentage that all drafts share stays; `null` leaves the discount out.

**Response (201):** the new draft. The merged drafts are in the [trash](#trash), except one that a
recurring invoice copies.

| Status | Code | When |
|--------|------|------|
| `400` | | An invoice that is not a draft, belongs to another customer or has another currency |
| `400` | `TOO_MANY_FILES` | The drafts have more than 10 different files |
| `404` | | An invoice is not found, or in the trash |
| `413` | `FILES_TOO_LARGE` | Their files are more than 12 MB |

`GET` returns two fields about it, which the public invoice does not have. A merged invoice has
`consolidation` with its drafts as `sources`. `merged_into` is the `id` and `invoice_number` of the
invoice that a draft was merged into, or `null`.

## Credit Note

```
POST /api/v1/invoices/:id/credit-note
```

Generates a draft credit note from a sent, partially paid, paid, overdue or complete invoice. With
no body it reverses every line. To credit part of the invoice, list the lines and how much of each
to credit (at most the invoiced quantity, and only lines of the kind `item`); a fixed document discount shrinks with the credited
share. An optional reason goes into the credit note's notes, on the line under the invoice reference
("Credit note for invoice INV-2026-0007."). The reference is written in the language of the invoice,
else of the customer, else of the workspace.

**Request Body (optional):**

```json
{
  "items": [{ "item_id": "a1b2c3", "quantity": 2 }],
  "reason": "Two licenses returned"
}
```

The credit notes of an invoice, drafts included and voided or deleted ones not, can't come to more than
its total. Beyond that the answer is `409` with `CREDIT_LIMIT`, and `data` says what can still be
credited. Credited in parts, rounding may take the last one over the total by up to a cent for each
credited line; after it nothing more can be credited.

```json
{
  "success": false,
  "error": "Only €40.00 of this invoice can still be credited. To credit more, void or delete another of its credit notes first.",
  "code": "CREDIT_LIMIT",
  "data": { "creditable_amount": 40, "currency": "EUR" }
}
```

The same answer comes from restoring a credit note out of the [trash](#trash) that no longer fits. An
invoice credited too much before this limit stays as it is, but its credit notes are only [marked as
sent](#mark-as-sent) or emailed up to the total, and only [paid back](#mark-as-paid) up to it.

## Record Payment

```
POST /api/v1/invoices/:id/payments
```

**Request Body:**

```json
{
  "amount": 500.00,
  "method": "bank_transfer",
  "reference": "TXN-12345",
  "payment_date": "2026-01-20",
  "send_confirmation": true
}
```

`method` is `bank_transfer`, `cash`, `card`, `check`, `credit` (customer credit used on the
invoice) or `other`. One by `credit` lowers what is open like any other, but it is no money that came
in: revenue by customer and the accounting exports leave it out, and the
[statement](./customers.md#account-statement) has it only as far as the customer had no credit.

`cash` is refused with `400` and `NO_CASH` when the business is in Germany, and with
`CASH_NEEDS_COUNTRY` when its country is not set but its region or VAT ID is German.
[Why](../features/payments.md#cash). `error` says what to do instead, in the language the user picked for
the app or else the one in `Accept-Language`.

`apply_cash_discount: true` takes the early-payment discount: `amount` has to be what settles the
invoice with it, and `payment_date` no later than the last day, else `400`. Without the field, a payment
of exactly the reduced amount that the invoice [offers](#get-invoice), dated up to the last day, takes
the discount too. `false` records it as a partial payment.

An invoice has each `reference` only once: a second payment with the same one is refused with `409`
and `PAYMENT_REFERENCE_TAKEN`. Payments without a reference are not compared.

A payment for a credit note is refused with `400`. [Mark it as paid](#mark-as-paid) once the money went
back to the customer.

`send_confirmation` decides whether the customer gets a
[payment confirmation](../features/payments.md#payment-confirmations) by email:

- Left out, the `payment_confirmation_enabled` setting decides, and the email goes out in the
  background.
- `false` sends nothing.
- `true` sends it whatever the setting says. It needs the permission to publish invoices too, or
  the request is refused with `403` and nothing is recorded. The answer waits up to 8 seconds for
  the email and says how it went in `confirmation`, next to `data`:

```json
{
  "success": true,
  "data": { "id": "9f8e7d", "amount": 500, "method": "bank_transfer" },
  "confirmation": {
    "status": "sent",
    "sent_to": "ada@example.com",
    "error": null,
    "sent_at": "2026-01-20 09:12:44"
  }
}
```

`status` is `sent`, `failed` with the reason in `error`, or `sending` when it takes longer. The
payment stays recorded in every case.

## Record One Payment for Several Invoices

```
POST /api/v1/invoices/group-payments
```

```json
{
  "payment_date": "2026-01-20",
  "method": "check",
  "reference": "1042",
  "allocations": [
    { "invoice_id": "…", "amount": 100 },
    { "invoice_id": "…", "amount": 50.5 }
  ]
}
```

The invoices must be open invoices of one customer in one currency, and each amount must be above 0
and no more than the invoice's balance. `method` is as for [a single payment](#record-payment), also for
`cash`. Nothing is saved when one is refused (`400`, or `409` and
`PAYMENT_REFERENCE_TAKEN` with the `invoice_number` in `data` when an invoice has a payment with
this reference already). One payment is
saved per invoice and they share a `payment_group_id`; with a single allocation it is an ordinary
payment with no group. The answer has `payment_group_id`, the `payments` and the ids of the
invoices it `settled`.

An amount of exactly what settles an invoice with the early payment discount it offers, in time,
takes the discount, as with a single payment. With `"send_confirmation": true` the customer gets a
confirmation email for each invoice, with `false` none; left out, the workspace's setting decides.
The emails go out in the background.

`GET /api/v1/invoices/payable?customer_id=` lists the customer's invoices that can take a payment,
oldest first, with their `balance`. `reduced` is what settles an invoice with its early payment
discount, for a payment made up to and including `reduced_until`; both are `null` without one. Add
`&currency=EUR` for the invoices in one currency. In the payment list of an invoice, a payment that belongs to a
group also has `group_total` and `group_invoices` (the others it covered).
`DELETE /api/v1/invoices/:id/payments/:paymentId` on one of them deletes the payment from every
invoice it covered.

## List Payments

```
GET /api/v1/invoices/:id/payments
```

Each payment has its `confirmation` as above, or `null` when none was sent. A `failed` one with the
error `interrupted` was being sent when the server stopped, so it may have arrived.

`cash_discount` is the early-payment discount that the payment took, in the invoice's currency, and
`0` for most.

`surcharge_amount` is the [card fee](../features/payments.md#card-fee) that the customer paid on top,
in the invoice's currency, and `0` without one. It is not part of `amount`. `surcharge_cards` says which
cards had it then, `credit` or `all`, and is `null` without a fee.

## Send Payment Confirmation

```
POST /api/v1/invoices/:id/payments/:paymentId/send-confirmation
```

Emails the customer that this payment arrived, also when it was sent before. Needs the permission
to publish invoices. `400` when email is not set up, the customer has no address or the document
is a credit note, `404` when the invoice has no such payment, `409` while this confirmation is
being sent, `502` when the email could not be delivered.

## Delete Payment

```
DELETE /api/v1/invoices/:id/payments/:paymentId
```

`404` when the invoice has no such payment. An early-payment discount belongs to the payment that
took it and is taken back with that one only. A small difference [written off](#write-off)
is taken back with any payment. A `complete` invoice with something open after it is `overdue`,
`partially_paid` or `sent` again.

## Reminders Sent

```
GET /api/v1/invoices/:id/reminders
```

The reminders the [reminder rules](./settings.md#reminder-rules) sent about the invoice, newest
first, each with `rule_name`, `sent_at`, `status` (`sent` or `failed`) and, for a failed one, the
reason in `error_message`.

## Next Invoice Number

```
GET /api/v1/invoices/next-number
```

Returns the next sequential invoice number based on your numbering pattern.

## Export CSV

```
GET /api/v1/invoices/export/csv
```

Takes the list's filters. **Disputed Since** and **Written Off** are empty for an invoice without them.

## Import CSV

```
POST /api/v1/invoices/import/preview   (multipart, field "csv")
POST /api/v1/invoices/import
```

The preview returns the headers, five sample rows and a `suggested_mapping` (column index to field). Harvest's invoice report and its line items can be sent as two `csv` fields: the preview then also returns them joined as `csv`, which is the text to import, and `lines_without_invoice`. A file that is not in UTF-8 is read by the country of your business, and the preview returns its text as `csv` too: import that one. The import takes `{ csv, mapping, dry_run }`; run it with `dry_run: true` first. Fields: `invoice_number`, `customer_name` and `issue_date` (required), `customer_email`, `due_date`, `status`, `currency`, `description`, `quantity`, `unit_price`, `tax_rate`, `subtotal`, `tax`, `total`, `amount_paid`, `balance`, `paid_date`, `notes`, and for exports that give amounts in place of rates `item_name`, `line_discount`, `line_discount_percent`, `line_tax`, `line_tax_2`, `line_total`, `discount`, `tax_2`. A row without a `currency` gets the customer's, or the workspace's when the customer has none. A dry run answers with `would_create`, `new_customers`, `skipped_existing`, `written_off` and `paid_amount_unknown` (invoice numbers), `unknown_statuses`, `date_read` and `errors`. `unknown_statuses` are the words in the status column that the import does not know. Those invoices come in as `sent`, unless `amount_paid` covers them. `date_read` is the first date that can be read both ways when nothing in the file says whether the day or the month comes first, with the day it was read as: `{ "text": "05/12/2026", "day": "2026-12-05" }`, else `null`. Needs permission to create invoices and customers, and a scoped token [`customers:write`](./integrations.md#requests-that-take-a-second-scope) too. See [Import from another app](/features/invoices#import-from-another-app).

## Import a Crater, InvoiceShelf or Invoice Ninja backup

```
POST /api/v1/invoices/import/backup/preview   (multipart, field "backup", optional "company_id")
POST /api/v1/invoices/import/backup
```

Both take the backup zip (up to 100 MB, 50 MB on Inkvoice Cloud) that Crater, InvoiceShelf or Invoice Ninja makes under Settings → Backup. The preview runs the whole import in a transaction and rolls it back, then returns what it found: `source` (`app`: `crater`, `invoiceshelf` or `invoiceninja`, `version`, and `dialect`: the database, or `json` for Invoice Ninja), `companies`, and when the backup holds more than one company and no `company_id` was sent, `needs_company: true`. With a company it also returns `counts` (backup and Inkvoice), `totals` per currency, `differences`, `warnings`, `will_create` (`custom_fields` among them, the number of fields it makes), `existing`, `refusal` and `can_import`.

The import does the same and keeps the result. It answers `409 IMPORT_DIFFERS` when a company must be picked or a row would differ, `400 BACKUP_UNREADABLE` when the zip is not a backup it can read, `413 BACKUP_TOO_LARGE` when the zip is over the limit and `413 BACKUP_DATABASE_TOO_LARGE` when its database (`backup.json` for Invoice Ninja) unpacks to more than 512 MB (30 MB on Inkvoice Cloud); nothing is saved then. An invoice that is past due is `overdue` from the start, without an `invoice.overdue` webhook.

A deployment can set its own limits: `limits` in the [public config](./mobile.md) names them, and where one stands in the way of an import, `refusal` in the preview holds the `code` and `error` the import would answer, with `can_import: false`. Otherwise `refusal` is `null`. Needs permission to create invoices, customers, products, expenses and tax rates, and a scoped token [`write` on all five resources](./integrations.md#requests-that-take-a-second-scope). See [Migrate from Crater](/guide/migrate-from-crater) and [Migrate from Invoice Ninja](/guide/migrate-from-invoice-ninja).

## Batch Operations

```
POST /api/v1/invoices/batch
```

**Request Body:**

```json
{
  "action": "delete",
  "ids": ["uuid-1", "uuid-2"]
}
```

`action` is `delete`, `mark-paid`, `mark-sent`, `void` or `write-off`, which writes off as a bad
debt with today's date. With `mark-paid`, `send_confirmation` decides as for [Record
Payment](#record-payment) whether the customers get a payment confirmation. The emails go out in the
background, one after the other. Credit notes marked as paid get their
[refund](#mark-as-paid) with today's date.

The answer has the counts `succeeded` and `failed`, and `errors` with the `id` and `reason` of each that
was not changed. A reason such as [`CREDIT_LIMIT`](#credit-note) also has its `code` and `data`.

## Trash

```
GET /api/v1/invoices/trash/list
POST /api/v1/invoices/:id/restore
DELETE /api/v1/invoices/:id/permanent
POST /api/v1/invoices/trash/batch
```

An invoice in the trash can be read, restored and deleted for good. Every other request that would
change it is refused with `409` and `IN_TRASH`, payments, files, comments and tags included.

**Request Body** of the batch:

```json
{
  "action": "restore",
  "ids": ["uuid-1", "uuid-2"]
}
```

`action` is `restore` or `permanent-delete`, which removes the invoices with their payments and files
and can't be undone. An invoice that a credit note or a recurring invoice refers to stays in the trash
and is listed in `errors` with the reason, next to the counts `succeeded` and `failed`.
