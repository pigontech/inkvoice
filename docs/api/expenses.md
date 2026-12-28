# Expenses API

## List, get, create, update, delete

```
GET    /api/v1/expenses
GET    /api/v1/expenses/:id
POST   /api/v1/expenses
PUT    /api/v1/expenses/:id
DELETE /api/v1/expenses/:id
```

**List query parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `billable` | boolean | `true` for billable expenses, `false` for the others |
| `billed` | boolean | `false` for expenses not yet re-billed on an invoice, `true` for the re-billed ones |
| `category` | string | Filter by category |
| `customer_id` | string | Filter by customer |
| `date_from` | string | Spent on or after this date (ISO 8601) |
| `date_to` | string | Spent on or before this date (ISO 8601) |
| `search` | string | Search in vendor, description and category |
| `page` | number | Page number |
| `limit` | number | Items per page |

`billable=true&billed=false` lists the billable expenses still waiting to be
re-billed. `GET /api/v1/expenses/export/csv` takes the same filters.

List rows carry `has_receipt` (`1` when a receipt file is attached).
`GET /api/v1/expenses/:id` also returns a `receipt` object (or `null`):

```json
{
  "id": "9c1e...",
  "vendor": "Cafe",
  "expense_date": "2026-05-01",
  "total": 12,
  "receipt_reference": "lunch.jpg",
  "has_receipt": 1,
  "receipt": {
    "file_name": "lunch.jpg",
    "content_type": "image/jpeg",
    "size": 482113,
    "created_at": "2026-05-01 12:00:00"
  }
}
```

On `PUT`, leaving `receipt_reference` out of the body keeps the stored value;
an empty string clears it. Deleting an expense also deletes its receipt file.

`expense_date` is a day, written as `YYYY-MM-DD`. A time after the day is
dropped. Anything else, or a day that does not exist, is refused with `400`.

`amount` is the amount before tax and must be above 0: the chosen tax rate is
added on top to give `tax_amount` and `total`. When you know what was paid, you
can send it as `total`: if it is at most 0.01 away from `amount` plus tax, it is
kept and `tax_amount` is the difference. 10.05 at 19 % is such a case, because
8.44 gives 10.04 and 8.45 gives 10.06. A `total` that is further off is ignored.
On `PUT`, an expense keeps its `tax_amount` and `total` as long as `amount` and
the tax stay the same. A billable expense
(`is_billable: 1`) needs a `customer_id`; without one the request fails with
`400`. The CSV import applies the same amount rule.

### Mileage

An expense with a `distance` is a mileage expense. The server works out its
`amount`: distance times rate, rounded like a line of an invoice.

```json
{ "expense_date": "2027-01-12", "distance": 120, "distance_unit": "km", "distance_rate": 0.3 }
```

| Field | Description |
|-------|-------------|
| `distance` | The distance driven, above 0. `null` for an expense without one |
| `distance_unit` | `km` or `mi`. The one of the [mileage settings](/api/settings#mileage) when left out |
| `distance_rate` | What one kilometer or mile costs, before tax, in the currency of the expense. The rate of the settings when left out, if the expense is in the business currency. Without any rate the request fails with `400` |

`amount` can be left out. One that is not distance times rate is rejected with
`400`.

On `PUT`, a body without these three fields leaves them alone as long as
`amount` stays the same. With another `amount` the expense loses its distance
and becomes a normal one, and so it does with `distance: null`.
`POST /api/v1/expenses/:id/rebill` makes a line of the distance times the rate,
in the unit `distance_km` or `distance_mi`. The CSV export has the three in its last columns.

### Rebill

```
POST /api/v1/expenses/:id/rebill
```

Puts a billable expense on a new draft invoice for its customer and answers with the `invoice_id`.
It takes permission to create invoices, and a scoped token needs
[`invoices:write`](./integrations.md#requests-that-take-a-second-scope) for it too.

### Currency

`currency` is optional: without it a new expense is in the workspace's currency,
also when it is for a customer with another one, and so is every row of the CSV
import. On `PUT`, leaving it out keeps the stored one.

`exchange_rate` is optional and works as on
[invoices](/api/invoices#exchange-rate). On `PUT`, leaving it out keeps the
stored rate while the currency stays the same.

An expense that belongs to a schedule has its id in `recurring_expense_id`
(`null` for the others), and `GET /api/v1/expenses/:id` also returns
`recurring` with the schedule's `id`, `frequency`, `interval_value`,
`next_run_date` and `status`. The link is not part of the body of `POST` or
`PUT`.

## Re-bill expenses

```
POST /api/v1/expenses/:id/rebill
POST /api/v1/expenses/rebill
```

Both make draft invoices from billable expenses, dated today. They need the
permissions to update expenses and to create invoices.

The first bills one expense and answers with `{ "invoice_id": "..." }`. The
second takes several:

```json
{ "ids": ["expense-uuid", "another-uuid"] }
```

It makes one draft per customer and currency, with one line for each expense,
oldest first, and answers with the drafts it made:

```json
{ "success": true, "data": { "invoice_ids": ["invoice-uuid"] } }
```

All or nothing: when one of them can't be billed, no invoice is made. The answer
has the code `REBILL_REFUSED`, a message that names the expense, and in `data` its
`id` and the `reason`: `not_billable`, `no_customer` or `already_billed` (`409`),
or `not_found` (`404`).

## Recurring expenses

A schedule adds an expense on each of its dates. The rules are described under
[Recurring Expenses](/features/recurring#recurring-expenses).

```
GET    /api/v1/recurring-expenses
GET    /api/v1/recurring-expenses/:id
POST   /api/v1/recurring-expenses
PUT    /api/v1/recurring-expenses/:id
DELETE /api/v1/recurring-expenses/:id
POST   /api/v1/recurring-expenses/:id/pause
POST   /api/v1/recurring-expenses/:id/resume
```

To repeat an expense that is there, send its id. It becomes the first one of
the schedule, and the next follows a period later:

```json
{ "expense_id": "9c1e...", "frequency": "monthly", "interval_value": 1, "end_date": null }
```

To start one without an expense, send the fields of an expense (without
`expense_date`, `exchange_rate` and `receipt_reference`) and the date of the
first one:

```json
{
  "vendor": "Hetzner",
  "category": "Hosting",
  "amount": 49.9,
  "currency": "EUR",
  "frequency": "monthly",
  "next_run_date": "2027-01-31"
}
```

| Field | Description |
|-------|-------------|
| `frequency` | `daily`, `weekly`, `monthly` or `yearly` |
| `interval_value` | Every how many of them, 1 when left out |
| `next_run_date` | The date of the next expense (ISO 8601) |
| `end_date` | Optional. The last expense is the one on or before this date |

What is due on or before today is added at once, up to twelve expenses, and the
scheduler adds the rest. `PUT` changes the fields it gets and leaves the others
alone; the expenses that are there stay as they are. A schedule also has
`status` (`active`, `paused` or `completed`), `run_day` (the day of the month
that monthly and yearly schedules keep to), `total_generated`,
`last_generated_at` and `total`, the amount with the tax its next expense gets.

`DELETE` removes the schedule and keeps its expenses. The permissions and the
API token scopes are those of expenses.

## Suggestions

```
GET /api/v1/expenses/suggestions
```

Returns the categories and vendors used on earlier expenses, most used first,
for filling in a form. Values that differ only in case count as one, under
their most used spelling.

```json
{
  "success": true,
  "data": {
    "categories": ["Software", "Travel", "Hosting"],
    "vendors": ["Adobe", "Deutsche Bahn"]
  }
}
```

## Count expenses

```
GET /api/v1/expenses/counts
```

Takes the list's `category`, `customer_id`, `date_from`, `date_to` and `search`
filters and returns how many expenses match them, split by where they stand on
re-billing, plus the size of the whole list. The three groups never overlap.

```json
{
  "success": true,
  "data": {
    "by_billing": { "not_billable": 14, "unbilled": 3, "billed": 5 },
    "total": 22
  }
}
```

## Receipt file

Each expense can hold one receipt: a JPEG, PNG, HEIC photo or a PDF, up to
10 MB. The file is stored in the database, so it is part of every database
backup (it is not included in the JSON export). Servers that support this
report `features.receipt_upload: true` in `GET /api/v1/public/config`.

### Upload or replace

```
POST /api/v1/expenses/:id/receipt
Content-Type: multipart/form-data
```

| Field | Description |
|-------|-------------|
| `file` | The receipt file (`receipt` is accepted as an alias) |

The file type is detected from its contents, not from the declared
Content-Type or the file name, so a HEIC photo sent as
`application/octet-stream` is accepted and an HTML file named `.png` is not.
Uploading again replaces the previous file. `receipt_reference` is set to the
uploaded file name.

**Response (201):** the expense, as returned by `GET /api/v1/expenses/:id`,
with the new `receipt` object.

| Status | When |
|--------|------|
| `400` | No file, empty file, not multipart, or not JPEG/PNG/HEIC/PDF |
| `404` | Expense not found |
| `413` | File larger than 10 MB |

### Download

```
GET /api/v1/expenses/:id/receipt
GET /api/v1/expenses/:id/receipt?download=1
```

Returns the file bytes with its `Content-Type` and
`Content-Disposition: inline` (or `attachment` with `?download=1`). `404` when
the expense has no receipt.

### Delete

```
DELETE /api/v1/expenses/:id/receipt
```

**Response (200):** the expense, with `receipt: null`. `receipt_reference` is
cleared when it still names the uploaded file; a reference typed in by hand is
kept. `404` when there is no receipt.

API tokens need `expenses:write` to upload or delete and `expenses:read` to
download.
