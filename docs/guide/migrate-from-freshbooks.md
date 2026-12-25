# Migrate from FreshBooks to Inkvoice

Inkvoice reads the CSV files FreshBooks exports: your clients, your invoices with their lines, and your time entries. Every import shows a preview first, sends nothing, and can be run again without adding anything twice.

::: info Which version you need
The Harvest and FreshBooks choices in the import dialogs, and the import of time entries, are there since version 0.9.0, and in Inkvoice Cloud. The Free plan there holds 5 customers.
:::

## Before you switch

FreshBooks is also accounting software, and Inkvoice is not. Check these first:

- **Bookkeeping.** Inkvoice has no chart of accounts, bank reconciliation, bills or payroll. It exports invoices, payments and expenses for [QuickBooks, Xero and DATEV](/features/accounting-export).
- **Proposals and retainers.** Inkvoice has quotes and recurring invoices, not proposals or retainers.
- **Partial payments.** FreshBooks' invoice file says that an invoice is partly paid, not how much. The preview lists those invoices, and you record their payments by hand.

The import changes nothing in FreshBooks. Keep your account until you have checked your data in Inkvoice, and keep the exported files after that.

## 1. Export from FreshBooks

| What | Where in FreshBooks |
|---|---|
| Clients | **Clients → More Actions → Export Clients**. With more than 1,000 clients you get several files. |
| Invoices | **Invoices → More Actions → Export Invoices**. Choose the dates and a currency, then **Download CSV**. |
| Time | **Reports → Time Entry Details**. Under **Customize Report** show **Billable Rate**, set the dates under **Filters**, then **More Actions → Export for Excel**, which is a CSV. |

The invoice export covers one currency at a time. If you invoice in several, export each one and import the files one after the other.

## 2. Set up Inkvoice

1. Install Inkvoice and sign in, see [Getting Started](/guide/getting-started), or create a workspace on [Inkvoice Cloud](https://cloud.inkvoice.app).
2. Fill in **Settings**: company name, address and tax ID, logo, default currency, payment terms and email. These are not in the files.
3. If you import time, add your team in **Users** first, with the same names as in FreshBooks. Time entries then find their person by themselves.

## 3. Import, in this order

### Clients

1. Open **Customers**, click **Import CSV** and pick **FreshBooks**.
2. Drop the file, check the columns, preview and import. A client without a company name is named after its first and last name. Several rows of one company become one customer.

An import never overwrites a field that a customer already has.

### Invoices

1. Open **Invoices**, click **Import** and pick **FreshBooks**.
2. Drop the file, check the columns and preview. An invoice whose lines don't add up to its total is listed with both amounts and is not imported.
3. Note the numbers the preview lists as partly paid, then import.
4. Open each of those invoices and record its payment.

### Time

1. Open **Time Tracking** and click **Import**. Only owners and admins see the button. Pick **FreshBooks** and drop the file.
2. The preview lists every name in the file. Pick the Inkvoice account each one's entries belong to. A name with no account goes to you until you change it.
3. Import. Clients and projects that are missing are created. Entries for your own business, which FreshBooks files under **Internal**, go to a project without a customer.

Entries with the status **Billed** come in as billed, so you can't bill them a second time. **Non-Billable** ones come in as not billable.

## 4. Continue your numbering

Imported invoices keep their FreshBooks numbers. Inkvoice numbers new ones from the pattern in **Settings → Invoicing → Number patterns**, and goes on from the highest number in use that starts the same way. For numbers such as `0000231`, set the pattern to `{SEQ7}` and the next one is `0000232`.

## What goes where

| FreshBooks | Inkvoice |
|---|---|
| Client | Customer, with contact person, email, phone and address. More contacts keep their email address, not their name. |
| Invoice | Invoice, with its number, date, currency and lines. |
| Draft, sent, viewed, overdue, paid | Draft, sent and paid. If your file has no column with the due date, add one called `Due Date` before the import and fill it in for the open invoices. You can't add the date to a sent invoice later, and without it the invoice never turns overdue. |
| Paid invoice | A payment for the whole amount, dated on the day it was paid. |
| Partly paid invoice | Sent, without its payment. Record it by hand. |
| Item name and description | The line's description. |
| Discount | Taken off the invoice, or off each line's price when the lines have different discounts. |
| Tax 1 and tax 2 | One tax rate on each line, both added up. |
| Time entry | Time entry, with its day, hours, rate, person, project, service and note. |
| Items, services and expenses | Can come in as a CSV under **Products → Import CSV** and **Expenses → Import CSV**, where you match the columns yourself. |
| Estimates, proposals, retainers, recurring templates, bills, credits, reports | Not imported. |

## Checklist

- [ ] Files exported for every currency and kept safe
- [ ] Company details, logo, payment terms and email set up in **Settings**
- [ ] Clients imported, then invoices, then time
- [ ] Payments of partly paid invoices recorded
- [ ] A few invoices checked side by side with FreshBooks, including one with two taxes
- [ ] Number pattern in **Settings → Invoicing** matches your FreshBooks numbers
- [ ] Recurring invoices set up again under **Recurring**

## If a column is not recognised

FreshBooks can change its files, and reports have the columns you show. In the step **Match each CSV column to a field** you can match every column yourself. If a file that should work does not, [open an issue](https://github.com/pigontech/inkvoice/issues) with its first line, the one with the column names. Leave your data out.
