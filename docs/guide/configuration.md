# Configuration

Inkvoice is configured through environment variables. Copy `.env.example` to `.env` to get started.

With Docker Compose the app gets only what stands under `environment` in the compose file. The
`docker-compose.yml` of the repo passes on every setting from `.env`. In a file of your own, such as
the one in [Getting Started](./getting-started), write the variables there. `docker compose up -d`
applies a change.

## Required

| Variable | Default | Description |
|----------|---------|-------------|
| `ADMIN_USER` | `admin` | Initial admin username (`demo` when [demo mode](#demo-mode) is on) |
| `ADMIN_PASS` | — | Initial admin password, read once when the database is created (`demo` when [demo mode](#demo-mode) is on) |
| `JWT_SECRET` | — | JWT signing secret (min 32 characters) |

::: warning
Both are required on a real install. Without `JWT_SECRET` the server refuses to
start, and on the first start (empty database) it refuses to create the admin
account without an `ADMIN_PASS`, or with `changeme`. Only `bun run dev`
(`NODE_ENV=development`) and the test runner fall back to a built-in dev key and
the `admin` / `changeme` login. After the first start `ADMIN_PASS` is ignored;
change the password under **Users**.
:::

## Database

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_PATH` | `./data/invoice.db` | Path to the SQLite database file |

The database is created automatically on first run. Without Docker, a relative
path counts from `packages/backend`, so the default is
`packages/backend/data/invoice.db`. Back it up with the
[backup command](./deployment#backups), not by copying this file while the app
runs.

## Server

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `HOST` | `0.0.0.0` | Server bind address inside the container |
| `HOST_BIND_ADDRESS` | `0.0.0.0` | `docker-compose.yml` only: the host address port 3000 is published on. Set `127.0.0.1` when a reverse proxy on the same host serves Inkvoice, so nobody reaches port 3000 around it |

## Security

| Variable | Default | Description |
|----------|---------|-------------|
| `SESSION_TTL` | `3600` | How long a browser stays signed in, in seconds. At most 34560000 (400 days), a longer value counts as that. When that ends in the middle of a form, the sign-in page opens over it, and what was typed stays. |
| `DEVICE_SESSION_IDLE_DAYS` | `90` | Days a mobile app sign-in stays valid without use. Each use extends it. |
| `COOKIE_SECURE` | `true` | Use secure cookies. Set to `false` only when you open Inkvoice over plain http (a LAN address without a reverse proxy) |
| `ENABLE_HSTS` | `false` | Enable HSTS header |
| `RATE_LIMIT_ENABLED` | `true` | Enable login rate limiting |
| `RATE_LIMIT_MAX_ATTEMPTS` | `5` | Max failed login attempts before lockout |
| `RATE_LIMIT_WINDOW` | `900` | Rate limit window in seconds (15 min) |
| `TRUST_PROXY` | `private` | Which forwarding header decides a client's address for rate limits. `private`: `X-Forwarded-For`, only when the connection comes from a loopback or private-network address (a reverse proxy on the same host or Docker network), and only the hop that proxy appended. `true`: the same from any peer (a proxy on another public host). `false`: the socket address only. `cloudflare`: `CF-Connecting-IP`, for an origin that only Cloudflare can reach. `x-real-ip`: `X-Real-IP`, only from a loopback or private-network address, for a host such as Railway that sets it itself |
| `PUBLIC_BASE_URL` | — | The public https address. E-mailed invoice, quote and portal links, payment return URLs and the SSO redirect use it; **Settings → Public URL** is the fallback. Without either, links follow the browser only when its address names the host the request was sent to. Password-reset and invite links take only this variable: without it, "Forgot password?" stays hidden and nobody can be invited by email |

### Two-factor authentication

Nothing to configure: every user turns it on under **My account**
([Two-Factor Authentication](/features/two-factor)). For whoever runs the
server:

- **The clock has to be right.** App codes change every 30 seconds, and Inkvoice
  accepts the one before and the one after too. When the server's clock is off
  by more than that, every code is refused. Docker containers use the clock of
  the host, so turn on time synchronization (NTP) there.
- **App codes depend on `JWT_SECRET`.** The keys in the database are encrypted
  with it. After you change it, or restore a backup on a server with another
  one, nobody's app codes work any more. Recovery codes still do. Whoever signs
  in with one turns two-factor authentication off, with another recovery code,
  and then on again.
- **The only owner lost the phone and the recovery codes.** This turns it off
  for one user, also while the app runs:

  ```bash
  docker exec --user bun inkvoice bun run packages/backend/src/scripts/disable-two-factor.ts <username>
  ```

  Without Docker, run `bun run two-factor:disable <username>` in the Inkvoice
  folder. It reads the same `.env` as the app. With a name that does not exist it
  lists the ones that do. The activity log keeps an entry.

## CORS

| Variable | Default | Description |
|----------|---------|-------------|
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://localhost:3000` | Comma-separated allowed origins |

Only needed if running the frontend dev server separately from the backend.

## Email (SMTP)

Optional. Enables sending invoices and quotes by email. With `PUBLIC_BASE_URL`
set as well, it also enables "Forgot password?" on the sign-in page and invites
under **Users**: a new user gets an email with a link to choose their own
password, which works for 7 days. The list shows who has not chosen one yet, and
the invite can be sent again from there.

| Variable | Default | Description |
|----------|---------|-------------|
| `SMTP_HOST` | — | SMTP server hostname |
| `SMTP_PORT` | `587` | SMTP server port |
| `SMTP_USER` | — | SMTP username |
| `SMTP_PASS` | — | SMTP password |
| `SMTP_FROM` | — | Sender email address |
| `SMTP_SECURE` | `false` | Use TLS (set to `true` for port 465) |

The sender name and the address replies go to are in the app, under **Settings →
Email**: **From name** and **Reply-To email**. While **From name** is empty, emails
carry the name of your company. An `SMTP_FROM` with a name in it, such as
`Acme Billing <billing@example.com>`, keeps that name.

## Online Payments (Stripe & PayPal)

Optional. Enables customers to pay invoices online from the public invoice link.
Configure either gateway or both; each is enabled per workspace under **Settings →
Payments** once its credentials (including the webhook secret/ID) are set. A
gateway without its webhook credential will not appear as an option, because
payments are confirmed server-side via webhooks.

### Stripe

| Variable | Default | Description |
|----------|---------|-------------|
| `STRIPE_SECRET_KEY` | — | Stripe secret key (`sk_...`) |
| `STRIPE_PUBLISHABLE_KEY` | — | Stripe publishable key (`pk_...`), needed only for a [card fee](/features/payments#card-fee) |
| `STRIPE_WEBHOOK_SECRET` | — | Stripe webhook signing secret (`whsec_...`) — required |

### PayPal

| Variable | Default | Description |
|----------|---------|-------------|
| `PAYPAL_CLIENT_ID` | — | PayPal REST app client ID |
| `PAYPAL_SECRET` | — | PayPal REST app secret |
| `PAYPAL_WEBHOOK_ID` | — | PayPal webhook ID (for signature verification) — required |
| `PAYPAL_ENV` | `sandbox` | `sandbox` or `live` |

See [Online Payments](/features/payments) for setup instructions.

## Single Sign-On (OIDC)

Optional. Any standards-compliant OIDC provider (Keycloak, Authentik, Authelia, Entra ID,
Okta, Google Workspace, and others) can act as the sign-in source. Setting
`OIDC_ISSUER_URL`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` enables it; everything else
is discovered from `/.well-known/openid-configuration`.

For LDAP, Active Directory or SAML, put Keycloak or Authentik in between:
[Sign in with LDAP, Active Directory or SAML](/guide/sso-ldap-saml).

| Variable | Default | Description |
|----------|---------|-------------|
| `OIDC_ISSUER_URL` | (none) | Issuer URL. Must be https. Setting it enables SSO |
| `OIDC_CLIENT_ID` | (none) | Confidential client ID |
| `OIDC_CLIENT_SECRET` | (none) | Confidential client secret |
| `OIDC_SCOPE` | `openid email profile` | Space-separated scopes (`openid` is always included) |
| `OIDC_ALLOWED_DOMAINS` | (none) | Comma-separated email domains allowed to self-register |
| `OIDC_AUTO_PROVISION` | `true` | Create a read-only Viewer account on first SSO login |
| `OIDC_PROVIDER_NAME` | (none) | Label for the SSO button on the login page |

1. Register a **confidential** client at your provider with the redirect URI
   `https://your-domain/api/v1/auth/oidc/callback` (use the origin your install is served
   from, or set `PUBLIC_BASE_URL`).
2. First-time logins get a read-only **Viewer** account unless `OIDC_AUTO_PROVISION=false`.
   Promote users under **Users**, and limit who can self-register with `OIDC_ALLOWED_DOMAINS`.
3. Existing accounts link on first SSO login only when the provider attests the email
   (`email_verified` claim). Password login stays available as the admin recovery path.
   An account with [two-factor authentication](/features/two-factor#what-it-does-not-cover)
   on is not linked this way: turn it off, sign in with SSO once, then turn it on again.

## PEPPOL

Optional. The `PEPPOL_SH_*` variables enable sending over the PEPPOL network. Receiving is not supported.
See [PEPPOL Transport](/features/peppol-transport#environment-variables-oss-self-hosted).

## PDF Generation

Nothing to configure. Inkvoice renders invoices and quotes as HTML and the browser's print
dialog turns them into PDFs, so there is no Chrome or Chromium to install, bundle or point
at. The `CHROME_PATH` variable used by older versions is gone and is ignored if still set.

### PDF attachments

Optional. To attach the invoice or quote as a PDF to the emails Inkvoice sends, and to download
ready PDFs instead of printing, point it at an
HTML-to-PDF service you run, such as [Gotenberg](https://gotenberg.dev) or
[Browserless](https://www.browserless.io). Without one, emails link to the document online.

| Variable | Default | Description |
|----------|---------|-------------|
| `PDF_RENDERER_URL` | — | The renderer's address, such as `http://gotenberg:3000`. A user and password in the address (`http://user:pass@gotenberg:3000`) are sent as Basic auth. A Browserless token goes in the query: `http://browserless:3000?token=...` |
| `PDF_RENDERER` | `gotenberg` | Which API that address speaks: `gotenberg` or `browserless` |

With a renderer set:

- The send dialog lists the PDF under **Attachments** (named after the number, such as
  `INV-2026-0042.pdf`), and it can be removed for one email. It is printed with the
  document's template, at the page size the template sets (A4 if it sets none).
- A ZUGFeRD / Factur-X e-invoice is itself a PDF of the invoice, so when it goes along, the
  template PDF starts off. **Attach PDF** in the send dialog adds it.
- Recurring invoices and auto-bill emails attach it too. If the renderer fails, they go out
  without it and the server log says why. A send from the dialog shows an error instead, so you
  can try again or remove the PDF.
- **Download PDF** on invoices, quotes, statements and the customer's shared page saves the
  same PDF, instead of opening the browser's print dialog.

The renderer gets the page with a policy that allows no scripts and no requests to other
addresses, and any `<meta http-equiv>` tag a template adds is removed. Gotenberg can enforce
the same itself. The `gotenberg` service in `docker-compose.yml` runs it that way, so it prints
only the page it is sent:

```bash
docker compose --profile pdf up -d
```

Then set `PDF_RENDERER_URL=http://gotenberg:3000` in `.env` and restart Inkvoice. To use a
Gotenberg you already run, give it the same flags if other people can edit your templates:
`--chromium-allow-list=^file:///tmp/ --chromium-deny-private-ips --chromium-deny-public-ips
--chromium-disable-javascript`.

## Update Check

| Variable | Default | Description |
|----------|---------|-------------|
| `UPDATE_CHECK` | `true` | Show admins in the sidebar whether a newer Inkvoice release exists, and show everyone the release notes under What's new |

When enabled, the server asks the GitHub API for the latest release of
`pigontech/inkvoice` at most once every 6 hours (once an hour after a failed
attempt) and caches the answer. Browsers never contact GitHub, and the request
carries nothing about your install except the Inkvoice version in the
`User-Agent` header. Owners and admins then see either "Latest" next to the
version in the sidebar or an "Update available" link to the release on GitHub.
Prereleases are ignored.

The same switch feeds **What's new** at the bottom of the sidebar. On the same
schedule, and again right after an upgrade, the server reads the release list
of `pigontech/inkvoice` and shows every signed-in user the notes of the
installed release and the ones before it. Notes of newer releases wait until
you upgrade. A badge counts the releases a user has not opened yet in that
browser; on first use only the installed release counts.

Set `UPDATE_CHECK=false` to switch both requests off; the sidebar then shows
only the installed version and no What's new.

## Logs, Metrics and Errors

All optional.

| Variable | Default | Description |
|----------|---------|-------------|
| `LOG_LEVEL` | `info` in production, `debug` otherwise | How much the server logs: `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. Logs are JSON lines |
| `METRICS_TOKEN` | — | Turns on `/metrics` for Prometheus. A request needs `Authorization: Bearer <token>`. Without the variable the address answers `404` |
| `SENTRY_DSN` | — | Sends server errors to your own Sentry project. Without it nothing is sent. What people typed, their addresses and link tokens are removed before an error leaves the server |
| `SENTRY_RELEASE` | — | The version name that Sentry shows with each error |
| `SLACK_WEBHOOK_URL` | — | Slack incoming-webhook address. Feedback sent from inside the app is copied to that channel |

## Demo Mode

| Variable | Default | Description |
|----------|---------|-------------|
| `DEMO_MODE` | `false` | Enable demo mode with sample data and periodic resets |
| `DEMO_RESET_INTERVAL` | `86400000` | Reset interval in milliseconds (default 24 hours) |

With `DEMO_MODE=true` the admin defaults to **`demo` / `demo`** (no
`ADMIN_PASS` needed), and the login page shows those credentials so visitors can
get in. Leave `ADMIN_USER` and `ADMIN_PASS` unset to pick up that default. The
repo's `docker-compose.yml` passes them through empty so the app decides, but
`.env.example` and the compose snippet in [Getting Started](./getting-started)
set them explicitly, so clear them if you copied either.

The login page only ever advertises the literal `demo` / `demo` pair. If you set
your own `ADMIN_PASS` alongside `DEMO_MODE=true`, no credentials are shown, so
enabling demo mode on an instance that holds real data can never publish its
password.

Visitors can't upload files, because all of them share one account and
everybody would see what one of them uploads until the next reset. That covers
files on invoices, receipts, the logo and the watermark, incoming e-invoices,
every import (CSV files, bank statements, the backup of another app), and
restoring a backup; the API answers `403` with the code `DEMO_UPLOADS_OFF`. The
preview of an import works, and so does its `dry_run`, as they save nothing. The sample data has an invoice
with a file, so they still see how it looks.
