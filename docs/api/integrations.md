# Integrations (Zapier / Make / scripts)

Inkvoice exposes its full REST API to external tools through **API tokens** and
**polling endpoints**. This page covers the end-to-end workflow for connecting an
automation platform such as [Zapier](https://zapier.com) or
[Make](https://www.make.com), or your own scripts.

## 1. Generate an API token

In the app, go to **Settings → API and webhooks → Generate token**. Give it a name (e.g.
`Zapier`) and either:

- leave **Full access** checked — the token can do anything your account can; or
- uncheck it and pick specific **scopes** (per resource: read and/or write).

The token is displayed **once**, in the form `ink_…`. Copy it immediately — it
is stored only as a hash and cannot be retrieved again. If you lose it, revoke
it and generate a new one.

## 2. Authenticate requests

Send the token in the `Authorization` header on every request:

```bash
curl https://your-inkvoice.example.com/api/v1/invoices \
  -H "Authorization: Bearer ink_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

That's the only difference from a normal session — every endpoint documented in
this API reference works the same way with a token.

## 3. Scopes

Scoped tokens are restricted to an allow-list of `resource:action` pairs. The
available resources are `invoices`, `customers`, `quotes`, `products`, and
`expenses`; the actions are `read` and `write` (write implies read on the same
resource).

| Request | Required scope |
|---|---|
| `GET /api/v1/invoices` | `invoices:read` |
| `POST /api/v1/invoices` | `invoices:write` |
| `GET /api/v1/customers` | `customers:read` |
| `GET /api/v1/plugins/time-tracker/entries` | `plugins:time-tracker:read` |
| `POST /api/v1/plugins/time-tracker/entries` | `plugins:time-tracker:write` |

Each enabled [plugin](/features/plugins) adds one more resource, written
`plugins:<id>`. It covers that plugin's own routes below
`/api/v1/plugins/<id>/` and nothing else: the plugin list, the catalog and the
enable/disable switch stay closed to scoped tokens. A plugin route that writes
a core resource needs that scope as well. Billing tracked time into an invoice
(`POST /api/v1/plugins/time-tracker/invoice`) takes both
`plugins:time-tracker:write` and `invoices:write`. Send `"lines": "entry"` for
one line per time entry instead of one per project and rate, and `time_zone`
(such as `Europe/Berlin`) for the days on the lines and the service date; they
are in UTC without it. `issue_date` is a day, written as `YYYY-MM-DD`, or today
in UTC without it. Importing time from a CSV
(`POST /api/v1/plugins/time-tracker/import`) takes both
`plugins:time-tracker:write` and `customers:write`. Importing a bank file
(`POST /api/v1/plugins/camt-import/import`, a form with the `file`) and recording
one of its transactions (`POST /api/v1/plugins/camt-import/transactions/:id/book`)
take both `plugins:camt-import:write` and `invoices:write`; the list
(`GET /api/v1/plugins/camt-import/transactions`) takes `plugins:camt-import:read`
and `invoices:read`. A CSV needs its `layout`, a JSON text with the answer of
`POST /api/v1/plugins/camt-import/preview`, unless a file with the same header row
was imported before.

A time entry has a start (`started_at`), or only a day: send `entry_day` as
`YYYY-MM-DD` with a `duration_seconds` and leave `started_at` out. The lists
`GET /api/v1/plugins/time-tracker/entries` and `/summary` take a period as `from`
and `to`: moments such as `2026-03-01T00:00:00Z`. Send `time_zone` with them, so
that entries with only a day are matched by the days those moments are on there.
Each entry in the list has its `effective_rate`: its own `rate`, its project's
`default_rate` or its customer's rate, otherwise 0. Read the customer's rate from
`GET /api/v1/plugins/time-tracker/customers/:id/rate`; an admin sets it with a
`PUT` of `{ "rate": 80 }`, or `null` for none. The hours of a billed entry can't
be changed (`409`), only its description.

A scoped token that hits a resource it wasn't granted — or a non-integration
area such as `settings` or `users` — receives `403 Forbidden`. A **full-access**
token (created with no scopes) has no scope limits. Every token, scoped or
not, can still only do what its owner's role allows: a Viewer's token is
read-only.

### Requests that take a second scope

A few requests read or write a second resource. A scoped token needs the scope for
that one too, and the `403` names the one it lacks:

| Request | Scopes |
|---|---|
| `POST /api/v1/quotes/:id/convert` and `/convert-invoices` | `quotes:write` and `invoices:write` |
| `GET /api/v1/quotes/:id/instalments` | `quotes:read` and `invoices:read` |
| `POST /api/v1/invoices/:id/duplicate-as-quote` | `invoices:write` and `quotes:write` |
| `POST /api/v1/expenses/:id/rebill` and `/expenses/rebill` | `expenses:write` and `invoices:write` |
| `GET /api/v1/customers/:id/statement` and `/statement/pdf` | `customers:read` and `invoices:read` |
| `POST /api/v1/customers/:id/statement/send` | `customers:write` and `invoices:read` |
| `POST /api/v1/customers/:id/portal` | `customers:write`, `invoices:write` and `quotes:write` |
| `POST /api/v1/invoices/import` | `invoices:write` and `customers:write` |
| `POST /api/v1/invoices/import/backup` and `/import/backup/preview` | `write` on all five resources |

### Links for the customer

A quote's link and the link of a customer's portal open without a sign-in, and
whoever has one can answer quotes as the customer. So a response has them only
for somebody who may do that in their own name:

| Field | Role of the user | Scopes of a scoped token |
|---|---|---|
| `share_token` of a quote | may change invoices | `quotes:write` |
| `portal_token` of a customer | may change customers and invoices | `customers:write`, `invoices:write` and `quotes:write` |

Owners, Admins and Accountants may do both. For everybody else, such as a Viewer or an
external accountant, the field is `null`. `portal_enabled` still says whether the
portal is on. Turning it on (`POST /api/v1/customers/:id/portal`) answers with the
link and takes the same role and scopes.

An invoice's `share_token` goes to everybody who may read invoices: its page shows
the invoice and takes a payment.

## 4. Polling for changes (`updated_since`)

For "new or updated record" triggers, poll the list endpoints with an
`updated_since` query parameter. It returns only rows whose `updated_at` is at or
after the given ISO-8601 timestamp:

```
GET /api/v1/invoices?updated_since=2026-06-08T00:00:00Z
GET /api/v1/customers?updated_since=2026-06-08T00:00:00Z
GET /api/v1/quotes?updated_since=2026-06-08T00:00:00Z
```

Typical polling loop:

1. Store the timestamp of your last successful poll.
2. Request `?updated_since=<last_poll>`.
3. Process the returned records (dedupe by `id` — a record may appear again if it
   changes within the same second).
4. Save the new poll time and repeat.

`updated_since` combines with the other list filters (`status`, `customer_id`,
`page`, `limit`, …) documented on each resource page.

Quotes come without the pro forma invoices. Add `kind=all` for both, or `kind=proforma`
for only those.

## 5. Revoking a token

In **Settings → API and webhooks**, use the trash icon next to a token to revoke it. Any
integration using that token stops working immediately. Revocation is permanent.

## Webhooks (push instead of poll)

If you'd rather be notified than poll, Inkvoice can also **push** events to your
own service or to Slack. See [Webhooks](/api/webhooks).
