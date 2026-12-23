# Invoice Templates

Customize the appearance of your invoice PDFs and public invoice pages with Mustache HTML templates.

## Built-in Templates

Inkvoice ships with built-in templates that cover common invoice layouts. You can use them as-is or as a starting point for customization.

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
| `subtotal` | Subtotal before tax and discount |
| `tax_total` | Total tax amount |
| `discount_amount` | Discount amount |
| `total` | Final total |
| `notes` | Invoice notes |
| `payment_terms` | Payment terms |
| `currency` | Currency code |
| `document_title` | `Quote` or `Credit note`, empty on an invoice |
| `is_quote`, `is_credit_note` | True on a quote, on a credit note |
| `corrected_invoice.number`, `corrected_invoice.date` | The invoice a credit note corrects |
| `items` | Array of line items (use Mustache section syntax to loop) |
| `items[].description` | Line item description |
| `items[].quantity` | Line item quantity |
| `items[].unit_price` | Line item unit price |
| `items[].formatted_unit_price` | The same with its currency and up to six decimals |
| `items[].line_total` | Line item total |
| `customer.name` | Customer name |
| `customer.email` | Customer email |
| `customer.address_line1` | Customer address |
| `business.name` | Your business name |
| `business.email` | Your business email |
| `business.address` | Your business address |
| `business.logo_url` | Your business logo URL |

The full list is in [Template Variables](../TEMPLATE_VARIABLES.md).

### Credit Notes and Quotes

One template prints invoices, credit notes and quotes. The built-in ones title each as what it is. A
credit note names the invoice it corrects with its date, and has no due date, payment terms or bank
details. A quote says until when it is valid.

The German DIN 5008 template says "Rechnungskorrektur", and so do the German email and online page. The
app itself says "Gutschrift", but in German and Austrian tax law that is the name of an invoice the
customer writes.

A template you edited or made yourself stays as it is, so it may still title a credit note "Invoice".
Put this where it says "Invoice":

```mustache
{{document_title}}{{^document_title}}Invoice{{/document_title}}
```

[Template Variables](../TEMPLATE_VARIABLES.md#document-fields) shows how to name the corrected invoice
and how to leave the bank details out.

### Installing Templates

You can install templates from a URL or upload a template file. Templates can also be updated from their remote source.

### Default Template

Set any template as the default. New invoices will use the default template unless you select a different one.
