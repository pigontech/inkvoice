# Authentication

## Login

```
POST /api/v1/auth/login
```

Authenticate and receive a JWT token.

**Request Body:**

```json
{
  "username": "admin",
  "password": "your-password"
}
```

`username` can also be the user's email address, unless another active user has the same one.

**Response:**

```json
{
  "success": true,
  "data": {
    "token": "eyJhbG...",
    "user": {
      "id": "abc123",
      "username": "admin",
      "email": "admin@example.com",
      "display_name": "Admin",
      "is_admin": true
    }
  }
}
```

The token is also set as an HTTP-only cookie.

### Two-factor sign-in

When the user has [two-factor authentication](/features/two-factor) on, a
correct password answers `403` instead, without a cookie or a token:

```json
{
  "success": false,
  "error": "This account needs a code from your authenticator app. Update the Inkvoice app to enter it.",
  "code": "TWO_FACTOR_REQUIRED",
  "data": { "challenge": "q3V0...", "expires_in": 300 }
}
```

Send the challenge back with a code:

```
POST /api/v1/auth/login/verify
```

```json
{
  "challenge": "q3V0...",
  "code": "123456"
}
```

`code` is the six-digit code from the authenticator app (spaces are ignored) or
a recovery code (case, spaces and dashes are ignored). The response is that of
the login, cookie included. After a recovery code it also has
`data.recovery_codes_left`.

| Status | `code` | Meaning |
|--------|--------|---------|
| `401` | `INVALID_CODE` | Wrong, or already used. Try again with the same challenge |
| `410` | `CHALLENGE_EXPIRED` | Start again with the password: five minutes passed, this was the fifth wrong code, or the password or two-factor authentication changed meanwhile |
| `429` | `CODE_LOCKED` | Ten wrong codes in a row. App codes are refused for the seconds in `Retry-After` and `data.retry_after`: 15 minutes, then twice as long each time, a day at most. A recovery code still works, with the same challenge |

`auth.two_factor: true` in `GET /api/v1/public/config` says that the server knows
this step.

## Logout

```
POST /api/v1/auth/logout
```

Clears the authentication cookie and ends the session token, including a copy
taken from the login response. It ends every browser session of that account
(mobile device sessions and API tokens are separate). A password reset ends the
browser sessions, device sessions and API tokens of the account; a password
change by an admin ends its browser and device sessions. When admins change
their own password, the response carries `data.session_token`, a replacement
session for the browser that made the change.

## Current User

```
GET /api/v1/auth/me
```

Returns the currently authenticated user's profile.

**Response:**

```json
{
  "success": true,
  "data": {
    "id": "abc123",
    "username": "viewer",
    "email": "viewer@example.com",
    "display_name": "Viewer",
    "is_admin": false,
    "role": "Viewer",
    "permissions": [],
    "access": {
      "invoices": ["read", "export"],
      "customers": ["read", "export"],
      "products": ["read", "export"],
      "expenses": ["read", "export"],
      "templates": ["read"],
      "settings": ["read"],
      "tax_definitions": ["read"],
      "users": []
    },
    "language": "de"
  }
}
```

`language` is the interface language the user picked, or `null` until they pick one.

`access` lists what the user may do on each resource (`read`, `create`,
`update`, `delete`, `publish`, `void`, `export`), worked out from their role
and any per-user `permissions`. Use it to hide actions a user cannot take; the
server checks every request regardless and answers `403 Forbidden` otherwise.
Quotes and recurring invoices count as `invoices`. The login response carries
the same user object.

Owners (`is_admin: true`) and users with the `Admin` role use the settings,
users and outgoing webhook routes. Backups, restore and wipe (`/export`) stay
with owners, and only an owner can create, change, sign out or remove an
owner's account; an Admin gets `403` with `"code": "OWNER_ONLY"`.

### Set your language

```
PUT /api/v1/auth/me
```

```json
{ "language": "fr" }
```

Saves the interface language of the signed-in user, whatever their role: `en`,
`tr`, `es`, `de`, `fr`, or `null` to go back to the browser's own choice. It
needs a signed-in user, so an API token gets `403`. The demo doesn't store it.

## Two-Factor Authentication

These routes manage two-factor authentication of the signed-in user. They need a
browser session: API tokens, device sessions and support sessions get `403` with
`"code": "BROWSER_SESSION_ONLY"`. In [demo mode](/guide/configuration#demo-mode)
only the `GET` works.

| Route | Body | `data` in the response |
|-------|------|------------------------|
| `GET /api/v1/auth/two-factor` | | `enabled`, `enabled_at`, `recovery_codes_left` |
| `POST /api/v1/auth/two-factor/setup` | `password` | `secret`, `otpauth_url` and `qr_code` (an image as a data URI). Counts only once it is confirmed, within 30 minutes and before the tenth wrong code; asking again gives a new key |
| `POST /api/v1/auth/two-factor/enable` | `code` | `recovery_codes` (ten, shown only here) and `session_token` |
| `POST /api/v1/auth/two-factor/recovery-codes` | `password`, `code` | `recovery_codes`, which replace the old ones |
| `POST /api/v1/auth/two-factor/disable` | `password`, `code` | |

Turning it on ends the user's other browser sessions and all device sessions.
`session_token` is the replacement for the browser that made the change, and is
set as the cookie too. API tokens keep working.

A wrong password or code answers `403` with `WRONG_PASSWORD` or `INVALID_CODE`,
and `409` says that the state does not fit: `TWO_FACTOR_ON`, `TWO_FACTOR_OFF` or
`SETUP_NOT_STARTED`, which also says that a setup has ended. Wrong codes count
towards the same `CODE_LOCKED` as when signing in, except during the setup.

```
DELETE /api/v1/users/:id/two-factor
```

Turns it off for somebody who lost the phone and the recovery codes. Owners and
Admins only, and only an owner for an owner (`403`, `OWNER_ONLY`). Never for
yourself (`403`, `OWN_ACCOUNT`), and like the routes above only with a browser
session (`403`, `BROWSER_SESSION_ONLY`). `GET /api/v1/users` has `two_factor`
(`1` or `0`) for each user.

## API Tokens (for integrations)

For scripts and automation tools (Zapier, Make, cron jobs) that can't run an
interactive login, use a long-lived **API token** instead of a session JWT.
Generate one under **Settings → API and webhooks**, then send it as a bearer token:

```
Authorization: Bearer ink_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

API tokens:

- are shown **once** at creation — store them securely;
- can be **scoped** to specific resources/actions, or granted full access;
- never expire on a clock — revoke them to cut access;
- authenticate as the user who created them.

See [Integrations](/api/integrations) for the full token and polling workflow.

## Rate Limiting

The login endpoint is rate-limited by default. After `RATE_LIMIT_MAX_ATTEMPTS` failed attempts within `RATE_LIMIT_WINDOW` seconds, further attempts are blocked with `429` and
`code: "RATE_LIMITED"`. A wrong username or password is `401` with `code: "INVALID_CREDENTIALS"`.

The code step of a two-factor sign-in has a limit of its own per address: 20
refused codes within `RATE_LIMIT_WINDOW`. It comes on top of the lock per user
above.
