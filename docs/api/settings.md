# Settings API

Owners and users with the Admin role can use these routes; anyone else gets
`403`. Other roles read what a new document needs from
[workspace defaults](#workspace-defaults).

## Get All Settings

```
GET /api/v1/settings
```

Returns all business settings as key-value pairs. A few are worked out rather
than stored: `email_configured`, `stripe_configured` and `paypal_configured`
(`"true"` or `"false"`) say whether the server has the email, Stripe or PayPal
settings it needs, and the [next numbers](#next-number) say where each
numbering sequence stands.

## Workspace Defaults

```
GET /api/v1/workspace-defaults
```

For every signed-in user, whatever their role: the settings a new invoice or
quote starts with, as stored. It returns `currency`, `base_currency`,
`exchange_rate_auto_fetch`, `locale`, `date_format`, `number_format`,
`fiscal_year_start_month`, `prices_include_tax`, `default_payment_terms`,
`default_notes`, `default_quote_validity_days`, `default_quote_notes`,
`payment_confirmation_enabled`, `markdown_enabled`, `mileage_rate`,
`mileage_unit`, `french_operation_kind` and `company_country`. One that was never set is left out.
`email_configured` (`"true"` or `"false"`) says whether the server can send
email.

## Update Settings

```
PUT /api/v1/settings
```

**Request Body:**

```json
{
  "company_name": "My Company",
  "company_email": "hello@mycompany.com",
  "company_phone": "+1-555-0100",
  "company_street": "123 Main St",
  "company_city": "New York",
  "company_state": "NY",
  "company_postal_code": "10001",
  "company_country": "US",
  "company_tax_id": "US987654321",
  "currency": "USD",
  "invoice_number_pattern": "INV-{YYYY}-{SEQ4}",
  "invoice_number_next": "1001",
  "default_payment_terms": "Net 30",
  "default_notes": "Thank you for your business"
}
```

Send only what you want to change. Every value is a string, numbers and switches too
(`"true"` or `"false"`); anything else answers `400`. A name that is no setting is left out
without an error, so look at the names in `GET /api/v1/settings`.

### Reporting currency

`base_currency` is the currency reports and the dashboard add everything up in;
while it is empty, that is `currency`. Every invoice and expense keeps an
exchange rate to it, so once there is one to convert, a change needs the rate
between the two:

```json
{ "base_currency": "EUR", "base_currency_rate": "0.926" }
```

`base_currency_rate` is what one unit of the old reporting currency is in the
new one, as a string. It isn't stored: all rates are multiplied by it, and
documents in the new currency get exactly `1`. Without it the answer is `400`
with the code `BASE_CURRENCY_RATE_MISSING`, and nothing is saved. The same goes
for a change of `currency` while `base_currency` is empty; send the old one as
`base_currency` to keep reports in it. Before the first invoice or expense no
rate is needed, and a rate without a change does nothing.

See [Changing the reporting currency](/features/reports#changing-the-reporting-currency).

### Date format

`date_format` is how documents, emails and screens write a date:

| Value | The last day of 2026 |
|-------|-------|
| `YYYY-MM-DD` | 2026-12-31 |
| `DD.MM.YYYY` | 31.12.2026 |
| `DD/MM/YYYY` | 31/12/2026 |
| `DD-MM-YYYY` | 31-12-2026 |
| `MM/DD/YYYY` | 12/31/2026 |
| `MMM D, YYYY` | Dec 31, 2026 |
| `D MMM YYYY` | 31 Dec 2026 |
| `MMMM D, YYYY` | December 31, 2026 |
| `D MMMM YYYY` | 31 December 2026 |

The last four have the name of the month, in the language of the document or the email, and on a
screen in that of the interface. Only English is written as the format says. German, French, Spanish
and Turkish write the date their own way, such as 31. Dezember 2026. Date fields keep digits, in the
order of the format. Where the interface is not in English, the two that start with the month take the
digits of your region instead. Dates in the API, in CSV files and in the data of an e-invoice don't change.

### Install theme

`default_palette` is the color theme everyone gets unless they picked their own
in the account menu (see [Themes](/features/themes)):

```json
{ "default_palette": "highlighter" }
```

| Value | Theme |
|-------|-------|
| `classic` | Classic. Used when the setting was never saved. |
| `highlighter` | Highlighter |
| `classic-high-contrast` | Classic (Higher Contrast) |

Any other value is rejected with `400`. The theme in effect is also reported,
without authentication, as `default_palette` in `GET /api/v1/public/config`, so
the sign-in page, the customer portal and shared invoice and quote pages use it
too.

### Default tax and prices

New invoice and quote lines start with the default tax: the tax definition
marked `is_default`. Settings report its id as `default_tax_id` (empty when none
is marked) and repeat its rate as `default_tax_rate`. Neither is stored as a
setting. To change the default, send the id of a tax definition, or an empty
string for none:

```json
{ "default_tax_id": "6ef54d200f4a47a52a6c26ba83f21794" }
```

An unknown id is rejected with `400`, and a `default_tax_rate` sent here is
ignored. Creating or updating a tax definition with `is_default: 1` also makes
it the only default; an update that leaves `is_default` out keeps the mark as it
is.

`prices_include_tax` (`"true"` or `"false"`) sets how the **Prices include tax**
switch of a new invoice or quote starts.

### Next number

`invoice_number_next`, `quote_number_next`, `proforma_number_next` and
`credit_note_number_next` report the sequence the next document gets, and `invoice_number_next_min` (and so on)
the lowest it can be set to: one above the highest number in use that starts
the same way. Both are empty for a pattern without `{SEQ}`, and neither is
stored. Send one to continue the sequence from there, for example after moving
from another app:

```json
{ "invoice_number_next": "457" }
```

It applies to the pattern saved in the same request, and only while the text
before the sequence stays the same, so a pattern with `{YYYY}` starts over at 1
in the next year. A value below the minimum, or for a pattern without `{SEQ}`,
is rejected with `400`. Sending the current value changes nothing.

### Text formatting

`markdown_enabled` (`"true"` or `"false"`) prints the descriptions, notes and
payment terms of invoices and quotes as
[Markdown](../features/invoices.md#bold-links-and-lists). Off when never saved.
It goes for drafts and for what is issued from then on.

### Mileage

What a new [mileage expense](/api/expenses#mileage) starts with, in the app and
through the API.

| Setting | Value |
|---------|-------|
| `mileage_rate` | What one kilometer or mile costs, before tax, in the business currency, as a string: `"0.30"`. Empty for none. |
| `mileage_unit` | `km` or `mi`. `km` when never saved. |

### France

What the invoices of a business in France say, see
[France E-Invoicing](/features/france-e-invoicing#set-up-your-business). It counts
only while `company_country` is `FR`, for what is issued from then on.

| Setting | Value |
|---------|-------|
| `france_sender_siren` | Your SIREN, 9 digits. |
| `french_operation_kind` | What you invoice: `services`, `goods` or `both`. Empty when never saved. |
| `french_notes_enabled` | `"true"` puts the texts below on invoices. Off when never saved. |
| `french_note_recovery_costs` | The fixed sum for recovery costs. |
| `french_note_late_payment` | The penalties for paying late. |
| `french_note_no_discount` | That there is no discount for paying early. An invoice that offers one names it instead. |
| `french_note_discount_vat` | Only with such an offer and VAT: that the customer deducts the VAT on what they pay. |
| `einvoice_franchise_fr` | `"true"` for a business that charges no VAT (franchise en base). |

The API has no texts of its own: with `french_notes_enabled` and an empty text,
the invoice goes out without it.

### Quote defaults

A new quote in the app starts with these. The API does not apply them to quotes
it creates.

| Setting | Value |
|---------|-------|
| `default_quote_validity_days` | Days the quote is valid from its issue date, `1` to `365`. Empty for no end date. Anything else is rejected with `400`. |
| `default_quote_notes` | The note the quote starts with. |

### Notifications about quotes

| Setting | Value |
|---------|-------|
| `notify_on_quote_answer` | `"false"` to get no email at the company address when a customer [accepts or rejects a quote](../features/quotes.md#when-a-customer-answers). On when never saved. |

### Notifications about messages

| Setting | Value |
|---------|-------|
| `notify_on_customer_message` | `"false"` to get no email at the company address when a customer [writes about an invoice](../features/customers.md#messages-about-an-invoice) in the portal. On when never saved. |

### Payment confirmations

| Setting | Value |
|---------|-------|
| `payment_confirmation_enabled` | `"true"` to email customers a [payment confirmation](../features/payments.md#payment-confirmations) when a payment arrives, or `"false"`. Off when never saved. Anything else is rejected with `400`. |
| `payment_email_subject`, `payment_email_body` | Your own text for it, see [template variables](../TEMPLATE_VARIABLES.md#payment-confirmation-email-sent-when-a-payment-arrives). Empty for the built-in one. |

### Card fee

Passes on the cost of card payments, see [Card Fee](../features/payments.md#card-fee).

| Setting | Value |
|---------|-------|
| `card_fee_enabled` | `"true"` or `"false"`. Off when never saved. |
| `card_fee_percent` | The percent, such as `"2.9"`, up to the limit where your business is |
| `card_fee_confirm` | `"true"` to confirm that the fee is allowed and costs no more than card payments cost you. Needed to switch the fee on, to raise it, and after a move to another country. It is not stored: `card_fee_confirmed_at`, `card_fee_confirmed_by` and `card_fee_confirmed_country` report who did it, when and where, and are ignored in a request. |

A fee that can't be saved is refused with `400` and a `code`: `CARD_FEE_UNAVAILABLE` (not allowed where
the business is, no company name, or no `STRIPE_PUBLISHABLE_KEY`), `CARD_FEE_PERCENT` (with the
highest percent in `data.limit`) or `CARD_FEE_CONFIRM`.

```
GET /api/v1/settings/card-fee
```

Says what is possible for your business, or for the place in `country` and `state` of the query:

```json
{
  "success": true,
  "data": {
    "has_key": true,
    "limit": 3,
    "problem": null,
    "free_way": true,
    "webhooks_checked": true,
    "missing_events": []
  }
}
```

`limit` is the highest percent, or `null` when there is no fee, with the reason in `problem`:
`country`, `state` or `state_missing`. `company_name` there means that the name of the business is missing.
`has_key` says whether `STRIPE_PUBLISHABLE_KEY` is set, `free_way` whether customers can see another way
to pay, and `missing_events` which events your Stripe webhook doesn't send, as far as it could be
checked (`webhooks_checked`).

### Email templates

`invoice_email_subject`, `invoice_email_body`, `quote_email_subject`, `quote_email_body`,
`payment_email_subject` and `payment_email_body` hold your own text, with its
[variables](../TEMPLATE_VARIABLES.md#email-templates). An empty one sends the
[built-in text](#built-in-emails). A credit note always goes out with the built-in text.

### Automatic statements

Emails customers their [account statement](./customers.md#account-statement) for
the last full week, month or quarter.

| Setting | Value |
|---------|-------|
| `statement_auto_enabled` | `"true"` or `"false"`. Off when never saved. |
| `statement_auto_frequency` | `weekly`, `monthly` (the default) or `quarterly` |
| `statement_auto_day` | The day they go out. For `weekly`, `1` (Monday) to `7`; otherwise the day of the month, `1` to `28`, which for `quarterly` is in the month after the quarter. `1` when never saved. |
| `statement_auto_filter` | Who gets one: `open` (the default) for customers who owe something, `overdue` for those with an overdue invoice, `activity` for those with an invoice, a payment other than one by `credit`, or a refund in the period |

Any other value is rejected with `400`, and so is a day that does not fit the
frequency. `statement_next_run_date` reports the next day they go out, or an
empty string while the schedule is off. The server works it out, so a value sent
here is ignored: it is always after today when the schedule is turned on or its
day changes.

```
GET /api/v1/settings/statement-schedule
```

Reports who would get one if they went out now, when they go out next and how
the latest run went. `frequency`, `day` and `filter` in the query try out other
values without saving them.

```json
{
  "success": true,
  "data": {
    "preview": { "from": "2026-11-01", "to": "2026-11-30", "customers": 12, "without_email": 1 },
    "next_run": "2027-01-01",
    "last_run": {
      "date": "2026-12-01",
      "from": "2026-11-01",
      "to": "2026-11-30",
      "sent": 11,
      "failed": 1,
      "failed_customers": [{ "id": "9f1c...", "name": "Acme Corp" }]
    }
  }
}
```

`without_email` counts the customers who are left out because there is no address
to send to. `last_run` is `null` before the first run, and `failed_customers`
holds at most five.

## Reminder Rules

```
GET    /api/v1/reminder-rules
POST   /api/v1/reminder-rules
PUT    /api/v1/reminder-rules/:id
DELETE /api/v1/reminder-rules/:id
```

The rules that email customers about [invoices](../features/invoices.md#payment-reminders)
and [quotes](../features/quotes.md#reminders) on their own.

```json
{
  "name": "Follow up on the quote",
  "target": "quote",
  "type": "after_sent",
  "days_offset": 5,
  "email_subject": "Your quote {{quote_number}}",
  "email_body": "Hi {{customer_name}},\n\nDo you have any questions about our quote?",
  "is_active": true
}
```

| Field | Value |
|-------|-------|
| `target` | `invoice` (when left out) or `quote`. It can't be changed later. |
| `type` | For invoices `before_due`, `on_due` or `after_due`, for quotes `after_sent` or `before_expiry`. A type of the other target is rejected with `400`. |
| `days_offset` | How many days before or after. `1` or more for quotes. Ignored for `on_due`. |
| `view_condition` | Invoices only: `any` (when left out), `not_viewed` or `viewed`, by whether the customer has opened the invoice. |
| `email_subject`, `email_body` | Plain text. Invoices fill in <code v-pre>{{customer_name}}</code>, <code v-pre>{{invoice_number}}</code>, <code v-pre>{{amount_due}}</code>, <code v-pre>{{due_date}}</code>, <code v-pre>{{total}}</code>, <code v-pre>{{viewed_date}}</code> and <code v-pre>{{early_payment_offer}}</code> (empty when none runs), quotes <code v-pre>{{customer_name}}</code>, <code v-pre>{{quote_number}}</code>, <code v-pre>{{total}}</code> and <code v-pre>{{valid_until}}</code>. |
| `is_active` | Off when left out on create. |

`PUT` takes any of these fields and keeps the rest. Deleting a rule also deletes
the record of the reminders it sent.

## Tax Definitions

```
GET    /api/v1/tax-definitions
POST   /api/v1/tax-definitions
PUT    /api/v1/tax-definitions/:id
DELETE /api/v1/tax-definitions/:id
```

A tax definition has a `name`, a `rate` (up to three decimals), an optional
`description`, the EN 16931 `category_code` used in e-invoices, `is_default`
and `is_active`. `vendor_tax_id` is your registration number for the tax, such
as a GST or QST number: invoices and quotes that charge the tax print it. On
update, a body without `vendor_tax_id` keeps it, and `""` clears it.

A combined tax is made of two or more other taxes, such as Quebec's GST and
QST: send `component_ids` instead of `rate`. Its `rate` is the sum of its taxes'
rates and follows them when one changes. Every definition comes with
`components`, `[]` for a tax with its own rate:

```json
{
  "id": "gst-qst-uuid",
  "name": "GST + QST",
  "rate": 14.975,
  "components": [
    { "id": "gst-uuid", "name": "GST", "rate": 5, "category_code": "S" },
    { "id": "qst-uuid", "name": "QST", "rate": 9.975, "category_code": "S" }
  ]
}
```

The taxes keep the order of `component_ids`. A combined tax can't include
itself, another combined tax or the same tax twice, and a tax that is part of a
combined tax can't combine others (`400`). On update, a body without
`component_ids` keeps the taxes as they are, and `component_ids: []` makes it a
tax with its own `rate` again. A tax can't be deleted while it is part of a
combined tax or used by a product, an invoice, a quote or an expense (`409`).
How documents use combined taxes: [Combined taxes](/api/invoices#combined-taxes).

## Number Preview

```
GET /api/v1/settings/number-preview?kind=invoice&pattern=RE-{YYYY}-{SEQ5}&next=12
```

Returns the number a pattern gives next, without saving anything:

```json
{ "success": true, "data": { "number": "RE-2026-00012", "next": 12, "min": 1 } }
```

`kind` is `invoice`, `quote`, `proforma` or `credit_note`. `pattern` defaults to the stored
one, and `next` to where the sequence stands. `next` and `min` are `null` for a
pattern without `{SEQ}`.

## Built-in Emails

```
GET /api/v1/settings/email-templates?language=de
```

The subject and plain-text body that go out for an invoice, a quote and a payment while no
template is saved, with their [variables](../TEMPLATE_VARIABLES.md#email-templates) in place of the
values:

```json
{
  "success": true,
  "data": {
    "invoice": {
      "subject": "Rechnung {{invoice_number}} von {{from_name}}",
      "body": "Rechnung {{invoice_number}}\n\nHallo {{customer_name}},\n\n..."
    },
    "quote": { "subject": "...", "body": "..." },
    "payment": { "subject": "...", "body": "..." }
  }
}
```

`language` is `en`, `tr`, `de`, `es` or `fr`; anything else gives English. An email takes the
language of its document, customer or workspace, not this one. The body ends with
<code v-pre>{{footer}}</code> when `email_footer_text` is set.

## Update Check

```
GET /api/v1/settings/update-check
```

Owners and Admins only. Reports whether a newer Inkvoice release exists. The server caches
the lookup for 6 hours, so this never waits on GitHub more than once per period.

```json
{
  "success": true,
  "data": {
    "enabled": true,
    "current": "0.3.8",
    "latest": "0.3.9",
    "update_available": true,
    "release_url": "https://github.com/pigontech/inkvoice/releases/latest",
    "checked_at": "2026-11-26T09:00:00.000Z"
  }
}
```

`latest` is `null` when the release could not be read, and `enabled` is `false`
(with `latest: null`) when `UPDATE_CHECK=false`.

## Release Notes

```
GET /api/v1/release-notes
```

Any signed-in user. Lists the GitHub release notes of the installed Inkvoice
version and the ones before it, newest first, for the **What's new** panel.
Newer releases, prereleases and drafts are left out. The server caches the
list for 6 hours and reads it again right after an upgrade.

```json
{
  "success": true,
  "data": {
    "enabled": true,
    "current": "0.6.0",
    "releases": [
      {
        "version": "0.6.0",
        "name": "v0.6.0",
        "date": "2026-12-05T21:23:26Z",
        "body": "82 commits since v0.5.0: every list and form in the dashboard reworked...",
        "url": "https://github.com/pigontech/inkvoice/releases/tag/v0.6.0"
      }
    ],
    "releases_url": "https://github.com/pigontech/inkvoice/releases"
  }
}
```

`body` is the release's Markdown as written on GitHub, and `date` is the date
of the commit the release was cut from. `releases` is empty when the list could
not be read, and `enabled` is `false` (with no releases) when `UPDATE_CHECK=false`.

## Upload Logo

```
POST /api/v1/settings/logo
```

Accepts a multipart form upload. The logo is used in invoice templates.

## Test Email

```
POST /api/v1/settings/test-email
```

Sends a test email to verify SMTP configuration, in the language of the signed-in user.

**Request Body:**

```json
{
  "to": "test@example.com"
}
```
