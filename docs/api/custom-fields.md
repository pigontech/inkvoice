# Custom Fields API

The [fields you add yourself](/features/custom-fields), and their values on customers, invoices, quotes and lines.

## List Fields

```
GET /api/v1/custom-fields
GET /api/v1/custom-fields?place=document
```

`place` is `customer`, `document` (invoices, credit notes, quotes and recurring invoices) or `line_item`. The answer has the archived fields too, in the order the forms ask for them:

```json
{
  "success": true,
  "data": [
    {
      "id": "8d1f...",
      "place": "document",
      "key": "cost_center",
      "label": "Cost center",
      "type": "select",
      "options": ["North", "South"],
      "required": false,
      "show_on_documents": true,
      "position": 0,
      "archived_at": null,
      "created_at": "2026-12-28 09:00:00"
    }
  ]
}
```

## Create Field

```
POST /api/v1/custom-fields
```

```json
{
  "place": "document",
  "label": "Cost center",
  "type": "select",
  "options": ["North", "South"],
  "required": false,
  "show_on_documents": true
}
```

`type` is `text`, `number`, `date`, `checkbox`, `select` or `url`, and only `select` has `options` (up to 50). A label has up to 60 characters. Left out, `show_on_documents` is `true` for documents and lines and `false` for customers. The `key` comes from the label and never changes, and neither do `place` and `type`.

There can be 20 fields for each place, archived ones not counted. One more is refused with `409` and the code `TOO_MANY_FIELDS`. This and the calls below need permission to update the settings.

## Update Field

```
PUT /api/v1/custom-fields/:id
```

Takes any of `label`, `options`, `required`, `show_on_documents` and `archived`. Customers and drafts follow at once, documents that are out keep what they went out with. A record keeps a choice that is not in `options` any more.

## Order

```
PUT /api/v1/custom-fields/order
```

```json
{ "place": "document", "ids": ["8d1f...", "77ab..."] }
```

## Delete Field

```
DELETE /api/v1/custom-fields/:id
```

A field that a record has a value for is refused with `409` and the code `CUSTOM_FIELD_IN_USE`. Archive it instead.

## Values

Customers, invoices, quotes and their lines take and return the values by key:

```json
{
  "customer_id": "...",
  "custom_fields": { "cost_center": "North", "express": true, "delivery": "2027-01-15" },
  "items": [
    {
      "description": "Espresso machine",
      "quantity": 1,
      "unit_price": 900,
      "custom_fields": { "serial_number": "SN-1001" }
    }
  ]
}
```

- A `number` is a number, a `checkbox` is `true` or `false`, a `date` is an ISO date, a `select` is one of its options, a `url` starts with `http://` or `https://`, and the rest is text of up to 500 characters.
- `null`, an empty text and `false` are no value, and a field without a value is not returned.
- On an update, an object replaces all the values of the record, `null` or `{}` removes them, and leaving `custom_fields` out keeps them. A line without `custom_fields` keeps those of the saved line with the same description.
- On a new invoice or quote, leaving `custom_fields` out takes over what the customer has under the same keys.
- A key there is no field for, or a value that doesn't fit, is refused with `400`, naming the field.
- `required` is for the web forms. The API doesn't insist on it, but names the labels of the required fields that are empty in `missing_fields`: in [Get Invoice](./invoices.md#get-invoice) while the invoice is a draft, and in the email drafts of [invoices](./invoices.md#email-draft) and [quotes](./quotes.md#email-draft).

Next to `custom_fields`, a record has `custom_field_labels` with the label of each value. On a document that is out, it is the label of the day it went out.

The [webhooks](./integrations.md) of a document with custom fields have its `custom_fields` too. The public pages and the customer portal never return them.
