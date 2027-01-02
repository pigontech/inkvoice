::: v-pre

# Template Variables

The reference list of every `{{token}}` you can use in invoice / quote templates and email templates.

Inkvoice templates are rendered by [Mustache](https://mustache.github.io/), so the syntax is identical to the examples below: plain variables for output, section tags for loops/conditionals, and inverted section tags for the "empty" branch.

```mustache
{{name}}
{{#section}}…{{/section}}
{{^section}}…{{/section}}
```

The actual context is built in `packages/backend/src/services/pdf.service.ts` (`buildInvoiceContext`, `buildQuoteContext`) and `packages/backend/src/services/email-templates.ts`. If a value isn't listed below, it isn't available — adding a new one means extending those builders and re-deploying.

---

## Invoice and quote templates

These tokens are available to anything rendered by `pdf.service.ts` (the PDF route, the in-app preview, the public share page). Credit notes and quotes use the same context shape, so a single template can serve all three.

### Document fields

| Token                  | Type            | Notes                                                                                       |
| ---------------------- | --------------- | ------------------------------------------------------------------------------------------- |
| `{{invoice_number}}`   | string          | The document number. For quotes, this contains the `quote_number` so the same template renders both. |
| `{{issue_date}}`       | string          | Already locale-formatted (`Intl.DateTimeFormat` or `date_format` setting). A format with the name of the month is in the language of the document. |
| `{{due_date}}`         | string \| null  | Locale-formatted. For quotes, the date the quote is valid until. Empty when the document has none (use `{{#due_date}}…{{/due_date}}` to hide it). |
| `{{has_month_names}}`  | boolean         | True when the dates have the name of the month, such as `30 September 2026`, for a layout that gives them more room. |
| `{{status}}`           | string          | `draft`, `sent`, `paid`, `overdue`, `voided`, etc.                                          |
| `{{document_title}}`   | string          | `Quote` for quotes, `Credit note` for credit notes, `Pro forma invoice` for pro forma invoices; absent for invoices, see below. |
| `{{is_quote}}`         | boolean         | True only on quotes and pro forma invoices, for `{{#is_quote}}…{{/is_quote}}`.              |
| `{{is_proforma}}`      | boolean         | True only on [pro forma invoices](#pro-forma-invoices).                                     |
| `{{is_credit_note}}`   | boolean         | True only on credit notes.                                                                  |
| `{{#corrected_invoice}}` | section       | The invoice a credit note corrects. Inside: `{{corrected_invoice.number}}`, `{{corrected_invoice.date}}` (already formatted) and `{{corrected_invoice.dated}}` (the date as it follows the number: `dated 01.12.2026`). Absent on invoices and quotes, and on a credit note without an invoice, such as an imported one. |
| `{{currency}}`         | string          | ISO 4217 code (`USD`, `EUR`, …).                                                            |
| `{{payment_terms}}`    | string \| null  | Free-form. Presets (`Net 30`, `Due on receipt`) print in the invoice's language.            |
| `{{{payment_terms_html}}}` | string \| null | The same [with its Markdown](#text-with-markdown).                                       |
| `{{notes}}`            | string \| null  | Free-form footer notes. May contain line breaks: give its element `white-space: pre-line` to show them. |
| `{{{notes_html}}}`     | string \| null  | The same [with its Markdown](#text-with-markdown).                                          |

This is how the built-in templates name the document, in the customer's language, and leave out of a
credit note what asks for money:

```mustache
<h1>{{labels.title}} {{invoice_number}}</h1>
{{#corrected_invoice}}
  <p>{{labels.corrected_invoice}} {{corrected_invoice.number}} {{corrected_invoice.dated}}</p>
{{/corrected_invoice}}
{{^is_credit_note}}
  <p>{{{company.bank_details}}}</p>
{{/is_credit_note}}
```

`document_title` is English in every language, for templates that were made before there were labels. Only
on a pro forma invoice it is in the language of the document. An invoice has none, nor `is_quote`, `is_credit_note` and `corrected_invoice`, so its own words go into the
empty branch: `{{document_title}}{{^document_title}}Invoice{{/document_title}}`.

The amounts of a credit note are negative.

### Pro forma invoices

A [pro forma invoice](./features/quotes.md#pro-forma-invoices) prints like a quote, with `is_quote` and
`is_proforma` both true, and it asks for payment: `{{labels.bank_details}}` says what
`{{labels.pay_by_transfer}}` says, and it has a [payment QR code](#payment-qr-code).

The page has to say that it is not a tax invoice. The built-in templates print it like this, the first one
under the title and the second one under the totals:

```mustache
{{#labels.not_an_invoice}}<p>{{labels.not_an_invoice}}</p>{{/labels.not_an_invoice}}
{{#labels.tax_on_invoice}}<p>{{labels.tax_on_invoice}}</p>{{/labels.tax_on_invoice}}
```

A template of your own that has no `{{labels.not_an_invoice}}` prints both sentences in front of the notes, or
at the end of the page when it prints no notes. When it has no `{{company.bank_details}}` either, they stand
there too. A template with neither `{{labels.title}}` nor `{{document_title}}` is not used for a pro forma
invoice, which then prints in the Inkvoice template: a title you typed, such as "Invoice", would be wrong on
it. Where the tax is left to the invoice, `{{labels.tax}}`, the
`tax_rate`, `tax_label` and `tax_text` of the lines and `{{#tax_summary}}` are empty.

### Labels

The words of the built-in templates, in the language of the document: English, German, French, Spanish
or Turkish, and English for any other. It is the document's own language, else the customer's, else that
of your **Region** setting. A template can have a language of its own instead of the last one, as DIN 5008
has with `<html data-default-lang="de">`. Write `{{labels.bill_to}}` where a template of your own says "Bill to", and
the page is in each customer's language. Words you type yourself stay as they are.

```mustache
<html lang="{{labels.lang}}">
<th>{{labels.description}}</th><th>{{labels.quantity}}</th><th>{{labels.tax}}</th>
<p>{{labels.phone}}{{labels.colon}} {{customer.phone}}</p>
```

| Token                                   | In English                                                    |
| --------------------------------------- | ------------------------------------------------------------- |
| `{{labels.title}}`                      | `Invoice`, `Credit note`, `Quote` or `Pro forma invoice`      |
| `{{labels.number}}`                     | `No.`                                                         |
| `{{labels.not_an_e_document}}`          | On Turkish invoices and credit notes of a business in Türkiye, that the page does not replace an e-Fatura, e-Arşiv Fatura or e-Serbest Meslek Makbuzu. Empty on all others |
| `{{labels.not_an_invoice}}`             | On a pro forma invoice, that it is not a tax invoice. Empty on all others |
| `{{labels.tax_on_invoice}}`             | On a pro forma invoice that leaves its tax to the invoice, that the total includes tax. Empty on all others |
| `{{labels.issued}}`                     | `Issued`                                                      |
| `{{labels.issue_date}}`                 | `Invoice date`, `Credit note date` or `Quote date`            |
| `{{labels.due_date}}`                   | `Due date`, on a quote or pro forma invoice `Valid until`     |
| `{{labels.corrected_invoice}}`          | `For invoice`                                                 |
| `{{labels.service_date}}`               | `Service date`                                                |
| `{{labels.service_period}}`             | `Service period`                                              |
| `{{labels.from}}`                       | `From`                                                        |
| `{{labels.bill_to}}`                    | `Bill to`                                                     |
| `{{labels.phone}}`                      | `Phone`                                                       |
| `{{labels.tax_id}}`                     | `VAT ID` when it starts like one, such as `DE123456789`, else `Tax ID` |
| `{{labels.customer_tax_id}}`            | The same for the customer                                     |
| `{{labels.customer_tax_id_full}}`       | `Customer VAT ID` or `Customer tax ID`                        |
| `{{labels.tax_number}}`                 | `Tax number`                                                  |
| `{{labels.amounts_in}}`                 | `All amounts in EUR`, with the document's currency            |
| `{{labels.description}}`                | `Description`                                                 |
| `{{labels.quantity}}`                   | `Qty`                                                         |
| `{{labels.unit}}`                       | `Unit`                                                        |
| `{{labels.unit_price}}`                 | `Unit price`                                                  |
| `{{labels.unit_price_net}}`             | `Unit price (net)`                                            |
| `{{labels.tax}}`                        | `VAT`, `GST`, `Sales tax` or `Tax`, by the country of your business, or your **Tax label** from Settings |
| `{{labels.line_total}}`                 | `Amount`, of a line                                           |
| `{{labels.line_total_net}}`             | `Total (net)`, of a line                                      |
| `{{labels.subtotal}}`                   | `Subtotal`                                                    |
| `{{labels.total_net}}`                  | `Total (excl. tax)`, or `Subtotal` when a discount or no tax follows |
| `{{labels.discount}}`                   | `Discount`                                                    |
| `{{labels.subtotal_after_discount}}`    | `Subtotal after discount`                                     |
| `{{labels.total}}`                      | `Total`                                                       |
| `{{labels.total_gross}}`                | `Total (incl. tax)`, or `Total` without a tax                 |
| `{{labels.early_payment_discount}}`     | `Early payment discount`                                      |
| `{{labels.early_payment_discount_applied}}` | `Early payment discount applied`                              |
| `{{labels.amount_paid}}`                | `Amount paid`                                                 |
| `{{labels.credit_notes}}`               | `Credit notes`                                                |
| `{{labels.balance_adjustment}}`         | `Balance adjustment`                                          |
| `{{labels.amount_due}}`                 | `Amount due`                                                  |
| `{{labels.payments_received}}`          | `Payments received`                                           |
| `{{labels.date}}`                       | `Date`                                                        |
| `{{labels.method}}`                     | `Method`                                                      |
| `{{labels.reference}}`                  | `Reference`                                                   |
| `{{labels.amount}}`                     | `Amount`                                                      |
| `{{labels.payment_terms}}`              | `Payment terms`                                               |
| `{{labels.bank_details}}`               | `Bank details`, on a pro forma invoice the words of `{{labels.pay_by_transfer}}` |
| `{{labels.pay_by_transfer}}`            | `Payment by transfer to the following bank account`           |
| `{{labels.payment_code}}`               | `SEPA payment QR code`                                        |
| `{{labels.scan_to_pay}}`                | `Scan to pay`                                                 |
| `{{labels.scan_to_pay_hint}}`           | `Scan this code with your banking app to pre-fill the transfer.` |
| `{{labels.notes}}`                      | `Notes`                                                       |
| `{{labels.view_online}}`                | `View this invoice online`, or credit note or quote           |
| `{{labels.view_online_short}}`          | `View online`                                                 |
| `{{labels.view_online_hint}}`           | `Scan the QR code to open the up-to-date version.`            |
| `{{labels.colon}}`                      | `:`. French has a space before it                             |
| `{{labels.lang}}`                       | The language's code, such as `de`                             |

A document keeps the language it went out in, also when the customer's changes later. One that went out
before Inkvoice 0.9.0 keeps the words its built-in template had then.

### Money totals

All `formatted_*` values are pre-formatted with the active locale, currency, and `number_format` setting — drop them in directly.

| Token                       | Type    | Notes                                                                  |
| --------------------------- | ------- | ---------------------------------------------------------------------- |
| `{{formatted_subtotal}}`    | string  | Sum of line totals before tax/discount.                                |
| `{{has_discount}}`          | boolean | Use to gate the discount row.                                          |
| `{{formatted_discount}}`    | string  | Pre-formatted discount amount.                                         |
| `{{has_subtotal_after_discount}}` | boolean | True when a document discount is present.                        |
| `{{formatted_subtotal_after_discount}}` | string | Net after discount (the taxable base).                   |
| `{{#tax_summary}}`          | section | One entry per tax rate (two taxes at the same rate get one each), after the discount. A combined tax such as GST + QST gives one entry per tax. Inside: `{{label}}` (the tax's name, or `{{labels.tax}}` for one without), `{{rate}}`, `{{formatted_amount}}`, and `{{name}}` (the name, or `Tax 20%` for one without). |
| `{{formatted_total}}`       | string  | Grand total. On a quote with [optional lines](./features/quotes.md#optional-lines) it has the chosen ones only. |
| `{{with_all_options}}`      | string \| null | `With all options: €1,500.00`, on a quote with optional lines that nobody has accepted yet. Empty otherwise. |

### Cash discount (early-payment / Skonto)

An invoice that offers an early-payment discount says so in one sentence, in its own language. It is the
offer as the invoice was issued, so it stays the same after the last day and after a payment.

| Token                             | Type     | Notes                                                              |
| --------------------------------- | -------- | ------------------------------------------------------------------ |
| `{{early_payment_offer}}`         | string \| null | `2% discount if you pay by 10 January 2027: 980.00 instead of 1,000.00`. Empty when the invoice offers none (use `{{#early_payment_offer}}…{{/early_payment_offer}}` to leave out its row). |
| `{{#has_cash_discount_applied}}`  | boolean  | True once the early-payment discount has been applied.             |
| `{{formatted_cash_discount_applied}}` | string | Pre-formatted discount amount given up.                           |

### Payments and what is still open

An invoice printed or downloaded again shows what happened to it since: the payments, the credit
notes issued against it and a small difference written off.

| Token                                 | Type    | Notes                                                              |
| ------------------------------------- | ------- | ------------------------------------------------------------------ |
| `{{#has_payments}}`                   | boolean | True once a payment is recorded.                                   |
| `{{formatted_amount_paid}}`           | string  | All payments together.                                             |
| `{{#has_credit_notes_applied}}`       | boolean | True when issued credit notes lower what is open.                  |
| `{{formatted_credit_notes_applied}}`  | string  | What they take off it. Never more than was open: what a paid invoice is credited is not in it. |
| `{{#has_small_difference}}`           | boolean | True when a small difference was written off.                      |
| `{{formatted_small_difference}}`      | string  | The amount written off. A bad debt is not named: it is still owed. |
| `{{#has_deductions}}`                 | boolean | True when any of these, or an early-payment discount taken, lowers the total. Use it to gate the balance row. |
| `{{formatted_open_amount}}`           | string  | What is still open after all of them.                              |
| `{{formatted_balance_due}}`           | string  | What is open without the credit notes, for a template that has no row for them. |
| `{{#payments}}`                       | section | One entry per payment. Inside: `{{payment_date}}`, `{{method_label}}` (such as `Bank transfer`, in the document's language), `{{method}}` (its code, such as `bank_transfer`), `{{reference}}`, `{{formatted_amount}}`. |

Print `{{formatted_open_amount}}` only together with the rows for the credit notes and the small
difference, or the figures don't add up:

```mustache
{{#has_payments}}<tr><td>{{labels.amount_paid}}</td><td>&minus;{{formatted_amount_paid}}</td></tr>{{/has_payments}}
{{#has_credit_notes_applied}}<tr><td>{{labels.credit_notes}}</td><td>&minus;{{formatted_credit_notes_applied}}</td></tr>{{/has_credit_notes_applied}}
{{#has_small_difference}}<tr><td>{{labels.balance_adjustment}}</td><td>&minus;{{formatted_small_difference}}</td></tr>{{/has_small_difference}}
{{#has_deductions}}<tr><td>{{labels.amount_due}}</td><td>{{formatted_open_amount}}</td></tr>{{/has_deductions}}
```

A template you edited keeps `{{formatted_balance_due}}` and goes on without the credit notes until you
add these rows.

### Company (your business)

Pulled from the **Settings** page.

| Token                       | Notes                                          |
| --------------------------- | ---------------------------------------------- |
| `{{company.name}}`          |                                                |
| `{{company.email}}`         |                                                |
| `{{company.phone}}`         |                                                |
| `{{company.address}}`       | Newlines pre-converted to `<br>`. Built from the address fields, or the typed address text when there is one. |
| `{{company.address_inline}}` | The address on one line, comma separated.     |
| `{{company.tax_id}}`        | VAT ID (or the business tax ID).               |
| `{{company.tax_number}}`    | Tax number from the tax office (Steuernummer). |
| `{{company.tax_number_without_vat_id}}` | The tax number of a business in Germany that has no VAT ID, as one of the two has to be on its invoices. Empty everywhere else, and on documents issued before version 0.9.0. |
| `{{#tax_registrations}}`    | Section: your registration number for each tax the document charges, from **Settings → Tax**, such as the GST and QST numbers on a Quebec invoice. Only taxes with a number, in the order the document first charges them. Inside: `{{label}}` (such as `GST No.`), `{{name}}` (the tax's name), `{{number}}`. |
| `{{company.logo}}`          | Data-URI; drop into `<img src="…">` directly. |
| `{{company.bank_details}}`  | Newlines pre-converted to `<br>`. Built from the bank fields (holder, bank name, IBAN, BIC), or the typed bank text when there is one. |

### Customer

| Token                            | Notes                                                              |
| -------------------------------- | ------------------------------------------------------------------ |
| `{{customer.name}}`              |                                                                    |
| `{{customer.contact_person}}`    | The person to address at a company. Empty when none is set.        |
| `{{customer.email}}`             |                                                                    |
| `{{customer.phone}}`             |                                                                    |
| `{{customer.address_line1}}`     |                                                                    |
| `{{customer.address_line2}}`     |                                                                    |
| `{{customer.city}}`              |                                                                    |
| `{{customer.state}}`             |                                                                    |
| `{{customer.postal_code}}`       |                                                                    |
| `{{customer.country}}`           | ISO 3166-1 alpha-2 code (`US`, `TR`, …).                           |
| `{{customer.country_name}}`      | Full country name in the active locale (`United States`, `Türkiye`).|
| `{{#customer.place_lines}}`      | Section: the lines below the street, each as `{{.}}`. City, state and postal code in the order the customer's country writes them (`53115 Bonn`, `New York, NY 10014`), then the country's name. Empty on documents issued before version 0.9.0. |
| `{{customer.tax_id}}`            |                                                                    |

### Line items

`{{#lines}}` has every row of the table, in order. A line is an item, a heading, a text or a subtotal, and
one of four flags says which:

```mustache
{{#lines}}
  {{#is_heading}}<tr><th colspan="5">{{description}}</th></tr>{{/is_heading}}
  {{#is_text}}<tr><td colspan="5">{{description}}</td></tr>{{/is_text}}
  {{#is_subtotal}}
    <tr><td colspan="4">{{description}}</td><td>{{formatted_subtotal}}</td></tr>
  {{/is_subtotal}}
  {{#is_item}}
    <tr>
      <td>{{description}}</td>
      <td>{{formatted_quantity}} {{unit}}</td>
      <td>{{formatted_unit_price}}</td>
      <td>{{tax_label}}</td>
      <td>{{formatted_line_total}}</td>
    </tr>
  {{/is_item}}
{{/lines}}
```

You can leave the flags out and print the same cells for every line. On a heading, a text and a subtotal the
tokens for quantity, unit, price, tax and total are empty, only a subtotal has its amount in
`{{formatted_line_total}}`. A template from before the flags prints such a row without any change to it.

| Token                          | Notes                                                |
| ------------------------------ | ---------------------------------------------------- |
| `{{#is_item}}`, `{{#is_heading}}`, `{{#is_text}}`, `{{#is_subtotal}}` | What the line is. |
| `{{formatted_subtotal}}`       | On a subtotal: what the items above it add up to, since the last heading or subtotal. Anywhere else in the table this is the subtotal of the document. |
| `{{description}}`              | Free text from the line item, the text of a heading or the name of a subtotal. May contain line breaks: give its cell `white-space: pre-line` to show them. |
| `{{{description_html}}}`       | The same [with its Markdown](#text-with-markdown).   |
| `{{formatted_quantity}}`       | The quantity, written like the amounts: `6,5` where they have a decimal comma. |
| `{{quantity}}`                 | Raw number, always with a decimal point.             |
| `{{unit}}`                     | The unit in the document's language: `piece`, `hour`, `day` in English, `Stück`, `Stunde`, `Tag` in German. A unit you added prints as you typed it. |
| `{{unit_price}}`               | Raw number.                                          |
| `{{formatted_unit_price}}`     | Pre-formatted with currency, and with the decimals the price has, up to six (`$0.0125`). Net prices worked out from prices including tax have the usual two, and so has every price on a document sent before version 0.9.0. |
| `{{tax_label}}`                | The line's tax as the document should print it: `20%`, or for a combined tax each tax with its own rate, such as `GST 5% + QST 9.975%`. On a document with a combined tax, a line with one tax is named too (`GST 5%`). Revenu Québec doesn't allow the summed rate (14.975%) on an invoice, so print this rather than `{{tax_rate}}%`. |
| `{{tax_text}}`                 | The same for a place without a heading: `VAT 20%`, in the document's language. |
| `{{tax_rate}}`                 | Number (e.g. `20` for 20%). On a line with a combined tax, the label without its last `%` (`GST 5% + QST 9.975`), so an older template that prints `{{tax_rate}}%` still names each tax. |
| `{{line_total}}`               | Raw number.                                          |
| `{{formatted_line_total}}`     | Pre-formatted with currency.                         |
| `{{option_label}}`             | On an [optional line of a quote](./features/quotes.md#optional-lines): `Optional`, and once the customer has chosen `Optional, chosen` or `Optional, not chosen`, in the document's language. Empty on every other line. |
| `{{#is_optional}}`, `{{#is_selected}}` | True for an optional line, and for one that is chosen. |
| `{{#is_left_out}}`             | True for an optional line that is not chosen, so not in the totals and subtotals. |

On an optional line `{{description}}` also ends with the label in brackets, as in `Hosting (Optional)`, so a
template from before there were options says it too. `{{{description_html}}}` doesn't: print
`{{option_label}}` next to it.

### Custom fields

The [fields you add yourself](./features/custom-fields.md) come in two ways. `{{#custom_fields}}` goes through
the ones that have **Show on documents** on, in the order of your settings:

```mustache
{{#custom_fields}}
  <p>{{label}}{{labels.colon}} {{#url}}<a href="{{url}}">{{value}}</a>{{/url}}{{^url}}{{value}}{{/url}}</p>
{{/custom_fields}}
```

| Token                             | Notes                                                             |
| --------------------------------- | ----------------------------------------------------------------- |
| `{{#custom_fields}}`              | The fields of the document. Inside `{{#lines}}`, those of the line. Only fields with a value are in it. |
| `{{#customer.custom_fields}}`     | The fields of the customer, for a document that is out as they were on that day. |
| `{{label}}`, `{{value}}`          | Inside: the label, and the value as the document prints it: dates and numbers in its format, a ticked box as `Yes` in its language. |
| `{{url}}`                         | Inside: the address of a link, empty for every other type.        |
| `{{key}}`                         | Inside: the field's key.                                          |
| `{{custom.<key>}}`                | One field by its key, such as `{{custom.po_number}}`, also with **Show on documents** off. Empty when the document has no value for it. Inside `{{#lines}}`, a field of the line. |
| `{{customer.custom.<key>}}`       | One field of the customer.                                        |

### Text with Markdown

With [Markdown](./features/invoices.md#bold-links-and-lists) turned on, descriptions, notes and payment
terms can have bold and italic words, links and lists. `{{{description_html}}}`, `{{{notes_html}}}` and
`{{{payment_terms_html}}}` print them. They need three braces, because they are HTML: `strong`, `em`, `a`,
`ul`, `ol`, `li` and `br`, and nothing else. Everything the user typed in them is escaped, HTML too, so
three braces are safe here. On a document without Markdown they have the text as typed, escaped, so one
template does for both:

```mustache
<td style="white-space: pre-line">{{{description_html}}}</td>

{{#notes}}<div style="white-space: pre-line">{{{notes_html}}}</div>{{/notes}}
```

A list is not allowed inside a `<p>`, so take a `<div>`. `{{description}}`, `{{notes}}` and
`{{payment_terms}}` stay the text as typed: a template of your own that has them goes on printing what it
did, with the signs.

### Notes of an invoice from France

What a business in France saved under [Settings → E-invoicing](./features/france-e-invoicing.md#set-up-your-business):
the kind of operation, recovery costs, late payment and early payment. The built-in templates print it under
the payment terms. In a template you edited or made yourself, add the line:

```mustache
{{#legal_notes}}<div>{{{legal_notes_html}}}</div>{{/legal_notes}}
```

`{{legal_notes}}` is the same as plain text with a line break after each. Both are empty for businesses
elsewhere, on quotes, and on an invoice issued before the texts were saved. A credit note has only the kind
of operation.

### Merged drafts

A [consolidated invoice](./features/invoices.md#consolidated-invoice) can print its lines under the drafts
they come from. In `{{#lines}}` each draft then starts with a heading (its date, and its number when you
gave it one) and ends with a subtotal, and a late fee comes last. There is nothing to add for it.

Templates from before `{{#lines}}` have these two instead, which still work. `{{#items}}` has the lines
without the headings of the drafts, and `{{#merged_drafts}}` is only present on such an invoice. Print one
of them, never both:

```mustache
{{#merged_drafts}}
  {{#sources}}
    <tr><td colspan="2">{{invoice_number}}</td></tr>
    {{#items}}<tr><td>{{description}}</td><td>{{formatted_line_total}}</td></tr>{{/items}}
    <tr><td>{{labels.subtotal}}</td><td>{{formatted_subtotal}}</td></tr>
  {{/sources}}
  {{#late_fees}}<tr><td>{{description}}</td><td>{{formatted_line_total}}</td></tr>{{/late_fees}}
{{/merged_drafts}}
{{^merged_drafts}}
  {{#items}}<tr><td>{{description}}</td><td>{{formatted_line_total}}</td></tr>{{/items}}
{{/merged_drafts}}
```

Older ones use `{{#consolidated}}` for the same, without `late_fees`. It still works, but is absent on an
invoice with a late fee, so such a template prints that invoice as a plain list.

### Watermark (DRAFT / PAID / etc.)

Only present when `Watermark enabled` is on **and** an image is uploaded.

```mustache
{{#watermark}}
  <div class="watermark"><img src="{{image}}" alt="{{status}}"></div>
{{/watermark}}
```

| Token                | Notes                                            |
| -------------------- | ------------------------------------------------ |
| `{{watermark.image}}`  | Data-URI of the uploaded watermark.            |
| `{{watermark.status}}` | The current document status (`draft`, `paid`).|

### QR code

Only present when `pdf_qr_code_enabled` is on, the document is published (has a share token), and a `public_url` is configured. A quote that a Viewer or an external accountant opens in the app or downloads has none, because the code is the link to accept it with. The copy the customer gets has it.

```mustache
{{#qr}}
  <img src="{{image}}" alt="Scan to view">
  <div>{{url}}</div>
{{/qr}}
```

---

### Payment QR code

A SEPA QR code (EPC, GiroCode) that fills in a transfer in the customer's banking app. Only present when **Add a scannable payment QR code to invoices** is on in Settings, your IBAN is filled in, the invoice is in euros and not voided, and something on it is still open. A pro forma invoice has one for its whole total, until it was turned into an invoice.

```mustache
{{#epc_qr}}
  <img src="{{epc_qr.image}}" alt="{{labels.payment_code}}" style="width:24mm;height:24mm">
  <p>{{labels.scan_to_pay_hint}}</p>
{{/epc_qr}}
```

## Email templates

Emails are rendered in `services/email-templates.ts`. The invoice, quote and payment
confirmation emails can be rewritten under **Settings > Email > Email templates** (settings
`invoice_email_subject`, `invoice_email_body`, `quote_email_subject`, `quote_email_body`,
`payment_email_subject`, `payment_email_body`). Saved text is a plain-text
Mustache template: a blank subject or body keeps the built-in one, web addresses in the body become
links, and a template that does not parse is refused when you save it.

The built-in emails are in English, German, French, Spanish or Turkish: in the language of the
document, else of the customer, else of the workspace, and in English for any other language. Emails
to the people who sign in, such as an invitation or a password reset, are in the workspace's language.
A saved template is one text for every customer. Its values follow the same order, so a German customer
gets `{{total}}` as `1.200,00 €` unless the document says otherwise.

A currency without a symbol is named by its code in the amount already, as in `TRY 1,250.00`. There
`{{total}} {{currency}}` says the code once.

### Invoice email, sent when you click "Send" on an invoice

| Token                  | Notes                                                                |
| ---------------------- | -------------------------------------------------------------------- |
| `company_name`         | Your company name.                                                   |
| `from_name`            | The `email_from_name` setting, falling back to the company name.     |
| `customer_name`        |                                                                      |
| `invoice_number`       |                                                                      |
| `total`                | Pre-formatted, with its currency symbol or code.                     |
| `currency`             | The currency code, such as `EUR`.                                    |
| `due_date`             | Pre-formatted, may be `null`.                                        |
| `early_payment_offer`  | The early-payment discount the invoice offers, in one sentence, while it can still be taken. A line with nothing else on it is left out when there is none. |
| `public_url`           | Public share link (only present if invoice is published).            |
| `custom_message`       | Optional message passed by the sender.                               |
| `footer`               | The `email_footer_text` setting.                                     |

A credit note always goes out with the built-in text, because a saved text is written for invoices.
It names the credit note, its total and the invoice it corrects, and has no due date. Subject and
message can still be changed in the send dialog.

### Quote email, sent when you click "Send" on a quote

The same tokens, with `quote_number` for `invoice_number` and `valid_until` (pre-formatted, may be
`null`) for `due_date`.

### Payment confirmation email, sent when a payment arrives

| Token                  | Notes                                                                |
| ---------------------- | -------------------------------------------------------------------- |
| `company_name`         | Your company name.                                                   |
| `from_name`            | The `email_from_name` setting, falling back to the company name.     |
| `customer_name`        |                                                                      |
| `invoice_number`       |                                                                      |
| `amount_paid`          | This payment, as a pre-formatted currency string.                    |
| `payment_date`         | Pre-formatted.                                                       |
| `payment_method`       | In the email's language, such as "Bank transfer". Empty for "Other". |
| `card_fee`             | The [card fee](./features/payments.md#card-fee) paid on top, pre-formatted. Empty without one. |
| `card_total`           | `amount_paid` and `card_fee` together, pre-formatted. Empty without a fee. |
| `amount_due`           | What is still open, as a pre-formatted currency string.              |
| `total`                | The invoice total, as a pre-formatted currency string.               |
| `currency`             |                                                                      |
| `public_url`           | Public share link (only present if invoice is published).            |
| `footer`               | The `email_footer_text` setting.                                     |

The built-in emails add the footer from the `email_footer_text` setting if set; a saved body
includes it only where it uses `{{footer}}`.

### Portal welcome email, sent when you enable client-portal access on a customer (not editable)

In the customer's language, else the workspace's.

| Token            | Notes                                                                  |
| ---------------- | ---------------------------------------------------------------------- |
| `company_name`   |                                                                        |
| `customer_name`  |                                                                        |
| `portal_url`     | The customer's tokenized portal URL.                                   |

### Message email, sent to a customer when you write about an invoice (not editable)

In the language of the invoice, else the customer's, else the workspace's.

| Token            | Notes                                                                  |
| ---------------- | ---------------------------------------------------------------------- |
| `company_name`   |                                                                        |
| `customer_name`  |                                                                        |
| `invoice_number` | An invoice's or a credit note's.                                       |
| `message`        | As you typed it. HTML in it stays text.                                |
| `portal_url`     | The customer's tokenized portal URL, at the messages of this invoice.  |

---

## Adding a new variable

1. Add the field to the relevant context builder (`buildInvoiceContext`, `buildQuoteContext`, or one of the email-template functions). A word goes into every language of `services/document-words.ts`.
2. Update **this file** so template authors can find it.
3. If your new field needs locale-aware formatting, do it in the builder — never expect templates to do `Intl.*` themselves.

:::
