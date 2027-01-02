# Mobile App

The Inkvoice mobile app signs in with a **device session**: an opaque bearer token
created by a password sign-in. It works against any server that reports
`auth.device_sessions: true` in its public config.

This page is about the requests. To connect the app to your server, see
[Mobile App for iPhone and Android](/guide/mobile-app).

## Server info

```
GET /api/v1/public/config
```

No authentication. Besides the fields the web login page uses, it reports:

```json
{
  "success": true,
  "data": {
    "demo_mode": false,
    "demo_credentials": null,
    "oidc_enabled": false,
    "oidc_provider_name": null,
    "default_palette": "classic",
    "display_formats": { "date_format": "YYYY-MM-DD", "number_format": "1,000.00" },
    "server": { "version": "0.4.0", "api_level": 1 },
    "auth": {
      "password": true,
      "password_reset": false,
      "device_sessions": true,
      "two_factor": true,
      "oidc": { "enabled": false, "label": null, "mobile": false },
      "oauth": []
    },
    "features": {
      "push": false,
      "attachments": true,
      "idempotency": false,
      "receipt_upload": true,
      "partial_share_links": true,
      "pdf_attachments": false,
      "pdf_download": false,
      "combined_taxes": true,
      "backup_import": true
    },
    "limits": { "backup_import_bytes": 104857600, "backup_import_database_bytes": 536870912 },
    "mobile": { "min_app_version": null }
  }
}
```

| Field | Meaning |
|-------|---------|
| `default_palette` | Color theme of the web app for anyone without their own pick: `classic`, `highlighter` or `classic-high-contrast` ([Themes](/features/themes)) |
| `display_formats` | The date and number formats set in Settings (`date_format` such as `DD.MM.YYYY`, or with the name of the month such as `MMM D, YYYY`, `number_format` such as `1.000,00`). The web app writes dates and amounts with them, as documents do. `null` where the server has no workspace to read them from |
| `server.version` | The server's release version |
| `server.api_level` | API contract level the app checks for compatibility (currently `1`) |
| `auth.password_reset` | A forgotten password can be reset by email: mail can go out and reset links have an address (`PUBLIC_BASE_URL`). The sign-in page offers "Forgot password?" only then |
| `auth.two_factor` | The server can ask for a [code after the password](#two-factor-sign-in). Absent on older servers |
| `auth.oidc` | Whether SSO is configured, its button label, and whether the app can use it (`mobile`) |
| `auth.oauth` | Extra sign-in providers a deployment adds (empty on a self-hosted server) |
| `features` | Optional server features the app can turn on |
| `features.attachments` | Files can be added to an invoice, and those for the customer go out with its email ([Invoices](/api/invoices#files)) |
| `features.receipt_upload` | Expense receipts can be uploaded, fetched and deleted ([Expenses](/api/expenses#receipt-file)) |
| `features.partial_share_links` | Partly paid invoices can be published and their share links keep working ([Invoices](/api/invoices#publish)) |
| `features.pdf_attachments` | The server has a PDF renderer, so invoice and quote emails can attach the document as a PDF (`attach_pdf` when [sending an invoice](/api/invoices#send-by-email)) |
| `features.pdf_download` | The server prints PDFs: `GET .../pdf` on [invoices](/api/invoices#download-pdf), [quotes](/api/quotes#download-pdf), [statements](/api/customers#account-statement) and share links returns the document as a PDF |
| `features.combined_taxes` | Tax definitions can combine taxes (`components`), invoice and quote lines list their taxes in `taxes`, and documents list each tax in `tax_summary` ([Combined taxes](/api/invoices#combined-taxes)). A line sent with only `tax_id` and `tax_rate` still works: the server works out the combined tax's taxes |
| `features.tax_per_rate` | Invoices and quotes round the tax once per tax rate, not on every line ([Tax rounding](/api/invoices#tax-rounding)). An app that shows totals before saving has to do the same |
| `features.backup_import` | Backups of Crater, InvoiceShelf and Invoice Ninja can be imported ([Invoices](/api/invoices#import-a-crater-invoiceshelf-or-invoice-ninja-backup)). The web app offers them only when this is `true` |
| `limits` | The largest backup that can be imported, in bytes: the zip and the unpacked database in it. Absent on older servers |
| `mobile.min_app_version` | Oldest app version the server accepts, or `null` |

A deployment can add fields with `setPublicConfigExtender(fn)` from
`routes/public.ts`; `fn` receives the data object and returns the extended one.

## Sign in

```
POST /api/v1/auth/device-sessions
```

```json
{
  "username": "admin",
  "password": "your-password",
  "device": {
    "name": "Baris's iPhone",
    "platform": "ios",
    "model": "iPhone 17",
    "os_version": "27.0",
    "app_version": "1.0.0"
  }
}
```

`device.name` (up to 100 characters) and `device.platform` (`ios`, `android`,
`macos` or `browser`) are required. `macos` is for a Mac app and needs Inkvoice
0.9.0 or later. Use `browser` for a browser extension or any other client.
`model`, `os_version` and `app_version` are optional. Shares the login rate limit
with `/auth/login` and never sets a cookie.

**Response (201):**

```json
{
  "success": true,
  "data": {
    "token": "ink_dev_...",
    "session": {
      "id": "3f2a...",
      "name": "Baris's iPhone",
      "platform": "ios",
      "model": "iPhone 17",
      "os_version": "27.0",
      "app_version": "1.0.0",
      "created_at": "2026-10-11T09:00:00.000Z",
      "last_seen_at": "2026-10-11T09:00:00.000Z",
      "expires_at": "2027-01-09T09:00:00.000Z"
    },
    "user": {
      "id": "abc123",
      "username": "admin",
      "email": "admin@example.com",
      "display_name": "Admin",
      "is_admin": true,
      "role": "Owner",
      "permissions": [],
      "access": {
        "invoices": ["read", "create", "update", "delete", "publish", "void", "export"],
        "...": []
      }
    }
  }
}
```

`user` has the same shape as `GET /api/v1/auth/me`; its `access` map says what
the user may do on each resource, so the app can hide actions the server would
refuse (see [Authentication](./authentication)).

The token is shown only once; the server stores only its SHA-256 hash. Wrong
password and unknown user both return `401` with
`{ "success": false, "error": "Invalid credentials", "code": "INVALID_CREDENTIALS" }`.
Validation errors return `400`.

Send the token on every request:

```
Authorization: Bearer ink_dev_...
```

A device session acts as its user (no API token scopes apply). It expires
after `DEVICE_SESSION_IDLE_DAYS` (default 90) days without use; each use
extends it. It stops working at once when revoked, when the user is
deactivated, when the user resets their password, or when they turn on
two-factor authentication.

### Two-factor sign-in

When the user has [two-factor authentication](/features/two-factor) on, a correct
password answers `403` with `"code": "TWO_FACTOR_REQUIRED"` and
`data: { "challenge": "...", "expires_in": 300 }`. Send the challenge back with a
code from the authenticator app or a recovery code, and the device again:

```
POST /api/v1/auth/device-sessions/verify
```

```json
{
  "challenge": "q3V0...",
  "code": "123456",
  "device": { "name": "Baris's iPhone", "platform": "ios" }
}
```

The response is that of the sign-in above, with `data.recovery_codes_left` after a
recovery code. The errors are those of the
[browser sign-in](./authentication#two-factor-sign-in): `401` `INVALID_CODE`,
`410` `CHALLENGE_EXPIRED` and `429` `CODE_LOCKED`.

An app that does not know this step shows the server's text, which asks the user
to update it. When a user turns two-factor authentication on, all their device
sessions end.

## List my devices

```
GET /api/v1/auth/device-sessions
```

Returns the caller's active sessions, most recently used first. Each item has
the `session` fields above plus `current: true` for the session making the
request.

## Sign out

```
DELETE /api/v1/auth/device-sessions/current
DELETE /api/v1/auth/device-sessions/:id
```

`current` revokes the session used for the request (`400` if the request is not
using a device session). `:id` revokes one of the caller's own sessions (`404`
otherwise). Both return `{ "success": true }`.

## Sign a user out everywhere

```
DELETE /api/v1/users/:id/device-sessions
```

Owners and Admins only; only an owner signs out an owner. Revokes every
device session of that user and returns
`{ "success": true }` (`404` for an unknown user).
