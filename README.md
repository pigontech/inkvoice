<div align="center">

<img src="./docs/branding/inkvoice-lockup-auto.svg" alt="Inkvoice" width="320">

### Open-source invoicing for freelancers and small teams

Create invoices, get paid online, track expenses, and own your data, all from a single small container.

[![CI](https://github.com/pigontech/inkvoice/actions/workflows/ci.yml/badge.svg)](https://github.com/pigontech/inkvoice/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**[Live Demo](https://demo.inkvoice.app) · [Documentation](https://docs.inkvoice.app) · [Inkvoice Cloud](https://cloud.inkvoice.app) · [Website](https://inkvoice.app)**

<img src="./docs/screenshots/01-dashboard.png" alt="Inkvoice dashboard" width="860">

</div>

Inkvoice is open-source invoicing software under the MIT license that you host yourself. It is made for freelancers and small teams: send invoices and quotes, get paid online with Stripe and PayPal, track expenses and run reports. It runs as one Docker container and keeps all data in one SQLite file on your own server. If you would rather not run a server, the hosted version is [Inkvoice Cloud](https://cloud.inkvoice.app). The [iOS](https://apps.apple.com/app/id6821815185) and [Android](https://play.google.com/store/apps/details?id=com.pigontech.inkvoice) apps work with both.

## At a glance

| | |
|---|---|
| License | MIT |
| Stack | TypeScript: Bun, Hono and React |
| Database | SQLite, one file |
| Containers | One Docker image for amd64 and arm64 (`ghcr.io/pigontech/inkvoice`) |
| RAM at idle | About 50 to 100 MB |
| UI languages | English, German, French, Spanish and Turkish |
| Online payments | Stripe (cards, SEPA Direct Debit on euro invoices) and PayPal |
| E-invoice formats | XRechnung 3.0, ZUGFeRD / Factur-X (EN 16931), PEPPOL BIS Billing 3.0 |
| E-invoice sending | PEPPOL, through your own peppol.sh account (opt-in, send only) |
| Mobile apps | [iOS](https://apps.apple.com/app/id6821815185) and [Android](https://play.google.com/store/apps/details?id=com.pigontech.inkvoice) |
| Hosted option | [Inkvoice Cloud](https://cloud.inkvoice.app) |
| Demo | [demo.inkvoice.app](https://demo.inkvoice.app), sign in with `demo` / `demo` |

## Features

**Invoicing**
- Invoices, quotes and pro forma invoices that convert to invoices, recurring invoices and credit notes
- Customizable PDF templates (Mustache HTML), and documents and emails in your customer's language
- Headings, texts and subtotals between the items, [custom fields](https://docs.inkvoice.app/features/custom-fields), and files on invoices
- [Optional lines in quotes](https://docs.inkvoice.app/features/quotes#optional-lines): customers tick what they want and accept online
- Multi-currency with live exchange rates, tax rates, and more than one tax on a line (for example GST and QST)
- Service date or period, early payment discount (Skonto), consolidated invoices and batch actions
- [E-Rechnung](#e-invoicing-e-rechnung-xrechnung-zugferd-factur-x): XRechnung 3.0 and ZUGFeRD / Factur-X (EN 16931), checked in CI with the official KoSIT validator and Mustang
- [PEPPOL](https://docs.inkvoice.app/features/peppol-transport) sending through your own peppol.sh account (opt-in, send only)

**Getting paid**
- A public link for each invoice with Stripe and PayPal checkout, and partial payments
- Saved cards and SEPA mandates with auto-billing for recurring invoices
- Read receipts: see when a customer opens an invoice
- Bank files (CAMT.053, OFX or CSV) that find their invoices, and one payment for several invoices
- Automatic reminders and account statements, and a [client portal](https://docs.inkvoice.app/features/customers#client-portal) with messages

**Expenses and reports**
- Expenses with receipts, categories and billable expenses, recurring ones for rent or hosting, and mileage
- Reports: tax summary, receivables aging, payment times by customer, quote results, profit and loss, revenue by customer and by product, expenses by category, currency breakdown and cash-flow forecast, each with CSV export
- Accounting export for QuickBooks Online, Xero and DATEV

**Moving from another app**
- The backup of [Invoice Ninja](https://docs.inkvoice.app/guide/migrate-from-invoice-ninja), [Crater](https://docs.inkvoice.app/guide/migrate-from-crater) or [InvoiceShelf](https://docs.inkvoice.app/guide/migrate-from-invoiceshelf) in one step, with the totals compared before anything is saved
- CSV files of [Harvest](https://docs.inkvoice.app/guide/migrate-from-harvest) and [FreshBooks](https://docs.inkvoice.app/guide/migrate-from-freshbooks), with your tracked hours, and guides for [InvoicePlane](https://docs.inkvoice.app/guide/migrate-from-invoiceplane) and [Akaunting](https://docs.inkvoice.app/guide/migrate-from-akaunting)
- CSV import of customers, invoices, products and expenses from any other app

**Team and integrations**
- Multiple users with Owner, Admin, Accountant, External accountant and Viewer roles, and an activity log
- Single sign-on with any OIDC provider (Keycloak, Authentik, Authelia, Entra ID and others)
- [Two-factor sign-in](https://docs.inkvoice.app/features/two-factor) with an authenticator app and recovery codes
- REST API with scoped API tokens, [signed webhooks](https://docs.inkvoice.app/api/webhooks), and an [MCP server](https://docs.inkvoice.app/api/mcp) for AI assistants
- [Plugins](https://docs.inkvoice.app/features/plugins), such as the official Time Tracker and Bank statements

**Deployment**
- One container with one SQLite database: back it up with [one command](https://docs.inkvoice.app/guide/deployment#backups) while the app runs, or download it from the app
- Guides for Docker, Docker Compose, Dokploy, Coolify, Unraid and Umbrel, with Nginx and Caddy examples
- Dark mode and a responsive layout

## E-invoicing (E-Rechnung, XRechnung, ZUGFeRD, Factur-X)

[![E-invoice conformance](https://github.com/pigontech/inkvoice/actions/workflows/einvoice-conformance.yml/badge.svg)](https://github.com/pigontech/inkvoice/actions/workflows/einvoice-conformance.yml)

Inkvoice creates XRechnung 3.0 (UBL) and ZUGFeRD / Factur-X (EN 16931 profile, PDF/A-3 hybrid) e-invoices from normal invoices. The module is opt-in and off by default.

- Every change to the e-invoice code is checked in CI with the official KoSIT validator (XRechnung configuration 3.0.2) and Mustang. The run of 22 December 2026 accepted 33 of 33 sample files, and all 17 hybrid PDFs were valid.
- Covered by the CI samples: 19 % and 7 % VAT, zero rated, exempt, export, not subject to VAT, intra-EU supplies of goods (delivered to the customer's address), reverse charge, Kleinunternehmer (§ 19 UStG), document discounts, credit notes, and a service date or service period.
- Customers with a Leitweg-ID get XRechnung automatically. The e-invoice is attached to the invoice email, and the send dialog warns when it misses something.
- With a PDF renderer configured (`PDF_RENDERER_URL`), the hybrid PDF shows your invoice template. Without one, or if it fails, Inkvoice uses its built-in layout. The CI check covers the built-in layout.
- Received XRechnung and ZUGFeRD XML files and ZUGFeRD / Factur-X PDFs can be imported into an inbox.
- PEPPOL: an opt-in [transport](https://docs.inkvoice.app/features/peppol-transport) sends e-invoices over the PEPPOL network through your own peppol.sh account. It sends only.

The validators check the file format. They are not a legal or tax certification. Details: [e-invoicing docs](https://docs.inkvoice.app/features/e-invoicing).

> Inkvoice erstellt E-Rechnungen als XRechnung 3.0 (UBL) und ZUGFeRD / Factur-X (Profil EN 16931), und jede Änderung am E-Rechnungs-Code wird in der CI mit dem offiziellen KoSIT-Validator geprüft. Mehr dazu: [E-Rechnung mit Inkvoice](https://inkvoice.app/de/e-rechnung).

## Quick start

```bash
docker run -d --name inkvoice \
  -p 3000:3000 \
  -v invoice-data:/app/data \
  --memory 512m \
  -e JWT_SECRET="$(openssl rand -base64 48)" \
  -e ADMIN_PASS="change-me-please" \
  -e COOKIE_SECURE=false \
  ghcr.io/pigontech/inkvoice:latest
```

Open [http://localhost:3000](http://localhost:3000) and sign in as `admin`.

For Dokploy, Coolify, HTTPS and configuration, see the [docs](https://docs.inkvoice.app/guide/deployment). Prefer not to self-host? Use [Inkvoice Cloud](https://cloud.inkvoice.app).

## How Inkvoice compares

Other open-source or source-available invoicing apps you can host yourself:

| | License | Stack | Database | Typical deployment | Hosted by the project |
|---|---|---|---|---|---|
| **Inkvoice** | MIT | TypeScript (Bun, Hono, React) | SQLite | One Docker container | Yes, Inkvoice Cloud |
| [InvoiceShelf](https://github.com/InvoiceShelf/InvoiceShelf) | AGPL-3.0 | PHP 8.4, Laravel | MySQL or MariaDB, PostgreSQL, SQLite | Docker Compose or a PHP web server | No, self-hosted only |
| [Invoice Ninja](https://github.com/invoiceninja/invoiceninja) | Elastic License 2.0 (source-available) | PHP 8.2+, Laravel | MySQL | Docker, a server or VM, Cloudron, Softaculous and others | Yes, invoiceninja.com |
| [InvoicePlane](https://github.com/InvoicePlane/InvoicePlane) | MIT | PHP 8.2+, CodeIgniter 3 | MariaDB | A PHP web server, or a container with MariaDB | No, self-hosted only |
| [SolidInvoice](https://github.com/SolidInvoice/SolidInvoice) | MIT | PHP 8.4, Symfony | SQLite, MySQL or MariaDB, PostgreSQL | Docker, a single binary, Homebrew or Helm | Yes, with a free plan |

Pick another tool over Inkvoice when:

- **InvoiceShelf:** you prefer PHP and Laravel, want several companies in one install, or want to run on MySQL or PostgreSQL.
- **Invoice Ninja:** you want desktop apps for macOS, Windows and Linux as well as mobile apps, and the Elastic License 2.0 terms fit how you use it.
- **InvoicePlane:** you already run PHP and MariaDB on a web server, such as shared hosting, and want projects and tasks built in.
- **SolidInvoice:** you need more payment gateways (Authorize.Net, Klarna and others through Payum), a GraphQL API, or a single self-contained binary.

Checked on 2026-12-16 against each project's own repository: the license file and README of [InvoiceShelf](https://github.com/InvoiceShelf/InvoiceShelf/blob/3.x/README.md) (and [invoiceshelf.com](https://invoiceshelf.com)), [Invoice Ninja](https://github.com/invoiceninja/invoiceninja/blob/v5-stable/README.md) (database from its `.env.example`), [InvoicePlane](https://github.com/InvoicePlane/InvoicePlane/blob/develop/README.md) (database from its [installation guide](https://github.com/InvoicePlane/InvoicePlane/blob/develop/.github/docs/INSTALLATION.md), hosting from [invoiceplane.com](https://www.invoiceplane.com/about)) and [SolidInvoice](https://github.com/SolidInvoice/SolidInvoice/blob/3.2.x/README.md); PHP and framework versions from each `composer.json`. Corrections are welcome in an issue.

## FAQ

**Is Inkvoice really free?**
Yes. The self-hosted app is MIT-licensed, so you can use, change and host it at no cost. There is no license key and no per-seat pricing. Inkvoice Cloud, the hosted version, has its own [plans](https://inkvoice.app/#pricing).

**Can I self-host Inkvoice with Docker?**
Yes. Inkvoice ships as one Docker image that serves the app and the API, with all data in one SQLite file in the `/app/data` volume. The [quick start](#quick-start) runs it with one command, and the [deployment guide](https://docs.inkvoice.app/guide/deployment) covers Docker Compose, Dokploy, Coolify, Unraid, Umbrel and reverse proxies.

**Does Inkvoice support XRechnung and ZUGFeRD?**
Yes. Turn on the optional e-invoicing module and Inkvoice creates XRechnung 3.0 (UBL) files and ZUGFeRD / Factur-X hybrid PDFs (EN 16931 profile, PDF/A-3) from your normal invoices, and customers with a Leitweg-ID get XRechnung automatically. Every change to the e-invoice code is checked in CI with the official KoSIT validator and Mustang, and you can import the XRechnung and ZUGFeRD files you receive into an inbox.

**How is Inkvoice different from Invoice Ninja or InvoiceShelf?**
Inkvoice is written in TypeScript (Bun, Hono, React) instead of PHP, runs as one container with SQLite and uses about 50 to 100 MB of RAM at idle. Invoice Ninja is source-available under the Elastic License 2.0 and has desktop apps. InvoiceShelf is AGPL-3.0 and runs on Laravel with MySQL, PostgreSQL or SQLite. See [How Inkvoice compares](#how-inkvoice-compares).

**Can I move my data from Invoice Ninja, Crater or InvoiceShelf?**
Yes. Inkvoice reads the backup file of these three apps and brings customers, products, invoices, payments, quotes, recurring invoices and expenses across. It compares the counts and totals with the backup before it saves anything. For Harvest and FreshBooks it reads their CSV files, and there are guides for InvoicePlane and Akaunting in the [docs](https://docs.inkvoice.app/guide/).

**Is there a hosted version?**
Yes. [Inkvoice Cloud](https://cloud.inkvoice.app) is built on this open-source code and runs it for you, with no server to maintain. You can export your data and [move to a self-hosted install](https://docs.inkvoice.app/guide/move-from-cloud) at any time.

**Is there a mobile app?**
Yes, for [iOS](https://apps.apple.com/app/id6821815185) and [Android](https://play.google.com/store/apps/details?id=com.pigontech.inkvoice). The apps sign in to Inkvoice Cloud or to your own server.

## Development

```bash
bun install
bun run dev
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) and the [architecture overview](./docs/ARCHITECTURE.md).

## Community

Ask questions and share ideas in [Discussions](https://github.com/pigontech/inkvoice/discussions), report bugs in [issues](https://github.com/pigontech/inkvoice/issues), and report security problems privately as described in [SECURITY.md](./SECURITY.md).

## License

Code is [MIT](./LICENSE). The Inkvoice name and logos are trademarks, see [TRADEMARK.md](./TRADEMARK.md).
