# Moving from Inkvoice Cloud to Self-Hosted

Inkvoice Cloud runs the same app you can host yourself, so you can move your workspace to your own server at any time. An owner downloads one file in Cloud and restores it on the server. Everything in the workspace comes along: customers, products, invoices with their lines, payments and files, credit notes, quotes, recurring invoices, expenses and receipts, tracked time, templates and settings. This takes about 15 minutes.

## Before you start

1. **Install the newest version of Inkvoice** on your server. See [Getting Started](/guide/getting-started) and [Deployment](/guide/deployment). Set up your [mail server](/guide/configuration#email-smtp) too, because your server sends the emails from now on.
2. **Know your password.** On your server you sign in with the email address and password you use in Cloud. If you sign in with Google, Microsoft or Apple, choose a password first: sign out of Cloud, click **Forgot password?** on the sign-in page and follow the link in the email.
3. **Pick a quiet moment.** What you enter in Cloud after the download is not in the file.

If you have already deleted your workspace, you can still sign in and download the file for 30 days.

## 1. Download your workspace

In Cloud, open **Settings → Data** and click **Download SQLite**.

## 2. Restore it on your server

1. Sign in with the admin account of your server. If the setup opens, click **Skip setup**.
2. Open **Settings → Data**, click **Choose backup…** and pick the file.
3. Click **Replace database**. The file replaces everything on your server, also the admin account. The old database [stays in the data folder](/guide/deployment#restore).
4. Sign in with your email address and password from Cloud.

If you read that the backup contains schema objects this app does not create, your server runs an older version than Cloud. [Update it](/guide/deployment#updating) and try again.

## 3. Delete the workspace in Cloud

Open a few invoices and reports on your server and compare them with Cloud. Then delete the workspace, in Cloud under **Settings → Danger zone**. Don't wait long: until then both create your recurring invoices, send reminders and give out the same invoice numbers.

For 30 days you can still sign in to the deleted workspace, read everything and take the deletion back. A paid plan doesn't renew. It ends with the billing period you paid for, or after the 30 days if that comes first.

## 4. Set up what stays behind

The file has no keys or tokens in it, and no password but yours.

- **Your team.** Everybody keeps their account and role, but needs a new password. They click **Forgot password?** on the sign-in page, which is there when your server has a mail server and [`PUBLIC_BASE_URL`](/guide/configuration#email-smtp), or you set one under **Users**.
- **Online payments.** Connect Stripe or PayPal again. See [Online Payments](/features/payments).
- **Links you sent.** Links to invoices and quotes stop working when you delete the workspace. Your server has a new one for each, so send it again where a customer still needs it. For the [client portal](/features/customers#client-portal), turn it off and on again on the customer's page, which makes a new link.
- **API tokens and webhooks.** Create new tokens. Webhooks come along, but with new [signing secrets](/api/webhooks#checking-the-signature).
- **Two-factor authentication.** Turn it on again under **My account**.
- **The phone app.** Sign out and choose **Connect my own server**. See [Mobile App](/guide/mobile-app).

## With CSV files instead

Restoring replaces what is on your server. If it already has data you want to keep, or if you want to bring only a part, use the CSV files that both versions read and write.

- **Customers, products and expenses.** In Cloud, click **Export CSV** on the list. On your server, click **Import CSV** on the same list, drop the file, check the suggested columns, then preview and import. Products come without their tax. Expenses come in your own currency, without their tax, customer and receipt.
- **Invoices.** Export the list in Cloud without any filter, and import it on your server under **Invoices → Import**. Inkvoice recognises the columns. Every invoice keeps its number, customer, dates, currency and status, with one line for its amount. Paid invoices get a payment for the full amount, partly paid ones come in as sent, with nothing paid, so record those payments by hand. Invoices you wrote off come in as voided. Nothing is emailed, sent as an e-invoice or charged. See [Import from another app](/features/invoices#import-from-another-app).

The lines of the invoices, credit notes, quotes, recurring invoices, tracked time, templates and settings don't come along this way. After the import, check **Next number** under **Settings → Invoicing**, so that your numbers go on without a gap.

## A copy for your records

**Settings → Danger zone → Request export** in Cloud sends you an email with a link to a ZIP file: every table as CSV and JSON, the e-invoice files you sent and received, and your logo. The link works for 24 hours. It is an archive for your files. To move, use the file from step 1.
