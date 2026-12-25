# Migrate from Harvest to Inkvoice

Inkvoice reads the CSV files Harvest exports: your clients and their contacts, your invoices with their line items, and your time entries. Every import shows a preview first, sends nothing, and can be run again without adding anything twice.

::: info Which version you need
The Harvest and FreshBooks choices in the import dialogs, and the import of time entries, are there since version 0.9.0, and in Inkvoice Cloud. The Free plan there holds 5 customers.
:::

## Before you switch

Harvest does some things Inkvoice does not. Check these first:

- **Budgets, capacity and cost rates.** Inkvoice's [Time Tracking](/features/plugins#time-tracking) has projects, a timer, hourly rates and billing. It has no budgets, no cost rates and no team schedule.
- **Tasks.** Inkvoice has none of its own. A task's name is kept in front of the entry's note, such as "Design: Home page".
- **Approvals.** There is a [week view](/features/plugins#time-tracking) to fill in your hours, but no approval step.
- **Hours without a clock time.** Harvest exports the day and the number of hours of an entry, not when it started. Those entries keep only their day in Inkvoice.

The import changes nothing in Harvest. Keep your Harvest account until you have checked your data in Inkvoice, and keep the exported files after that.

You need to be an administrator in Harvest for these exports, and an owner or admin in Inkvoice for the import of time.

## 1. Export from Harvest

| What | Where in Harvest | File |
|---|---|---|
| Clients | **Manage → Clients**, export clients as CSV | One row for each client |
| Client contacts | The same page, export contacts as CSV | One row for each contact |
| Invoices | **Invoices → Report**, run an invoice report on all time and all clients, then **Export → Export invoices to CSV** | One row for each invoice |
| Invoice lines | The same report, **Export → Export line items to CSV** | One row for each line |
| Time | **Settings → Import/Export → Export all time** | One row for each time entry |

Three things to know about the invoice report:

- **Drafts are not marked** in the file. If the report has a status filter, leave drafts out. Otherwise they come in as sent.
- **There is no due date** in the file, and in Inkvoice you can't add one to an invoice that was already sent. So add a column `Due Date` to the file before the import, and fill it in for the open invoices, with the dates written as in `Issue Date`. An invoice without a due date never turns overdue and gets no reminder.
- Run the report and export both files right after each other, so they hold the same invoices.

For a large account, Harvest emails you the time export when it is ready. One file can be up to 8 MB in Inkvoice. If yours is larger, export shorter periods from **Reports → New report → Detailed time**, and import one file after the other.

## 2. Set up Inkvoice

1. Install Inkvoice and sign in, see [Getting Started](/guide/getting-started), or create a workspace on [Inkvoice Cloud](https://cloud.inkvoice.app).
2. Fill in **Settings**: company name, address and tax ID, logo, default currency, payment terms and email. These are not in Harvest's files.
3. Add your team in **Users**, with the same names or email addresses as in Harvest. Time entries then find their person by themselves.

## 3. Import, in this order

### Clients, then contacts

1. Open **Customers**, click **Import CSV** and pick **Harvest**.
2. Drop the clients file, check the columns, preview and import.
3. Do the same with the contacts file. Contacts are added to the customer with the same name. The first contact becomes the customer's contact person and main email address, and the addresses of the others are kept as [more email addresses](/features/customers#customer-fields).

An import never overwrites a field that a customer already has.

### Invoices

1. Open **Invoices**, click **Import** and pick **Harvest**.
2. Drop **both** files at once, the invoice report and the line items. With the report alone, each invoice gets one line with its amount.
3. Check the columns and preview. An invoice whose lines don't add up to its total is listed with both amounts and is not imported.
4. Import.

### Time

1. Open **Time Tracking** and click **Import**. Pick **Harvest** and drop the time file.
2. The columns are matched for you. The hours come from the **Hours** column, as they were tracked. If Harvest rounds your time, it bills the rounded hours: skip **Hours** and map **Hours Rounded** to `hours` to get those.
3. The preview lists every name in the file. Pick the Inkvoice account each one's entries belong to. A name with no account goes to you until you change it.
4. Import. Clients and projects that are missing are created, and a project gets the rate that most of its entries have.

Entries that Harvest marks as invoiced come in as billed, so you can't bill them a second time. They have no link to the invoice, because the file does not name it.

## 4. Continue your numbering

Imported invoices keep their Harvest numbers. Inkvoice numbers new ones from the pattern in **Settings → Invoicing → Number patterns**, and goes on from the highest number in use that starts the same way. If your Harvest invoices are `1041`, `1042` and so on, set the pattern to `{SEQ}` and the next one is `1043`.

## What goes where

| Harvest | Inkvoice |
|---|---|
| Client | Customer, with its address in one field. |
| Contact | Contact person, email and phone of the customer. More contacts keep their email address, not their name. |
| Invoice | Invoice, with its number, date, currency, lines, discount and subject (in the notes). Sent, partly paid or paid. |
| Payments | One payment on each invoice for the amount paid, dated on the last payment date. |
| Written-off invoice | Invoice whose open rest is [written off](/features/invoices#writing-off) as a bad debt. |
| Tax and second tax | One tax rate on each line, both added up. |
| Time entry | Time entry, with its day, hours, rate, person, project and note. |
| Project | Project with its customer and rate. |
| Estimates, expenses, retainers, recurring invoices, budgets | Not imported. Expenses can come in as a CSV under **Expenses → Import CSV**, where you match the columns yourself. |

## Checklist

- [ ] The five files exported and kept safe
- [ ] Company details, logo, payment terms and email set up in **Settings**
- [ ] Your team added in **Users**
- [ ] The column `Due Date` added to the invoice file, for the open invoices
- [ ] Clients and contacts imported, then invoices, then time
- [ ] A few invoices checked side by side with Harvest, including one with tax and a partly paid one
- [ ] The hours of one month compared with a Harvest report
- [ ] Number pattern in **Settings → Invoicing** matches your Harvest numbers
- [ ] Recurring invoices set up again under **Recurring**

## If a column is not recognised

Harvest can change its files, and custom exports have other columns. In the step **Match each CSV column to a field** you can match every column yourself. If a file that should work does not, [open an issue](https://github.com/pigontech/inkvoice/issues) with its first line, the one with the column names. Leave your data out.
