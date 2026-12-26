# Reports

Inkvoice includes built-in reports for tracking revenue, taxes, and outstanding payments. All reports can be exported as CSV.

To hand financial data to an accountant, see [Accounting Export](./accounting-export) — QuickBooks Online- and Xero-compatible CSV for invoices, payments and expenses.

## Available Reports

### Tax Summary

Shows the taxable amount and the tax per rate for a period. You or your accountant can compare it with
your books when you prepare a tax return.

- Filter by date range
- Grouped by tax definition (e.g., "VAT 20%", "GST 10%"); a combined tax such as GST + QST shows each of its taxes on its own row
- Shows the taxable amount and the tax amount, as on the invoices: a discount on the whole invoice is taken off both, at each rate in proportion. Invoices made before version 0.3.4 charged the tax on the amount before that discount, and they count with the tax they charged
- An invoice you wrote off stays in it, because its tax was due when it was issued. A line below the table gives the tax in what was written off in the period. Whether that tax can be reclaimed depends on the country, so ask your accountant. A small difference you wrote off stays in it as well
- It goes by the date of the invoice, so it does not match a return for tax that is due only when you are paid
- An [early payment discount](/features/invoices#early-payment-discount-skonto) that a customer took has rows of its own, one per tax, on the day of the payment that took it. With several rates on an invoice, it is split in proportion to their gross amounts. What the rows do depends on the country of your business:

| Your country | The discount |
|---|---|
| Germany, Austria, Switzerland | Is taken off the total |
| Belgium, Canada | Is not in the report, because the tax stays as on the invoice |
| Everywhere else, or none set | Stands below the total for information. Many countries want a credit note or a sentence on the invoice before the tax becomes less |

The CSV has the rows only where they are taken off, so that its columns add up to the total.

### Aging Report

Shows what is still open on your invoices, less payments and credit notes, grouped by how overdue
they are:

- **Current** — Not yet due
- **1-30 days** — Slightly overdue
- **31-60 days** — Moderately overdue
- **61-90 days** — Significantly overdue
- **90+ days** — Severely overdue

### Payment Times

Shows how long each customer takes to pay, for the invoices whose last payment is in the period. The
customers who pay latest come first.

- **Paid invoices**: how many were paid in full in the period
- **Average days to pay**: from the issue date to the last payment. A payment before the issue date counts as 0 days
- **Paid late**: how many of them were paid after their due date
- **Average days late**: how far past the due date, over the late ones only

Example: two invoices of 1,000 are issued on 1 October and due on 31 October. One is paid on
21 October, after 20 days. The other is paid half on 31 October and half on 30 November, so after
60 days and 30 days late. The report shows 2 paid invoices, 40 days to pay, 1 paid late and 30 days late.

Every invoice counts the same, whatever its amount. Averages are rounded to whole days. An invoice
without a due date is never late.

What is not in it:

- **Open invoices**. A customer who does not pay at all shows up only in the [aging report](#aging-report), so read the two together
- Invoices that were settled without a payment, by credit or a credit note alone. A payment by credit is never the last payment
- Invoices you wrote off as a bad debt
- Imported payments on the due date, or on the issue date when there is no due date. The invoice import enters that day when a file has no payment date, so it says nothing about the customer. One that really was made on that day is left out too

**Mark paid** enters a payment dated that day, so for the right number, record the payment with its own
date instead.

### Quote Results

Shows what became of the [quotes](/features/quotes) issued in the period: how many were won, rejected or
expired, how many are still open, and the share you win. There is one row per currency. A quote has no
exchange rate, so its amounts are never converted or added to those of another currency.

- **Open**: sent or shared by link, and not answered yet
- **Won**: accepted, or turned into an invoice
- **Rejected** and **Expired**: as in the list of quotes
- **Win rate**: the won quotes out of the won, rejected and expired ones. Open quotes are not in it
- **Win rate by value**: the same with the totals of the quotes, tax included

Example: of the quotes issued in October, one of 1,000 was turned into an invoice, one of 3,000 was
accepted, one of 4,000 was rejected and one of 2,000 expired. One of 500 is still open. You won 2 of 4, a win
rate of 50%, and 4,000 of 10,000, a win rate by value of 40%.

Without a won, rejected or expired quote there is no win rate. The rate of a recent period can still change
while quotes in it are open.

What to know about the numbers:

- Drafts, pro forma invoices and quotes in the trash are not in it
- A draft past its last valid day expires too. If it was never sent or shared, no customer turned it down, so it is not counted. A line below the table says how many there are
- That line also has the expired quotes that came with a backup from another app, because Inkvoice did not send them. The accepted and rejected ones from there do count, so for a period before the move the win rate can be too high
- The total of a quote with [optional lines](/features/quotes#optional-lines) has the options only once the customer took them

### Written Off

Lists what was [written off](/features/invoices#writing-off) in a date range, by the date of the
write-off: the invoice, the customer, small difference or bad debt, the amount and the tax in it, in
the invoice's currency. The totals for each kind are in your base currency.

The tax in an amount is the invoice's tax in the same share: with half of an invoice written off, it
is half of its tax.

Revenue never includes written-off amounts, and they come off on the invoice's date, not on the date
of the write-off. Profit and loss gives the total written off in the period as information and does
not subtract it again.

### Revenue by Customer

Breaks down total revenue by customer over a date range. Shows which clients contribute the most to your business.

An invoice counts as soon as something was paid on it, with the amount paid, also while it is
partially paid or overdue. A payment by credit adds nothing to the revenue, because that money was
counted when it came in. What you [paid back](/features/invoices#credit-notes-and-refunds) for a
credit note comes off, on the date of the credit note. The revenue on a customer's page is counted the
same way.

### Revenue by Product

Breaks down total revenue by product or service. Shows which offerings generate the most income.

The lines of the same invoices count here, in full and before tax, also when only a part was paid.
A discount on the whole invoice comes off all of its lines in the same share.
So do those of an invoice that is paid without a payment on it, for example because a credit note
covers all of it.
What was written off on an invoice, or given as an early-payment discount, comes off all of its lines
in the same share.
The lines of a credit note come off when it counts on the dashboard, see below.

### Cash Flow

Shows the money you can expect per month, for the current month and the ones after it:

- **Outstanding invoices**: what is still open on the invoices due in that month
- **Recurring invoices**: what your active [schedules](./recurring.md) will bill, in the month those invoices are due. With 30 days to pay, an invoice made on 20 January counts in February. A schedule whose template has no due date counts in the month its invoice is made, and so does one with auto-bill for a customer with a saved payment method, because the money is charged that day

Two amounts have no month, so they are shown above the chart and are not in the total: **Overdue receivables**, and **Open invoices without a due date**. The CSV has them on two lines below the months.

### By Currency

Shows how much you invoiced in each currency and what that is in the reporting currency, see [Several currencies](#several-currencies).

When invoices of the period have no rate, a line above the table says how many count 1:1. **Set a rate** gives all of them the same one. For rates that differ by month, choose a month as the period and repeat. The dashboard has such a line too, about the invoices of all time, with a link to this report.

## Several Currencies

Reports, the dashboard and the accounting exports add everything up in one currency, the **Reporting currency** in **Settings → General**. Every invoice and expense in another currency keeps the exchange rate it was made with, so a report about last year does not change with today's rates.

A new document starts with a rate, however it is made: in the form, from a quote, from tracked time, by a recurring schedule, by an import or over the API.

- With **Auto-fetch rates** on, it is today's reference rate of the European Central Bank. Inkvoice asks for the rates when it starts and then every hour
- With it off, or when the bank does not publish the currency, it is the rate of your newest invoice or expense in that currency. Nothing is fetched on its own
- When there is none yet, it is 1, and reports count the amount 1:1. The form tells you so

To correct a rate later, open the invoice and click **Change** next to **Exchange rate**. That works in every status, also on a paid invoice: the rate is on no document, so the invoice, its PDF and its e-invoice stay as they are and only reports and accounting exports change. The credit notes of the invoice get the same rate, and the activity log keeps the old one.

### Changing the reporting currency

Before your first invoice or expense, just pick another one. After that, every rate you have is one to the old reporting currency, so Inkvoice asks for the rate between the two when you save, and starts with the last one it knows. Example: 1 USD = 0.926 EUR when you change from USD to EUR.

- All rates are converted with this one. Totals of past periods in reports are then close to what they were, but not exactly the same
- An invoice or expense in the new reporting currency counts with its own amount from then on
- One in another currency that never had a rate still has none, and **By Currency** goes on asking for it
- Nothing changes on the invoices, their PDFs and their e-invoices
- The activity log keeps both currencies and the rate

To go back, change it again. Rates you had for single invoices don't come back exactly.

### If you changed it in version 0.7.1 or older

Up to that version only the currency changed, and the rates of all invoices and expenses stayed the ones to the old reporting currency. Reports, the dashboard, the tax summary and DATEV files are then off for everything from before that change. On Inkvoice Cloud, this is about every change for which Inkvoice did not ask you for a rate. To put it right, for example after a change from USD to EUR:

1. On your own server, make a [backup](/guide/deployment#backups) first
2. Under **Settings → General**, change the reporting currency back to USD, and give 1 as the rate. This is only a step in between
3. Change it to EUR again, now with the real rate, such as 1 USD = 0.926 EUR
4. Invoices and expenses in a third currency, such as GBP, that you made after the old change had the right rate, and steps 2 and 3 changed it too. Set it again by hand: on an invoice with **Change** next to **Exchange rate**, on an expense by editing it

Everything in USD then counts with the rate from step 3, also what had a rate of its own.

If you filed a tax return with the old figures, compare it with the tax summary afterwards, and ask your accountant or tax office about any difference. If your accountant already has a DATEV file from that time, do not import a new one, but tell your accountant.

## Dashboard

The main dashboard provides at-a-glance metrics:

- **Total revenue**: Sum of all paid and completed invoices with their full total, less credit notes, early-payment discounts and what was written off. An invoice written off after a partial payment counts with the part that was paid. A credit note counts on its own date, but only when its invoice counts: once the credit note is marked as paid, or when it helped to settle the invoice, because the payments alone do not cover it. One without an invoice counts once it is marked as paid. Partial payments are not in it, so it can differ from the revenue reports
- **Outstanding**: What is still open (total less payments, early-payment discounts and credit notes) on sent, partially paid and overdue invoices
- **Overdue**: The part of it past the due date
- **Invoice counts**: By status
- **Revenue chart**: Monthly revenue over time
- **Recent invoices**: Latest invoice activity
