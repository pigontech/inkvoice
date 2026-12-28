# Customers API

## List Customers

```
GET /api/v1/customers
```

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `search` | string | Search by name, contact person or email |
| `tags` | string | Comma-separated tag names; matches customers with any of them |
| `page` | number | Page number |
| `limit` | number | Items per page |

## Count Customers

```
GET /api/v1/customers/counts
```

Returns the size of the whole customer list, with no filter applied.

```json
{ "success": true, "data": { "total": 42 } }
```

## Create Customer

```
POST /api/v1/customers
```

**Request Body:**

```json
{
  "name": "Acme Corp",
  "contact_person": "Jane Miller",
  "email": "billing@acme.com",
  "extra_emails": "events@acme.com, office@acme.com",
  "statement_to": "billing@acme.com, office@acme.com",
  "phone": "+1-555-0123",
  "address_line1": "123 Business Ave",
  "address_line2": "Suite 456",
  "city": "San Francisco",
  "state": "CA",
  "postal_code": "94102",
  "country": "US",
  "tax_id": "US123456789",
  "notes": "Net 30 terms agreed"
}
```

`custom_fields` takes the values of your [custom fields](./custom-fields.md#values), such as
`{ "supplier_number": "V-4711" }`.

## Get Customer

```
GET /api/v1/customers/:id
```

Returns customer details with invoice summary (total invoiced, total paid, outstanding).
`outstanding` is what is still open on all of the customer's invoices, less payments,
early-payment discounts and credit notes, in the base currency.
`available_credit` is the credit the customer can still use, in the base currency: what the invoices
were paid or credited beyond their total and credit notes without an invoice, less the payments by
`credit` and what was paid back for credit notes. An early-payment discount is no credit, also when
the invoice is credited in full.
`statement_recipients` lists the addresses a statement goes to now, worked out from
`statement_to`.
`portal_enabled` says whether the customer's portal is on, and `portal_token` is the end of its link
(`/portal/<token>`), or `null` for a user or token that
[may not have it](./integrations.md#links-for-the-customer).

## Update Customer

```
PUT /api/v1/customers/:id
```

Takes the same body as create, and what `GET` returns can go back as it is:
`null` counts as an empty string. `contact_person` is the person to address at a
company and prints under the name on invoices, quotes and statements.
`extra_emails` holds up to 10 more addresses, separated by commas. An invoice
goes to the ones in its [`email_to`](./invoices.md#recipients). Leaving either
field out of the body keeps the stored value; an empty string clears it.
`statement_auto` (`true` or `false`, on for a new customer) says whether the
customer gets [automatic statements](./settings.md#automatic-statements), and
leaving it out keeps it too. It is returned as `1` or `0`.

`statement_to` holds the customer's addresses that get their
[statements](#account-statement), separated by commas. Leaving it out keeps the
stored ones; `null` or an empty string goes back to the main address. A picked
address the customer no longer has gives way to the main one.

### Next invoice number

With `{CUSTOMER}` before `{SEQ}` in the invoice number pattern, every customer
has a sequence of their own. `invoice_number_next` in the body of a create or an
update sets where it goes on: a whole number from 1, not below a number in use.
Leaving it out keeps what is set, and `null` goes back to the
[next number in the settings](./settings.md#number-preview). A pattern without a
sequence per customer answers `400`.

The customer has it as `invoice_number_start`, the whole number it gives, such
as `AWC-1274`. To see the number before you save:

```
GET /api/v1/customers/number-preview?name=Acme%20Widgets%20Company&next=1274
```

```json
{ "success": true, "data": { "number": "AWC-1274", "next": 1274, "min": 1 } }
```

Without `next` it is the number the customer's next invoice gets. `data` is
`null` for a pattern without a sequence per customer.

## Delete Customer

```
DELETE /api/v1/customers/:id
```

Fails with `409` and the code `CUSTOMER_IN_USE` while something still needs the customer. `data.by` says
what: `invoices`, `trash` (invoices in the trash), `quotes` or `recurring`.

## Export CSV

```
GET /api/v1/customers/export/csv
```

## Import CSV

```
POST /api/v1/customers/import/preview   (multipart, field "csv")
POST /api/v1/customers/import
```

The preview returns the headers, five sample rows and a `suggested_mapping`
(column index to field), and `csv` when the file is not in UTF-8: the text that was
read, which is the one to import. The import takes `{ csv, mapping, dry_run }`; run it
with `dry_run: true` first. `name` is required, or `first_name` and
`last_name`. Rows with the same name become one customer when their contacts
differ, and a customer that exists gets the fields it lacks. Nothing it has is
overwritten. The answer counts `created`, `updated`, `skipped_existing` and
`failed` (`would_create` and `would_update` in a dry run). Needs permission to
create customers, and to update them for the ones that exist.

## Batch Operations

```
POST /api/v1/customers/batch
```

## Account Statement

Generate a per-customer account statement (opening balance, invoices, payments,
early-payment discounts, credit notes, refunds, running + closing balance, and an aging
summary) as print-ready HTML, the same "print to PDF" model used for invoices.
Amounts are consolidated into the business base currency via each document's
exchange rate, and the line of a document in another currency names its own amount
too. A payment by `credit` has a line only with the part the customer had no
credit for. As far as credit notes reach an early-payment discount, it is charged
again.

```
GET /api/v1/customers/:id/statement?from=YYYY-MM-DD&to=YYYY-MM-DD
```

`from`/`to` are optional and default to year-to-date (`to` = today, `from` =
Jan 1 of that year). Returns `text/html`. A statement lists invoices, so reading or sending one also
takes permission to read invoices, and a scoped token [`invoices:read`](./integrations.md#requests-that-take-a-second-scope).

With a PDF renderer (`features.pdf_download`), the same statement comes as a PDF from
`GET /api/v1/customers/:id/statement/pdf` with the same `from`/`to`; without one it answers
`501`, as [an invoice's PDF](./invoices.md#download-pdf) does.

Its figures are those of the end of `to`: an invoice or a payment dated later
does not count, in the aging summary either.

Email the statement to the customer. The figures are in the email itself, and
the PDF goes along when there is a renderer:

```
POST /api/v1/customers/:id/statement/send
```

**Request Body (all optional):**

```json
{
  "from": "2026-01-01",
  "to": "2026-06-30",
  "to_email": "override@example.com",
  "subject": "Your statement",
  "message": "Thanks for your business."
}
```

Without `to_email` it goes to the customer's `statement_recipients`: the first as
the recipient and the others in CC. The addresses in the `email_bcc` setting get
a hidden copy. It answers `400` when email is not set up or there is no address,
and `502` when the mail server does not take it.

### Sent Statements

```
GET /api/v1/customers/:id/statements
```

The last 20 statements emailed to the customer, by hand (`manual`) or by the
schedule (`auto`), newest first:

```json
{
  "success": true,
  "data": [
    {
      "id": "0c0f6a0be6a14b0f8f7f2f3f4f1d2a11",
      "kind": "auto",
      "period_from": "2026-11-01",
      "period_to": "2026-11-30",
      "sent_to": "billing@acme.com, office@acme.com",
      "status": "sent",
      "attempts": 1,
      "error": null,
      "created_at": "2026-12-01 06:00:00",
      "sent_at": "2026-12-01 06:00:02"
    }
  ]
}
```

`status` is `sending`, `sent` or `failed`, and `error` says why it failed. The
error `interrupted` means the server stopped while sending, so the email may
have arrived.
