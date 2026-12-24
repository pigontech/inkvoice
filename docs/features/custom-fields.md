# Custom Fields

A purchase order number, a cost center, a serial number: when Inkvoice has no field for something you need, add one of your own.

## Adding a field

Open **Settings → Invoicing → Custom fields**. There are three places, each with up to 20 fields:

- **Customers**, such as a supplier number.
- **Invoices, quotes and credit notes.** They share their fields, so a quote hands them to its invoice. Recurring invoices use them too.
- **Lines**, such as a serial number for every item.

A field has one of these types:

| Type | What it holds |
|---|---|
| Text | Up to 500 characters |
| Number | A number, printed the way the document writes numbers |
| Date | A date, printed in your date format |
| Checkbox | Ticked or not. Documents print a ticked one as "Yes", in their language |
| List of choices | One of up to 50 choices |
| Link | An address that starts with `http://` or `https://` |

The type can't be changed later. Everything else can: the label, the choices, the order.

**Required** makes the web forms ask for the field: on an invoice or a quote before you send it, on a customer before you save. A draft can always be saved, and the form says which fields it still needs. Imports, recurring invoices, copies and the phone app work without them, and when you send from there Inkvoice names the required fields that are still empty. You can go on without them.

Only people who may change the settings can change the fields. Whoever may edit a customer or a document can fill them in.

## On your documents

With **Show on documents** on, a field prints when it has a value. It is on for new fields of documents and lines, and off for fields of customers. All five built-in templates have a place for them:

- fields of the document next to its dates and numbers,
- fields of a line under its description,
- fields of the customer under the customer's address. DIN 5008 prints them with the dates and numbers, because the window of the envelope is for the address only.

::: v-pre
In a template of your own, print them with `{{#custom_fields}}`, or one by its key with `{{custom.po_number}}`. See [Template Variables](../TEMPLATE_VARIABLES.md#custom-fields). It can print a field with **Show on documents** off too, if you put its `{{custom.<key>}}` in.
:::

A draft follows your settings. An invoice or a quote that is out keeps the labels and values it went out with, whatever you change afterwards.

The public page shows the document as it prints. A field with **Show on documents** off stays with you: it is not on the public page, in the customer portal or in an email. E-invoice files (ZUGFeRD, XRechnung, Factur-X, PEPPOL) have no custom fields in them, the readable page of a ZUGFeRD PDF neither.

## Filling in from the customer

When a field of a customer and a field of a document have the same key, a new document takes over what the customer has. Add "PO number" to both, enter the frame order number once on the customer, and every new invoice for them has it. What you type on the document stays.

The key comes from the first label ("PO number" gives `po_number`) and never changes. You see it when you edit the field.

## Finding them

The search finds what is in the fields, and so do the search boxes of the lists of invoices, quotes and customers.

## Archiving and deleting

A field that no customer or document uses can be deleted. One that is in use can be archived: the forms don't offer it any more, and everything that has a value keeps it. You can bring it back at any time.

## CSV

The CSV exports of customers and invoices have a column for each of their fields at the end, with its label as its heading. The CSV imports offer your fields next to their own, so an export can go back in.

## From Crater, InvoiceShelf and Invoice Ninja

The import of a backup from [Crater](/guide/migrate-from-crater#custom-fields), [InvoiceShelf](/guide/migrate-from-invoiceshelf) or [Invoice Ninja](/guide/migrate-from-invoice-ninja) brings their custom fields along.
