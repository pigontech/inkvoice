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

One row per tax name and rate, with the taxable amount and the tax on it. A
line with a [combined tax](/api/invoices#combined-taxes) counts in the row of
each of its taxes, with its full net amount as the taxable amount; the totals
count that amount once.

Both amounts are after the discount on the whole invoice (`discount_amount`), so
the tax adds up to the `tax_total` of the invoices. An invoice from before
version 0.3.4, when that discount did not lower the tax, counts with the tax it
charged and with the taxable amount before the discount.

A written-off invoice stays in the rows. `written_off_tax` is the tax in what was
written off in the range, as in [Written Off](#written-off).

`early_payment_discount` is only there when customers took an early payment
discount in the range, by the day of the payment. It has `rows` and `totals` like
the summary itself, with amounts below zero, and `in_totals`: `true` when the
summary's own `totals` have them taken off already, which goes by the
[country of your business](/features/reports#tax-summary). The CSV has the rows
only then.

## Aging Report

```
GET /api/v1/reports/aging
GET /api/v1/reports/aging/csv
```

Returns outstanding invoices grouped by age brackets (current, 1-30, 31-60, 61-90, 90+ days). Each
invoice has its [`open_amount`](./invoices.md#get-invoice), and one with nothing open is left out. A
bracket is named by its `key` (`current`, `1-30`, `31-60`, `61-90`, `90+`); `label` is an English
name for it.

## Payment Times

```
GET /api/v1/reports/payment-times
GET /api/v1/reports/payment-times/csv
```

How long each customer takes to pay, for the invoices that were paid in full with the last payment in
the range. Which invoices count is in [Payment Times](/features/reports#payment-times).

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `date_from` | string | Start date (ISO 8601) |
| `date_to` | string | End date (ISO 8601) |

```json
{
  "success": true,
  "data": [
    {
      "customer_name": "Acme Widgets",
      "paid_count": 2,
      "days_to_pay": 40,
      "late_count": 1,
      "days_late": 30
    }
  ]
}
```

`days_to_pay` and `days_late` are averages in whole days. `days_late` is over the late invoices only,
and `null` when there are none.

## Quote Results

```
GET /api/v1/reports/quote-results
GET /api/v1/reports/quote-results/csv
```

What became of the quotes with an issue date in the range, one row per currency. Which quotes count is in
[Quote Results](/features/reports#quote-results).

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `date_from` | string | Start date (ISO 8601) |
| `date_to` | string | End date (ISO 8601) |

```json
{
  "success": true,
  "data": [
    {
      "currency": "EUR",
      "open_count": 1,
      "open_total": 500,
      "won_count": 2,
      "won_total": 4000,
      "rejected_count": 1,
      "rejected_total": 4000,
      "expired_count": 1,
      "expired_total": 2000,
      "expired_unsent_count": 0,
      "win_rate": 50,
      "win_rate_by_value": 40
    }
  ]
}
```

`win_rate` and `win_rate_by_value` are percentages with one decimal, and `null` when there is nothing to
divide by. `expired_unsent_count` is how many expired quotes were never sent or shared from Inkvoice; they are in none
of the other numbers.

## Written Off

```
GET /api/v1/reports/written-off
GET /api/v1/reports/written-off/csv
```

What was [written off](./invoices.md#write-off) in the range, by the date of the write-off, latest
first.

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `date_from` | string | Start date (ISO 8601) |
| `date_to` | string | End date (ISO 8601) |

```json
{
  "success": true,
  "data": {
    "base_currency": "EUR",
    "rows": [
      {
        "id": "invoice-uuid",
        "date": "2026-12-22",
        "invoice_number": "INV-2026-0042",
        "customer_name": "Acme Widgets",
        "kind": "bad_debt",
        "currency": "EUR",
        "amount": 600,
        "tax": 100
      }
    ],
    "totals": {
      "small_difference": { "count": 0, "amount": 0, "tax": 0 },
      "bad_debt": { "count": 1, "amount": 600, "tax": 100 },
      "all": { "count": 1, "amount": 600, "tax": 100 }
    }
  }
}
```

Rows are in the invoice's currency, totals in the base currency. `tax` is the invoice's tax in the
share that was written off.

## Revenue by Customer

```
GET /api/v1/reports/revenue-by-customer
GET /api/v1/reports/revenue-by-customer/csv
```

What was paid on each customer's invoices, in the base currency. An invoice counts once something was
paid on it, whatever its status is, unless it is a draft or voided. A payment by `credit` adds nothing
to `total_revenue`, because that money was counted when it came in, but the invoice is in
`invoice_count` and `average_invoice`. What was paid back for a credit note comes off
`total_revenue` on the credit note's date, so a customer can have a negative one with an
`invoice_count` of `0`.

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `date_from` | string | Start date (ISO 8601) |
| `date_to` | string | End date (ISO 8601) |

## Revenue by Product

```
GET /api/v1/reports/revenue-by-product
GET /api/v1/reports/revenue-by-product/csv
```

The lines of the same invoices and of all others that count in `total_revenue`
[on the dashboard](#dashboard-stats), in full and before tax, less the lines of the credit notes that
count there. The discount on a whole invoice comes off each of its lines in the same share, in
`total_revenue` and in `average_price`. `quantity_sold` is less what was credited.

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `date_from` | string | Start date (ISO 8601) |
| `date_to` | string | End date (ISO 8601) |

## By Currency

```
GET /api/v1/reports/currency-breakdown
GET /api/v1/reports/currency-breakdown/csv
```

Issued invoices, without drafts and voided ones, grouped by their currency.

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `date_from` | string | Start date (ISO 8601) |
| `date_to` | string | End date (ISO 8601) |

```json
{
  "success": true,
  "data": {
    "base_currency": "EUR",
    "rows": [
      {
        "currency": "USD",
        "invoice_count": 14,
        "native_total": 21000,
        "base_total": 20700,
        "exchange_rate": 0.985714,
        "unrated_count": 12
      }
    ],
    "base_total": 20700
  }
}
```

`exchange_rate` is the average over the row. `unrated_count` is how many of its
invoices have no [rate](/api/invoices#exchange-rate) and therefore count 1:1; it
is `0` in the base currency.

## Dashboard Stats

```
GET /api/v1/dashboard/stats
```

Returns overview metrics in the base currency:

- `total_revenue`: paid and completed invoices less credit notes, early-payment discounts and what was written off, all time. A `written_off` invoice counts once money came in on it. A credit note counts only when its invoice does, and then once the credit note is paid or completed, or when payments, early-payment discount and write-off alone do not cover the invoice. One without an invoice counts once it is paid or completed. The revenue chart and top customers count revenue the same way.
- `total_outstanding` and `total_overdue`: what is still open on unpaid invoices, less payments and credit notes, and the part of it past the due date.
- `unrated_invoices`: `count`, how many issued invoices in another currency have no [rate](/api/invoices#exchange-rate) and therefore count 1:1, and `since`, the issue date of the first of them, or `null`.
- `net_income` and `total_expenses` (`null` for a user who may not read expenses). Net income is `total_revenue` plus the [card fees](/features/payments#in-your-books) that customers paid, less `total_expenses`, as in profit and loss.
- `total_invoices`, `invoice_counts` (by status) and `total_customers`.
- `trends`: twelve monthly values ending with the current month for `total_revenue`, `total_outstanding`, `total_invoices`, `total_customers` and `net_income` (revenue plus card fees less expenses, a fee in the month of its payment; `null` without expense access).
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
