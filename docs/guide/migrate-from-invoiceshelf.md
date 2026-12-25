# Migrate from InvoiceShelf to Inkvoice

Inkvoice reads the backup zip that InvoiceShelf makes, from version 2.x and 3.x, on MySQL or MariaDB, PostgreSQL and SQLite. It imports your customers, products, invoices, credit notes, payments, estimates, recurring invoices and expenses, and before anything is saved it checks the counts, the invoiced total and the open balance against the backup.

InvoiceShelf is built on Crater's code, and the import is the same for both. This page has what is different for InvoiceShelf. [Migrate from Crater](/guide/migrate-from-crater) has each step in full, the limits, and a table of [what goes where](/guide/migrate-from-crater#what-goes-where).

## Before you switch

InvoiceShelf is actively developed. If it does what you need, there is no reason to leave. It does some things Inkvoice does not:

- **Several companies in one install.** Inkvoice is one business per install, and on Inkvoice Cloud one per workspace. You import one company at a time, and each company you want to keep separate needs its own install or workspace.
- **Custom fields on payments and expenses.** Inkvoice has [custom fields](/features/custom-fields) for customers, documents and their lines, and the import fills them. The fields of payments and expenses, and fields with a time of day, go into the notes. See [Custom fields](/guide/migrate-from-crater#custom-fields).
- **A customer login.** Inkvoice gives each customer a private [portal link](/features/customers#client-portal) to their invoices and quotes, without a password.
- **Bills and vendors (3.x)** have no place in Inkvoice and are not imported. Expenses are.
- **MySQL, MariaDB or PostgreSQL.** Inkvoice uses SQLite only.
- **Languages.** Inkvoice's interface is in English, German, Turkish, Spanish and French.

The import changes nothing in InvoiceShelf. Keep it running until you have checked your data in Inkvoice.

## 1. Make a backup in InvoiceShelf

1. Open **Settings → Backup** in 2.x, or **Administration → Settings → Backup** in 3.x.
2. Make a new backup of the type **full** on the local disk. **only-db** works too, without the receipts of your expenses.
3. Download the zip from the menu of the backup.

The zip holds every company of the install with its users and their password hashes, and a full backup also holds the `.env` file with the app key and passwords. Keep it somewhere safe and delete it when you are done. Inkvoice does not store the zip.

The import works in Inkvoice Cloud too, on every plan. The zip can be up to 50 MB there, see [Limits](/guide/migrate-from-crater#limits). If it holds businesses that are not yours, [import it on your own server first](/guide/migrate-from-crater#_1-export-from-crater).

**The backup fails with a TLS or SSL error?** In the official Docker image, the MariaDB dump tool refuses a server without TLS. Make the dump yourself with `mariadb-dump` in your database container, and put the `.sql` file in a zip. To bring receipts, add InvoiceShelf's `storage/app/public` folder (`storage/app` in 3.x).

## 2. Import it into Inkvoice

1. [Install Inkvoice](/guide/getting-started) and sign in, or create a workspace on [Inkvoice Cloud](https://cloud.inkvoice.app). Fill in your company details, logo, payment terms and email. These are not imported.
2. In **Settings → General**, set the **Reporting currency** to the currency of your InvoiceShelf company.
3. Open **Invoices → Import**, pick **Crater, InvoiceShelf or Invoice Ninja backup** and drop the zip. If it holds several companies, pick one.
4. Read the preview. It shows how many customers, products, invoices, payments, quotes, recurring invoices and expenses the backup holds and how many Inkvoice will have, with the invoiced total and the open balance per currency.
5. If everything matches, click **Import**.

If one invoice, quote, recurring invoice or expense would come out with a different amount, the preview lists it and the **Import** button stays off. No email goes out during the import, and dropping the same zip a second time adds nothing.

## What comes across in another form

- **Fixed amount taxes**, such as a flat eco fee, don't exist in Inkvoice. Each becomes an untaxed line of the same amount, named after the tax, so the totals stay the same. The preview lists them.
- **Credit notes (3.x)** become Inkvoice credit notes linked to their invoice, and lower what it still owes. A payment on a credit note is not imported, and the preview names the credit note: mark it as refunded if the money went back to the customer.
- **One payment over several invoices (3.x)** becomes a payment on each invoice, for the share that went to it, all with the same reference.
- **Customers with the same name** become one customer, with the contact details of the first.
- **Users, roles, templates, email texts and modules** are not imported.

## 3. Continue your numbering

Imported invoices and quotes keep their numbers. InvoiceShelf's default formats are `INV-{SEQ6}` for invoices and `EST-{SEQ6}` for quotes in Inkvoice, so set these under **Settings → Invoicing → Number patterns** and the next invoice after `INV-000042` is `INV-000043`. This is also the moment to put the year in, if you want numbers that [start over every year](/features/invoices#restart-invoice-numbers-every-year).

## 4. Switch over

Recurring invoices are imported **paused**, so nobody gets an invoice from both apps. When you stop using InvoiceShelf, open **Recurring**, check each schedule and resume it. Connect [online payments](/features/payments) again if you take them, and delete the backup zip.

You can leave Inkvoice the same way: **Settings → Data → Backup** downloads everything as JSON or as a SQLite file, and every list has **Export CSV**.
