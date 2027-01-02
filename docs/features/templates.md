# Invoice Templates

Customize the appearance of your invoice PDFs and public invoice pages with Mustache HTML templates.

## Built-in Templates

Inkvoice ships with built-in templates that cover common invoice layouts. You can use them as-is or as a starting point for customization.

They are printed in the customer's language: English, German, French, Spanish or Turkish, and English
for any other. A document's own language comes first, then the customer's, then the one of your
**Region** setting. DIN 5008 is a German layout: it is in German when neither the document nor the
customer has a language. The tax has the name it has in your country, such as VAT, GST or sales tax. To
have another one, type it under **Settings → Tax → Tax label**. Item texts, notes and terms you typed
stay as you wrote them, or are formatted when you turned on
[Markdown](./invoices.md#bold-links-and-lists).

A date format with the name of the month, which you choose under **Settings → General → Date format**,
follows the same language: `D MMMM YYYY` prints 31 December 2026 in English, 31. Dezember 2026 in German
and 31 de diciembre de 2026 in Spanish.

An issued invoice keeps the language it went out in, also when you change the customer's later. A quote
keeps it until you edit it. What went out before Inkvoice 0.9.0 keeps its language: English,
or German with the DIN 5008 template.

Some countries set the language of an invoice. In France an invoice to a consumer must be in French, in
Quebec your customer must get a French version, in Belgium a business invoice must be in the language of
your region, a business in Türkiye uses Turkish with customers in Türkiye, and one in Norway writes in
Norwegian, Swedish, Danish or English. Set the language on the customer or the invoice before you send
it. For a language Inkvoice does not have, such as Dutch, make a template of your own. In Türkiye the legal document is the e-Fatura, e-Arşiv Fatura or e-Serbest Meslek
Makbuzu. Inkvoice does not make them, and a credit note does not correct them. The built-in templates say
so on Turkish invoices of a business there.

Upgrades bring new versions of the built-in templates you have not edited. Once you save changes to one, Inkvoice keeps your version. **Reset to default** in the editor, then **Save**, returns it to the bundled HTML, and later upgrades update it again.

## Custom Templates

### Creating a Template

1. Go to **Settings → Templates** and click **New template**
2. Pick the template to start from. The new one begins as a copy of it, so the
   live preview shows a finished page right away. **Start with an empty
   template** opens a blank editor instead
3. Change the HTML (Mustache syntax) and the styles in it
4. Check the live preview, filled with sample data, or open **Test PDF**
5. Save

### Template Variables

Templates receive the full invoice data as Mustache variables:

| Variable | Description |
|----------|-------------|
| `invoice_number` | Invoice number |
| `issue_date` | Issue date |
| `due_date` | Due date |
| `service_date` | Date of supply (Leistungsdatum), when set |
| `service_period.start`, `service_period.end` | Service period, when set (use <code v-pre>{{#service_period}}…{{/service_period}}</code>) |
| `status` | Invoice status |
| `formatted_subtotal` | Subtotal before tax and discount |
| `tax_summary` | The tax per rate (use <code v-pre>{{#tax_summary}}…{{/tax_summary}}</code>), each with its `label` and `formatted_amount` |
| `formatted_discount` | Discount amount |
| `formatted_total` | Final total |
| `notes`, `notes_html` | Invoice notes as typed, and [with their Markdown](../TEMPLATE_VARIABLES.md#text-with-markdown) |
| `payment_terms`, `payment_terms_html` | Payment terms, the same two ways |
| `currency` | Currency code |
| `labels.title`, `labels.bill_to`, ... | The words of the built-in templates, in the document's language |
| `document_title` | `Quote` or `Credit note` in English, empty on an invoice. On a pro forma invoice its name in the language of the document |
| `is_quote`, `is_credit_note` | True on a quote, on a credit note |
| `is_proforma` | True on a pro forma invoice, together with `is_quote`. See [Pro forma invoices](../TEMPLATE_VARIABLES.md#pro-forma-invoices) for what its page has to say, and which templates are not used for it |
| `corrected_invoice.number`, `corrected_invoice.date` | The invoice a credit note corrects |
| `lines` | Every line of the table in order (use Mustache section syntax to loop) |
| `lines[].is_item`, `is_heading`, `is_text`, `is_subtotal` | What the line is, see [Template Variables](../TEMPLATE_VARIABLES.md#line-items) |
| `lines[].description`, `lines[].description_html` | Description of an item, or the text of any other line, the same two ways |
| `lines[].formatted_quantity` | Quantity, written like the amounts (`6,5` where they have a decimal comma) |
| `lines[].quantity` | The same as a raw number, always with a decimal point |
| `lines[].unit_price` | Unit price |
| `lines[].formatted_unit_price` | The same with its currency and up to six decimals (cents on documents sent before 0.9.0) |
| `lines[].line_total` | Line total |
| `lines[].formatted_subtotal` | What a subtotal comes to |
| `customer.name` | Customer name |
| `customer.email` | Customer email |
| `customer.address_line1` | Customer address |
| `company.name` | Your business name |
| `company.email` | Your business email |
| `company.address` | Your business address |
| `company.logo` | Your business logo, the image itself for <code v-pre>&lt;img src="{{company.logo}}"&gt;</code> |

The full list is in [Template Variables](../TEMPLATE_VARIABLES.md).

### Credit Notes and Quotes

One template prints invoices, credit notes and quotes. The built-in ones title each as what it is. A
credit note names the invoice it corrects with its date, and has no due date, payment terms or bank
details. A quote says until when it is valid.

In German a credit note is a "Rechnungskorrektur", on paper, in the email and on the online page. The
app itself says "Gutschrift", but in German and Austrian tax law that is the name of an invoice the
customer writes.

A template you edited or made yourself stays as it is, in its own language, so it may still title a
credit note "Invoice". Put this where it says "Invoice":

```mustache
{{labels.title}}
```

[Template Variables](../TEMPLATE_VARIABLES.md#document-fields) shows how to name the corrected invoice
and how to leave the bank details out, and has [all the labels](../TEMPLATE_VARIABLES.md#labels).

### Installing Templates

You can install templates from a URL or upload a template file. Templates can also be updated from their remote source.

### Default Template

Set any template as the default. New invoices will use the default template unless you select a different one.
