# Moving from Inkvoice Cloud to Self-Hosted

Inkvoice Cloud runs the same app you can host yourself, so you can move your workspace to your own server at any time. You bring your customers, products and invoice history across with the CSV export and import that both versions have. This takes about 15 minutes for a typical workspace.

## Before you start

1. **Install Inkvoice** on your server and sign in. See [Getting Started](/guide/getting-started) and [Deployment](/guide/deployment).
2. **Keep your Cloud workspace open** until the move is done. If you have already deleted it, you can still sign in and copy your data out for 30 days. The workspace is read-only during that time.
3. **Download a full copy for your records.** In Cloud, open **Settings → Danger zone → Request export**. You get an email with a link to a ZIP file of every table as CSV and JSON, plus the e-invoice files you sent and received and your uploaded logo. The link works for 24 hours. This ZIP is your archive. The steps below use the smaller list exports, which the self-hosted import reads directly.

## 1. Company details and settings

Settings are not imported, so set them up again in **Settings** on your server: company name, address and tax ID, logo, invoice numbering, tax rates, payment terms and email. If you want to copy exact values, you can find them in `settings.csv` in the ZIP.

After you import your invoices (step 4), check **Next number** in the invoice numbering settings, so your numbering continues from your last Cloud invoice without a gap.

## 2. Customers

1. In Cloud, open **Customers** and click **Export CSV**.
2. On your server, open **Customers → Import CSV** and drop the file.
3. Check the suggested column matches, then preview and import.

## 3. Products

1. In Cloud, open **Products** and click **Export CSV**.
2. On your server, open **Products → Import CSV** and drop the file.
3. Check the matches, then preview and import. Tax rates are not imported with products, so set each product's tax on your server afterwards if you use more than one rate.

## 4. Invoice history

1. In Cloud, open **Invoices**, clear any filters and click **Export CSV**. The file has one row per invoice with its number, customer, status, dates and totals.
2. On your server, open **Invoices → Import CSV** and drop the file. Inkvoice recognises the columns.
3. **Set the Subtotal column to "— skip —".** The importer then takes the net amount from Total minus Tax, so invoices that had a discount add up correctly.
4. Preview the import, check the list of rows it can't use, then import.

What you get: every invoice keeps its number, customer, dates, currency and status, with one line for its amount. Paid invoices get a payment for the full amount. Nothing is emailed, sent as an e-invoice or charged. For the details, see [Import from another app](/features/invoices#import-from-another-app).

What stays in the archive only:

- **Line items.** Each imported invoice has one line. The original lines are in `invoice_items.csv` in the ZIP.
- **Partly paid invoices** come in as sent, with nothing paid. Record the payments you already received by hand. The amounts are in `payments.csv`.
- **Credit notes** are not imported.
- **Quotes, recurring invoices, expenses and time entries** are not imported. Create the recurring invoices you still need again on your server.

## 5. Templates

Built-in templates are the same on both. If you edited a template or made your own, open it in Cloud under **Templates**, copy its HTML, and paste it into a new template on your server. The HTML is also in `templates.csv` in the ZIP.

## 6. Payments and integrations

Connect Stripe or PayPal, your mail server, webhooks and API tokens again on your server. None of these move across, because the export never contains passwords, keys or tokens. See [Configuration](/guide/configuration) and [Online Payments](/features/payments).

## 7. Finish

1. Send a test invoice to yourself from your server.
2. Tell your clients that invoice links now come from your own address. Links in invoices you sent from Cloud, and the client portal, stop working as soon as you delete the Cloud workspace.
3. Delete the Cloud workspace in **Settings → Danger zone** if you have not already. A paid subscription is canceled at the end of the current billing period.
