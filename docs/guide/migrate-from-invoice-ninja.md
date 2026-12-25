# Migrate from Invoice Ninja to Inkvoice

Inkvoice reads the backup zip that Invoice Ninja 5 makes. It imports your customers, products, invoices, payments, credits, quotes, recurring invoices, expenses and custom fields from it. Before anything is saved it shows what it will add and checks the counts, the invoiced total and the open balance against the backup. If an invoice, quote, recurring invoice or expense would come out with a different total, it lists those rows and imports nothing.

::: info Which version you need
Since version 0.9.0, and in Inkvoice Cloud on every plan. Tested with backups of Invoice Ninja 5.10.55 and 5.14.1. Version 4 made another kind of file, which Inkvoice does not read: update Invoice Ninja to version 5 first, or use the [CSV import](/features/invoices#import-from-another-app).
:::

## Before you switch

Invoice Ninja is actively developed. If it does what you need, there is no reason to leave. It does some things Inkvoice does not:

- **Several companies in one account.** Inkvoice is one business per install, and on Inkvoice Cloud one per workspace. Invoice Ninja makes a backup for each company, and each company you want to keep separate needs its own install or workspace.
- **Vendors and purchase orders.** Inkvoice keeps the name of the vendor on an expense and has no purchase orders.
- **Projects and tasks.** Inkvoice has them in its [Time Tracking](/features/plugins#time-tracking) plugin, but this import does not fill it. The preview says how many projects and tasks stay behind.
- **Payment gateways.** Inkvoice takes online payments through [Stripe and PayPal](/features/payments).
- **Desktop apps.** Inkvoice runs in the browser and has a [mobile app](/guide/mobile-app).
- **Languages.** Inkvoice's interface is in English, German, Turkish, Spanish and French.

The import changes nothing in Invoice Ninja. Keep it running until you have checked your data in Inkvoice.

## 1. Make a backup in Invoice Ninja

1. Open **Settings → Backup | Restore**. Some versions call the page **Import | Export**.
2. Start the backup. Invoice Ninja sends you an email with a link to the zip when it is ready.
3. Download the zip soon, because the link works for a limited time.

::: warning The backup holds secrets
The file has the keys of your payment providers, API tokens and your users in it. Inkvoice never reads those parts, and it does not store the zip. Keep the file somewhere safe, send it to nobody, and delete it when you are done.
:::

**The zip is over 100 MB, or over 50 MB for Inkvoice Cloud?** Invoice Ninja puts a printed page for every activity and all uploaded files into it. Unpack it, make a new zip with only the file `backup.json`, and import that one. Everything but the receipts of your expenses comes across. Cloud has [more limits](/guide/migrate-from-crater#limits), such as 2,500 invoices and quotes.

## 2. Import it into Inkvoice

1. [Install Inkvoice](/guide/getting-started) and sign in, or create a workspace on [Inkvoice Cloud](https://cloud.inkvoice.app). Fill in your company details, logo, payment terms and email. These are not imported.
2. In **Settings → General**, set the **Reporting currency** to the currency of your company in Invoice Ninja.
3. Open **Invoices → Import**, pick **Crater, InvoiceShelf or Invoice Ninja backup** and drop the zip.
4. Read the preview:
   - **Records:** how many customers, products, invoices, payments, quotes, recurring invoices and expenses the backup holds, next to how many Inkvoice will have. Credits count as invoices.
   - **Totals per currency:** the invoiced total and the open balance in the backup, next to the same numbers in Inkvoice. Drafts are left out.
   - **Warnings:** what comes across in another form or not at all. The next section explains them.
5. If everything matches, click **Import**. The whole import is saved in one step: if anything fails halfway, nothing is saved.

If a row would differ, the **Import** button stays off. The usual reason is an invoice number that a different invoice in Inkvoice already has.

What the import never does:

- **It sends nothing.** No email goes out, no webhook fires, nobody is charged, and no late fees are added to imported invoices. Payment reminders and automatic statements that you have switched on leave the imported invoices alone for a day, then follow your settings.
- **It brings no users or logins across.** Add your team in **Users**.
- **It does not import twice.** Dropping the same zip again adds nothing.

## What comes across in another form

- **Totals stay what your customers were sent.** Versions of Invoice Ninja work out the tax in a few cases differently. If only the tax in an invoice would differ, the invoice keeps its total and the preview names it.
- **Surcharges** become lines with their own name, and with the tax they were charged with.
- **A discount in an amount** on prices that include tax, or next to a surcharge, becomes a line called "Discount".
- **Credits** become credit notes. One that settled its invoice is linked to it, and what is left of any other stays the customer's credit. Where a credit has the number of an invoice, its number gets `CN-` in front.
- **Payments** are split over their invoices the way Invoice Ninja did it, less what was refunded.
- **Money on account**, which is on no invoice, is not imported as a payment. The preview lists it with the customer and the amount, and it is in the notes of new customers.
- **Cancelled invoices** are voided in Inkvoice and keep their payments. The preview lists the ones that have any, because the money may still belong to the customer.
- **A deposit** that an invoice asks for first is not imported. The whole amount is due.
- **Private notes** of documents stay behind, so that no customer gets to see them. Private notes about a customer go into the customer's notes.
- **Deleted records** and unfinished orders of the subscription pages are left out. Archived records come across.
- **Exchange rates** only count in reports. For documents in a foreign currency without a usable rate in the backup, Inkvoice takes today's rate if **Auto-fetch rates** is on in **Settings → General**, so turn it on before the import. Without it, reports count them 1:1 until you set a rate.

## What goes where

| Invoice Ninja | Inkvoice |
|---|---|
| Client | Customer, with address, VAT number, currency and custom fields. Website, shipping address, client number and ID number go into the notes. Clients with the same name become one customer. |
| Contacts | The first one is the contact person with the main email address. Others that get emails become extra addresses, and all are in the notes. |
| Product | Product, with its price and taxes |
| Invoice | Invoice, with its number, dates, currency, lines, discount, up to three taxes per line, terms, notes, payments and status |
| Credit | Credit note |
| Quote | Quote, with its status and [optional lines](/features/quotes#optional-lines). A converted quote is linked to its invoice. |
| Recurring invoice | [Recurring invoice](/features/recurring), paused, with the same rhythm, next date and number of invoices left |
| Expense | [Expense](/features/expenses), with category, vendor name, customer, taxes, currency and the first receipt |
| Recurring expense | [Recurring expense](/features/recurring#recurring-expenses), paused |
| Custom fields | [Custom fields](/features/custom-fields) of customers, documents and lines, with their values. Those of contacts, payments and expenses go into the notes. |
| PO number | A custom field "PO number" |
| Tasks, projects, purchase orders | Not imported, counted in the preview |
| Users, payment gateways, API tokens, designs, email texts | Not imported |

New custom fields are not printed on your documents at first. To print one, turn on **Show on documents** in **Settings → Invoicing**.

## 3. Continue your numbering

Imported invoices and quotes keep their numbers. Inkvoice numbers new documents from the patterns in **Settings → Invoicing → Number patterns**, and a sequence goes on from the highest number in use that starts the same way. Set each pattern to the format you had:

- A plain counter such as `0042` is `{SEQ4}`. The next invoice is then `0043`.
- `{$year}-{$counter}` in Invoice Ninja, as in `2026-0042`, is `{YYYY}-{SEQ4}`.

Invoices and credit notes share one list of numbers in Inkvoice, so give credit notes a pattern of their own, such as `CN-{SEQ4}`.

## 4. Switch over

Recurring invoices and expenses are imported **paused**, so nobody gets an invoice from both apps. When you stop using Invoice Ninja:

1. Stop the recurring invoices there.
2. Open **Recurring** in Inkvoice, check each schedule and resume it. Turn **Auto-send generated invoices via email** back on where you want it. Do the same for the recurring **Expenses**.
3. Words such as `:MONTH` and `:YEAR`, which Invoice Ninja replaces on every invoice, are printed as they are in Inkvoice. The preview lists the schedules that have them. Change those texts before you resume.
4. Connect [online payments](/features/payments) again if you take them. Saved cards do not come across.
5. Compare a few invoices side by side, one of them partly paid, then delete the backup zip.

You can leave Inkvoice the same way: **Settings → Data → Backup** downloads everything as JSON or as a SQLite file, and every list has **Export CSV**.
