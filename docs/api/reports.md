# Reports API

All report endpoints support CSV export by appending `/csv` to the path.

## Tax Summary

```
GET /api/v1/reports/tax-summary
GET /api/v1/reports/tax-summary/csv
```

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `date_from` | string | Start date (ISO 8601) |
| `date_to` | string | End date (ISO 8601) |

One row per tax name and rate, with the taxable amount and the tax collected, both
after the document discount. A line with a [combined tax](/api/invoices#combined-taxes)
counts in the row of each of its taxes, with its full net amount as the taxable
amount; the totals count that amount once.

## Aging Report

```
GET /api/v1/reports/aging
GET /api/v1/reports/aging/csv
```

Returns outstanding invoices grouped by age brackets (current, 1-30, 31-60, 61-90, 90+ days). Each
invoice has its [`open_amount`](./invoices.md#get-invoice), and one with nothing open is left out. A
bracket is named by its `key` (`current`, `1-30`, `31-60`, `61-90`, `90+`); `label` is an English
name for it.

## Revenue by Customer

```
GET /api/v1/reports/revenue-by-customer
GET /api/v1/reports/revenue-by-customer/csv
```

What was paid on each customer's invoices, in the base currency. An invoice counts once money came in,
whatever its status is, unless it is a draft or voided.

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `from_date` | string | Start date (ISO 8601) |
| `to_date` | string | End date (ISO 8601) |

## Revenue by Product

```
GET /api/v1/reports/revenue-by-product
GET /api/v1/reports/revenue-by-product/csv
```

The lines of the same invoices, in full and before tax, less the lines of the credit notes that
count in `total_revenue` [on the dashboard](#dashboard-stats).

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `from_date` | string | Start date (ISO 8601) |
| `to_date` | string | End date (ISO 8601) |

## Dashboard Stats

```
GET /api/v1/dashboard/stats
```

Returns overview metrics in the base currency:

- `total_revenue`: paid and completed invoices less credit notes, all time. A credit note counts once it is paid or completed, or when its invoice is and payments and early-payment discount alone do not cover it. The revenue chart and top customers count revenue the same way.
- `total_outstanding` and `total_overdue`: what is still open on unpaid invoices, less payments and credit notes, and the part of it past the due date.
- `net_income` and `total_expenses` (`null` for a user who may not read expenses).
- `total_invoices`, `invoice_counts` (by status) and `total_customers`.
- `trends`: twelve monthly values ending with the current month for `total_revenue`, `total_outstanding`, `total_invoices`, `total_customers` and `net_income` (revenue less expenses; `null` without expense access).
- `deltas`: the change of each trend's last month against the month before, in percent.

## Revenue Chart

```
GET /api/v1/dashboard/revenue-chart
```

Returns monthly revenue data for chart rendering.

## Recent Invoices

```
GET /api/v1/dashboard/recent-invoices
```

Returns the five latest invoices by issue date, with `is_published`, `first_viewed_at`, `last_viewed_at` and the latest `peppol_status`.

## Top Customers

```
GET /api/v1/dashboard/top-customers?limit=5
```

Returns the customers with the most revenue (counted as `total_revenue` above), each with `total_revenue` and `invoice_count`, the number of invoices the customer has. `limit` is 1 to 50.
