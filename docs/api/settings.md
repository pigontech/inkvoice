# Settings API

## Get All Settings

```
GET /api/v1/settings
```

Returns all business settings as key-value pairs.

## Update Settings

```
PUT /api/v1/settings
```

**Request Body:**

```json
{
  "business_name": "My Company",
  "business_email": "hello@mycompany.com",
  "business_phone": "+1-555-0100",
  "business_address": "123 Main St",
  "business_city": "New York",
  "business_state": "NY",
  "business_postal_code": "10001",
  "business_country": "US",
  "business_tax_id": "US987654321",
  "default_currency": "USD",
  "invoice_prefix": "INV-",
  "invoice_next_number": 1001,
  "default_payment_terms": "Net 30",
  "default_notes": "Thank you for your business"
}
```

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

### Quote defaults

A new quote in the app starts with these. The API does not apply them to quotes
it creates.

| Setting | Value |
|---------|-------|
| `default_quote_validity_days` | Days the quote is valid from its issue date, `1` to `365`. Empty for no end date. Anything else is rejected with `400`. |
| `default_quote_notes` | The note the quote starts with. |

## Update Check

```
GET /api/v1/settings/update-check
```

Admin only. Reports whether a newer Inkvoice release exists. The server caches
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

## Upload Logo

```
POST /api/v1/settings/logo
```

Accepts a multipart form upload. The logo is used in invoice templates.

## Test Email

```
POST /api/v1/settings/test-email
```

Sends a test email to verify SMTP configuration.

**Request Body:**

```json
{
  "to": "test@example.com"
}
```
