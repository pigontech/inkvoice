# Migrate from Crater to Inkvoice

Inkvoice reads the backup zip that Crater makes under **Settings → Backup** and imports your customers, products, invoices, payments, estimates, recurring invoices and expenses from it. Before anything is saved it shows what it will add and checks the counts, the invoiced total and the open balance against the backup. If an invoice, quote, recurring invoice or expense would come out with a different amount, it lists those rows and imports nothing. What comes across in another form, such as two customers with the same name becoming one, is listed as a warning.

The same import reads InvoiceShelf backups, version 2.x and 3.x. See [Coming from InvoiceShelf](#coming-from-invoiceshelf).

::: info Which version you need
Available since version 0.7.0 of self-hosted Inkvoice. Inkvoice Cloud does not have it yet.
:::

## Before you switch

Crater's last release, [6.0.6](https://github.com/crater-invoice-inc/crater/releases), came out in March 2022. If it still does what you need, there is no rush. Check these first, because Crater does some things Inkvoice does not:

- **Several companies in one install.** Crater keeps many companies side by side. Inkvoice is one business per install. You import one company at a time, and each company you want to keep separate needs its own Inkvoice install.
- **Custom fields.** Inkvoice has them for customers, documents and their lines. A field with a time of day, and the fields of payments and expenses, have no place there: their values are kept in the notes. See [Custom fields](#custom-fields).
- **Compound taxes** (a tax charged on top of another tax). Inkvoice can put several taxes on one line, but each is charged on the net amount. An invoice with a compound tax next to another tax does not match and stops the import (see [Import and preview](#_3-import-and-preview)).
- **Databases.** Crater runs on MySQL, PostgreSQL or SQLite. Inkvoice uses SQLite only.
- **Languages.** Crater's interface comes in 30 languages. Inkvoice's is in English, German, Turkish, Spanish and French.

The import changes nothing in Crater. Keep Crater running until you have checked your data in Inkvoice.

## 1. Export from Crater

1. In Crater, open **Settings → Backup** and click **Add New Backup**.
2. Pick **full** as the backup type and the **local** disk, then click **Create Backup**. The full backup holds the database dump and the uploaded files, so expense receipts come across too. **only-db** works as well, without receipts.
3. When the backup shows in the list, download it from its menu. You get a `.zip` file.

A stock full backup is about 7 MB. If yours is over Inkvoice's 100 MB limit because of many uploaded files, use **only-db**.

The zip holds your whole Crater database, including its users and their password hashes, and a full backup also holds Crater's `.env` file with its app key and passwords. Inkvoice reads only the business data and the receipts from it and never stores the zip, but keep the file somewhere safe and delete it when you are done.

### Crater on SQLite or PostgreSQL

Crater 6.0.6's backup settings name only its MySQL connection. On SQLite the **full** and **only-db** backups fail, and on PostgreSQL they can't make a dump either. You have two ways around it:

- **SQLite:** make an **only-files** backup instead. It still works, and it contains the database file itself (`database/database.sqlite`), which Inkvoice reads directly, plus your receipts.
- **PostgreSQL:** make the dump yourself with `pg_dump` (plain text, the default format) and put the `.sql` file in a zip. To bring receipts, add Crater's `storage/app/public` folder to the same zip.

## 2. Set up Inkvoice

1. Install Inkvoice and sign in. See [Getting Started](/guide/getting-started).
2. Finish the setup steps, or fill in **Settings** yourself: company name, address and tax ID, logo, default currency, payment terms and email. These are not imported.
3. In **Settings → General**, set the **Reporting currency** to your Crater company's currency. Invoices keep their own currency and exchange rate either way, but reports add up in the reporting currency, and the preview warns you when the two differ.

Import into a fresh install if you can. Records already in Inkvoice are kept, and the import matches them by name or number (see below), so an install you have used for a while can make the preview harder to read.

## 3. Import and preview

1. Open **Invoices** and click **Import**.
2. Under **Import from**, pick **Crater or InvoiceShelf backup** and drop the backup zip (up to 100 MB).
3. If the backup holds more than one company, pick the one to import. Each company shows how many invoices and customers it has.
4. Read the preview:
   - **Records:** how many customers, products, invoices, payments, quotes, recurring invoices and expenses the backup holds, next to how many Inkvoice will have after the import.
   - **Totals per currency:** the invoiced total and the open balance in the backup next to the same numbers in Inkvoice. Drafts are left out.
   - **Warnings:** things that come across in a different form or not at all, such as customers with the same name merged into one, a payment that belongs to no invoice (not imported), or a receipt missing from the zip.
5. If every count and total matches, click **Import**. The whole import is saved in one step: if anything fails halfway, nothing is saved.

If a row would differ, the preview lists each one with the value in the backup and the value it would have in Inkvoice, and the **Import** button stays off. The usual reasons are a compound tax, an invoice number that is already used by a different invoice in Inkvoice, or a recurring frequency Inkvoice cannot repeat. Fix the record in Crater and make a new backup, or change or delete the clashing record in Inkvoice, then drop the zip again.

What the import never does:

- **It sends nothing.** No email goes out, no webhook fires, nobody is charged, and no late fees are added to imported invoices. Payment reminders and automatic statements that you have switched on leave the imported invoices alone for a day, then follow your settings.
- **It brings no users or logins across.** Add your team in **Users**.
- **It does not import twice.** Invoices and quotes whose number already exists are skipped, and expenses and recurring invoices that came from the same backup are recognised. Dropping the same zip again adds nothing.

## 4. Continue your numbering

Imported invoices and quotes keep their Crater numbers. Inkvoice numbers new documents from the patterns in **Settings → Invoicing → Number patterns**, and a sequence goes on from the highest number in use that starts the same way. So set each pattern to your Crater format and the series continues by itself:

- Crater's default invoice numbers, such as `INV-000042`, are `INV-{SEQ6}`. The next invoice is then `INV-000043`.
- Estimates, such as `EST-000007`, are `EST-{SEQ6}` as the quote pattern.
- Credit notes have their own pattern; Crater has none, so pick any.

The number shown under each pattern is the one the next document gets. Use **Next number** only if you want the series to go on from a higher number.

## 5. Resume recurring invoices

Recurring invoices are imported **paused**, with automatic sending and automatic charging off, so no customer gets an invoice from both apps. Each one starts at Crater's next date.

When you stop using Crater, open **Recurring**, check each schedule and resume it. Turn **Auto-send** back on where Crater sent the invoices for you.

Each schedule uses a draft invoice as its template. It shows in the invoice list with a number like `DRAFT-REC-…`. Leave it there; you can edit it like any draft.

## What goes where

| Crater | Inkvoice |
|---|---|
| Company | Your Inkvoice install. One company per import. |
| Customer | Customer, with the billing address, contact name, email, phone, currency and tax ID. The website and the shipping address go into the customer's notes. Customers with the same name are merged into one. |
| Item | Product, with its price, unit and tax. |
| Unit (hours, pc, …) | Product unit, kept by name. |
| Tax type | Tax rate. Several taxes on one line become a combined tax with each rate as a part. |
| Invoice | Invoice, with its number, dates, currency and exchange rate, lines, discount, notes and status. A line discount lowers the line's unit price. |
| Tax per item | Taxes on each line. A document discount is taken off after tax, as Crater does, as an untaxed "Discount" line. |
| Draft / Sent / Viewed / Completed | Draft, sent, sent and paid. An unpaid invoice past its due date is overdue. Partly paid invoices show what is still open. |
| Payment | Payment on its invoice, with its date, amount, method and notes. The Crater payment number becomes the payment reference, and custom fields go into the notes. A payment with no invoice is not imported and is listed as a warning. |
| Payment mode | The nearest Inkvoice method: cash, check, card, bank transfer or other. |
| Estimate | Quote, with its number and status (sent, accepted, rejected, expired). |
| Recurring invoice | Recurring invoice, paused, with Crater's frequency and next date. A schedule that runs more than once a day becomes daily. A limit on the number of invoices becomes an end date, and the preview lists it. Version 0.7.0 dropped the limit, so check schedules you imported with it. |
| Expense and category | Expense, with its category, customer and currency. The receipt comes from the zip. |
| Custom field | [Custom field](#custom-fields) of customers or documents, with its values. |
| Notes, terms, templates, email texts | Not imported. Set them up in **Settings** and **Templates**. |
| Users, roles, payment gateways, file disks | Not imported. |

### Custom fields

::: info Which version you need
Since version 0.8.0. Version 0.7 writes all custom fields into the notes.
:::

The import makes a [custom field](/features/custom-fields) for each one that customers, invoices and estimates have in Crater, and the preview says how many. Invoices and estimates share their fields in Inkvoice, so "PO number" on both becomes one field. A field you already have with the same name and type is used instead of a new one.

| Crater | Inkvoice |
|---|---|
| Text, Textarea, Phone | Text |
| Number | Number |
| Date | Date |
| Switch Toggle | Checkbox |
| Select Field | List of choices |
| URL | Link |
| Time, Date & Time | The notes, as "Pickup: 09:30:00" |

These go into the notes as well: the fields of payments and expenses, a text with more than 500 characters or several lines, a link without `http://` or `https://`, and everything that comes after the 20th field of a place.

The new fields are not required, and your documents don't print them, because Crater only prints a custom field where you put it. To print one, turn on **Show on documents** in **Settings → Invoicing**. That goes for drafts and for everything you send from then on. If the invoices you import should print it as well, add the field with the same name and type before the import, with **Show on documents** on.

## Checklist

- [ ] Crater backup downloaded and kept safe
- [ ] Company details, logo, payment terms and email set up in **Settings**
- [ ] **Reporting currency** in **Settings → General** matches Crater
- [ ] Preview shows every count and total matching, then imported
- [ ] A few invoices checked side by side with Crater, including a partly paid one
- [ ] Number patterns in **Settings → Invoicing** match your Crater numbers
- [ ] Your team added in **Users**
- [ ] Online payments connected again, if you take them ([Online Payments](/features/payments))
- [ ] Recurring invoices resumed after Crater is switched off
- [ ] Backup zip deleted

## The way back

Your data is not locked in. **Settings → Data → Backup** downloads everything as JSON or as a SQLite snapshot, and Customers, Products, Invoices and Expenses each have **Export CSV**. Crater has no import for these files, so going back means re-entering data or writing your own import. That is one more reason to keep Crater and its backup until you are sure.

## Coming from InvoiceShelf

InvoiceShelf is built on Crater's code (its 2.x database still carries Crater's migrations), and the same import reads its backups, from version 2.x and 3.x, on MySQL or MariaDB, PostgreSQL and SQLite. InvoiceShelf is actively developed and also keeps several companies in one install, so the points under [Before you switch](#before-you-switch) apply.

- **Where the backup is:** **Settings → Backup** in 2.x, **Administration → Settings → Backup** in 3.x.
- **Fixed amount taxes** (such as a flat eco fee) don't exist in Inkvoice. Each becomes an untaxed line of the same amount, named after the tax, so the totals stay the same. The preview lists them.
- **Credit notes (3.x)** become Inkvoice credit notes linked to their invoice. As in InvoiceShelf, they lower what the invoice still owes. A payment on a credit note is not imported, and the preview lists the credit note: mark it as paid if the money went back to the customer.
- **A payment split over several invoices (3.x)** becomes one payment on each invoice, for the share that went to it, all with the same reference.
- **MariaDB in the official Docker image:** if the backup fails with a TLS or SSL error, the image's dump tool is refusing a server without TLS. Make the dump yourself with `mariadb-dump` in your database container, and zip the `.sql` file with InvoiceShelf's `storage/app/public` folder (`storage/app` in 3.x) if you want the receipts.
