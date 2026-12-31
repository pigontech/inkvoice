# Recurring Invoices API

A schedule makes a new invoice from a template invoice on each of its dates. The
rules are described under [Recurring Invoices](/features/recurring).

```
GET    /api/v1/recurring-invoices
GET    /api/v1/recurring-invoices/:id
POST   /api/v1/recurring-invoices
PUT    /api/v1/recurring-invoices/:id
DELETE /api/v1/recurring-invoices/:id
POST   /api/v1/recurring-invoices/:id/pause
POST   /api/v1/recurring-invoices/:id/resume
POST   /api/v1/recurring-invoices/:id/generate-now
```

An API token needs full access for all of them: see
[API tokens and permissions](#api-tokens-and-permissions).

## Create a schedule

```
POST /api/v1/recurring-invoices
```

```json
{
  "customer_id": "4d82e870a0cc2ce2ff8d5115237a6fd2",
  "template_invoice_id": "270e7652c5d6e108705901bea1a9f037",
  "frequency": "monthly",
  "next_run_date": "2027-01-31"
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `customer_id` | yes | The customer who gets the invoices |
| `template_invoice_id` | yes | The invoice each new one is copied from. A regular invoice that is not in the trash, not a credit note |
| `frequency` | yes | `daily`, `weekly`, `monthly` or `yearly` |
| `next_run_date` | yes | The date of the first invoice, as `YYYY-MM-DD` |
| `interval_value` | no | Every how many of them: 3 with `monthly` is once a quarter. A whole number from 1, 1 when left out |
| `end_date` | no | The last invoice is the one on or before this date. `null`, an empty string or no field: no end |
| `auto_send` | no | `true` emails each new invoice to the customer. `false` when left out |
| `auto_bill` | no | `true` charges the customer's saved card for each new invoice. `false` when left out |

`auto_send` and `auto_bill` also take `1` and `0`, which is how the answer has
them. What the two do is described under
[How It Works](/features/recurring#how-it-works).

**Response (201):** the schedule.

```json
{
  "success": true,
  "data": {
    "id": "8ed26896876f6b788ef27ec50cda8d36",
    "customer_id": "4d82e870a0cc2ce2ff8d5115237a6fd2",
    "template_invoice_id": "270e7652c5d6e108705901bea1a9f037",
    "frequency": "monthly",
    "interval_value": 1,
    "next_run_date": "2027-01-31",
    "end_date": null,
    "status": "active",
    "auto_send": 0,
    "total_generated": 0,
    "last_generated_at": null,
    "created_at": "2026-12-28 01:17:43",
    "updated_at": "2026-12-28 01:17:43",
    "auto_bill": 0,
    "copies_cash_discount": 1,
    "run_day": 31,
    "customer_name": "Acme GmbH",
    "files": []
  }
}
```

Besides the fields of the request, a schedule has these. None of them can be
set in a request:

| Field | Description |
|-------|-------------|
| `status` | `active`, `paused` or `completed`. A completed schedule has ended and makes no more invoices |
| `run_day` | The day of the month that monthly and yearly schedules keep to, at first the day of `next_run_date`: one on the 31st makes its invoice on the last day of a shorter month and is back on the 31st after that |
| `total_generated` | How many invoices it has made |
| `last_generated_at` | When it made the last one (UTC), `null` before the first |
| `copies_cash_discount` | `1` when new invoices take the template's [early payment discount](/features/invoices#early-payment-discount-skonto) along, which those of a schedule with `auto_bill` never do. `0` only on a schedule from before Inkvoice 0.9.0 that nobody has saved since |
| `customer_name` | The name of the customer |
| `files` | The names of the template's files that the customer gets with every new invoice |

The first invoice is not made by this request. The server looks for active
schedules whose `next_run_date` is today or earlier when it starts and once an
hour after that. It makes one invoice per schedule each time, dated the day it
is made, and moves `next_run_date` one period on. Today is the day in UTC.

A request that can't be accepted fails with `400`, names the field in `errors`
and makes nothing. This one has an `end_date` before its `next_run_date`:

```json
{
  "success": false,
  "error": "The end date is before the start date",
  "code": "VALIDATION_FAILED",
  "errors": {
    "end_date": ["The end date is before the start date"]
  }
}
```

The same goes for a required field that is missing, a date that does not exist,
and a customer or template invoice that is not there (`Customer not found`,
`Template invoice not found`).

## List schedules

```
GET /api/v1/recurring-invoices
GET /api/v1/recurring-invoices?status=paused
```

| Parameter | Type | Description |
|-----------|------|-------------|
| `status` | string | Only the schedules with this status: `active`, `paused` or `completed` |

Returns all schedules, the one with the earliest `next_run_date` first. The list
has no pages, so `page` and `limit` do nothing here. Completed schedules are in
it unless you filter them out. This is the answer to `?status=paused` while the
schedule from above is paused:

```json
{
  "success": true,
  "data": [
    {
      "id": "8ed26896876f6b788ef27ec50cda8d36",
      "customer_id": "4d82e870a0cc2ce2ff8d5115237a6fd2",
      "template_invoice_id": "270e7652c5d6e108705901bea1a9f037",
      "frequency": "monthly",
      "interval_value": 3,
      "next_run_date": "2027-01-31",
      "end_date": "2027-12-31",
      "status": "paused",
      "auto_send": 0,
      "total_generated": 0,
      "last_generated_at": null,
      "created_at": "2026-12-28 01:17:43",
      "updated_at": "2026-12-28 01:17:43",
      "auto_bill": 0,
      "copies_cash_discount": 1,
      "run_day": 31,
      "customer_name": "Acme GmbH",
      "files": []
    }
  ]
}
```

## Read a schedule

```
GET /api/v1/recurring-invoices/:id
```

Returns one schedule, with the same fields as in the list. `404` when there is
none with this id:

```json
{ "success": false, "error": "Not found" }
```

## Change a schedule

```
PUT /api/v1/recurring-invoices/:id
```

Takes the fields of [Create a schedule](#create-a-schedule), all of them
optional. It changes the fields it gets and leaves the others alone. To make the
schedule from above quarterly and end it with the year:

```json
{ "interval_value": 3, "end_date": "2027-12-31" }
```

**Response (200):** the schedule after the change.

```json
{
  "success": true,
  "data": {
    "id": "8ed26896876f6b788ef27ec50cda8d36",
    "customer_id": "4d82e870a0cc2ce2ff8d5115237a6fd2",
    "template_invoice_id": "270e7652c5d6e108705901bea1a9f037",
    "frequency": "monthly",
    "interval_value": 3,
    "next_run_date": "2027-01-31",
    "end_date": "2027-12-31",
    "status": "active",
    "auto_send": 0,
    "total_generated": 0,
    "last_generated_at": null,
    "created_at": "2026-12-28 01:17:43",
    "updated_at": "2026-12-28 01:17:43",
    "auto_bill": 0,
    "copies_cash_discount": 1,
    "run_day": 31,
    "customer_name": "Acme GmbH",
    "files": []
  }
}
```

- The invoices that are there stay as they are. A change counts for the ones
  still to come.
- `"end_date": null` takes the end date away.
- Another `next_run_date` sets `run_day` to the day of that date. So does a
  change from `daily` or `weekly` to `monthly` or `yearly`.
- `status` is not a field of the body and is ignored there. Use `pause`,
  `resume` and `DELETE` for it.
- To change the lines of the invoices, change the template invoice.

`404` when there is no schedule with this id. The body is checked as on create
and fails with the same `400`.

## Pause and resume

```
POST /api/v1/recurring-invoices/:id/pause
POST /api/v1/recurring-invoices/:id/resume
```

Neither takes a body. `pause` stops an active schedule: it makes no invoices
until it is resumed, and `generate-now` is refused too. `resume` makes a paused
schedule active again. Both answer with the schedule as it is afterwards, in the
same form as `GET /api/v1/recurring-invoices/:id`:

```json
{
  "success": true,
  "data": { "id": "025343d160df2fd0a5372eb3ee30f89b", "status": "paused", "...": "..." }
}
```

Look at the `status` after a `resume`: it is `active`, or `completed` when the
end date has passed.

A schedule whose `next_run_date` is still ahead goes on with that date. One
whose date has passed while it was paused **starts again today**: `resume` sets
`next_run_date` to today and `run_day` to today's day of the month. The dates in
between are not made up for. A monthly schedule that was due on 15 December and
is resumed on 28 December looks like this afterwards, and runs on the 28th of
each month from then on:

```json
{
  "success": true,
  "data": {
    "id": "025343d160df2fd0a5372eb3ee30f89b",
    "customer_id": "4d82e870a0cc2ce2ff8d5115237a6fd2",
    "template_invoice_id": "270e7652c5d6e108705901bea1a9f037",
    "frequency": "monthly",
    "interval_value": 1,
    "next_run_date": "2026-12-28",
    "end_date": null,
    "status": "active",
    "auto_send": 0,
    "total_generated": 0,
    "last_generated_at": null,
    "created_at": "2026-12-28 01:17:43",
    "updated_at": "2026-12-28 01:17:43",
    "auto_bill": 0,
    "copies_cash_discount": 1,
    "run_day": 28,
    "customer_name": "Acme GmbH",
    "files": []
  }
}
```

To keep the old day, send the date you want as `next_run_date` in a `PUT`.

A schedule that is resumed after its `end_date` is over: `resume` answers with
`success`, sets its `status` to `completed` and leaves its dates as they were,
and no invoice is made. Resumed on the end date itself, it makes its last
invoice that day.

`pause` only works on an active schedule and `resume` only on a paused one.
Anything else fails with `400`, also an id that does not exist:

```json
{ "success": false, "error": "Cannot pause" }
```

For `resume` the error is `Cannot resume`.

## Generate now

```
POST /api/v1/recurring-invoices/:id/generate-now
```

Makes the next invoice at once instead of waiting for `next_run_date`. No body.

**Response (200):** the id of the new invoice.

```json
{ "success": true, "data": { "invoice_id": "3d79aeadfc5bb13575eb17822d10aa71" } }
```

Read it with [`GET /api/v1/invoices/:id`](/api/invoices). It is dated today, and
due as many days later as the template is. It is a draft, unless the schedule
has `auto_send` or `auto_bill`: then it gets its number and is sent or charged
as described under [How It Works](/features/recurring#how-it-works).

The invoice **takes the place of the next one**: `next_run_date` moves one
period on from the date it had, not from today, and `total_generated` goes up.
The quarterly schedule from above was due on 31 January. After `generate-now` in
December its next invoice is the one of 30 April:

```json
{
  "success": true,
  "data": {
    "id": "8ed26896876f6b788ef27ec50cda8d36",
    "customer_id": "4d82e870a0cc2ce2ff8d5115237a6fd2",
    "template_invoice_id": "270e7652c5d6e108705901bea1a9f037",
    "frequency": "monthly",
    "interval_value": 3,
    "next_run_date": "2027-04-30",
    "end_date": "2027-12-31",
    "status": "active",
    "auto_send": 0,
    "total_generated": 1,
    "last_generated_at": "2026-12-28 01:17:43",
    "created_at": "2026-12-28 01:17:43",
    "updated_at": "2026-12-28 01:17:43",
    "auto_bill": 0,
    "copies_cash_discount": 1,
    "run_day": 31,
    "customer_name": "Acme GmbH",
    "files": []
  }
}
```

When the new `next_run_date` is after the `end_date`, this was the last invoice
and the schedule is `completed`.

Only an active schedule makes invoices. For a paused or completed one, and for
an id that does not exist, the answer is `400`:

```json
{ "success": false, "error": "Cannot generate" }
```

## Delete a schedule

```
DELETE /api/v1/recurring-invoices/:id
```

What it does depends on whether the schedule has made an invoice. The answer is
the same both times:

```json
{ "success": true }
```

- A schedule with `total_generated` 0 is **removed**. Reading it afterwards
  gives `404`.
- A schedule that has made at least one invoice is **only ended**. It stays in
  the list with the `status` `completed` and makes no more invoices. The
  invoices it has made are not touched.

The schedule from above has made one invoice. After `DELETE` it is still there:

```json
{
  "success": true,
  "data": {
    "id": "8ed26896876f6b788ef27ec50cda8d36",
    "customer_id": "4d82e870a0cc2ce2ff8d5115237a6fd2",
    "template_invoice_id": "270e7652c5d6e108705901bea1a9f037",
    "frequency": "monthly",
    "interval_value": 3,
    "next_run_date": "2027-04-30",
    "end_date": "2027-12-31",
    "status": "completed",
    "auto_send": 0,
    "total_generated": 1,
    "last_generated_at": "2026-12-28 01:17:43",
    "created_at": "2026-12-28 01:17:43",
    "updated_at": "2026-12-28 01:17:43",
    "auto_bill": 0,
    "copies_cash_discount": 1,
    "run_day": 31,
    "customer_name": "Acme GmbH",
    "files": []
  }
}
```

A completed schedule can't be started again: `resume` and `generate-now` answer
with `400`. Make a new schedule instead. Another `DELETE` of it answers with
`success` again and changes nothing.

An id that does not exist fails with `400` here, not with `404`:

```json
{ "success": false, "error": "Not found" }
```

## API tokens and permissions

Use an [API token](/api/integrations) with **full access**, one that was made
without scopes. Recurring invoices are not among the resources a token can be
limited to, so every token with scopes gets `403` on all eight requests. That
includes a token with `invoices:read` and `invoices:write`, which can read and
write the invoices themselves:

```json
{ "success": false, "error": "API token is not permitted for this resource" }
```

A token acts as the user who made it. The permissions that user needs are those
of invoices: reading them for the two `GET` requests, creating them for `POST`
and `generate-now`, updating them for `PUT`, `pause` and `resume`, and deleting
them for `DELETE`.
