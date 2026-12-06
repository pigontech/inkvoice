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
| `items` | Array of line items (use Mustache section syntax to loop) |
| `items[].description` | Line item description |
| `items[].quantity` | Line item quantity |
| `items[].unit_price` | Line item unit price |
| `items[].line_total` | Line item total |
| `customer.name` | Customer name |
| `customer.email` | Customer email |
| `customer.address_line1` | Customer address |
| `business.name` | Your business name |
| `business.email` | Your business email |
| `business.address` | Your business address |
| `business.logo_url` | Your business logo URL |

### Installing Templates

You can install templates from a URL or upload a template file. Templates can also be updated from their remote source.

### Default Template

Set any template as the default. New invoices will use the default template unless you select a different one.
