# Reports

Inkvoice includes built-in reports for tracking revenue, taxes, and outstanding payments. All reports can be exported as CSV.

To hand financial data to an accountant, see [Accounting Export](./accounting-export) — QuickBooks Online- and Xero-compatible CSV for invoices, payments and expenses.

## Available Reports

### Tax Summary

Shows collected tax amounts grouped by tax rate over a date range. Useful for tax filing.

- Filter by date range
- Grouped by tax definition (e.g., "VAT 20%", "GST 10%"); a combined tax such as GST + QST shows each of its taxes on its own row
- Shows taxable amount and tax collected, both after the document discount, as the invoice charged them

### Aging Report

Shows what is still open on your invoices, less payments and credit notes, grouped by how overdue
they are:

- **Current** — Not yet due
- **1-30 days** — Slightly overdue
- **31-60 days** — Moderately overdue
- **61-90 days** — Significantly overdue
- **90+ days** — Severely overdue

### Revenue by Customer

Breaks down total revenue by customer over a date range. Shows which clients contribute the most to your business.

An invoice counts as soon as money came in on it, with the amount paid, also while it is partially
paid or overdue. The revenue on a customer's page is counted the same way.

### Revenue by Product

Breaks down total revenue by product or service. Shows which offerings generate the most income.

The lines of the same invoices count here, in full and before tax, also when only a part was paid.
The lines of a credit note come off when it counts on the dashboard, see below.

## Dashboard

The main dashboard provides at-a-glance metrics:

- **Total revenue**: Sum of all paid and completed invoices with their full total, less credit notes. A credit note counts on its own date, once it is marked as paid or when it helped to settle its invoice, because the payments alone do not cover it. Partial payments are not in it, so it can differ from the revenue reports
- **Outstanding**: What is still open (total less payments, early-payment discounts and credit notes) on sent, partially paid and overdue invoices
- **Overdue**: The part of it past the due date
- **Invoice counts**: By status
- **Revenue chart**: Monthly revenue over time
- **Recent invoices**: Latest invoice activity
