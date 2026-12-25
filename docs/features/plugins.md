# Plugins

Inkvoice ships optional features as **plugins**: statically compiled-in,
official modules an admin can enable or disable under **Settings → Plugins**.
The official plugins are Time Tracking and Bank statements.

## Managing plugins

- Open **Settings → Plugins** (admin only). Each plugin lists its name,
  description, and an Enable/Disable toggle.
- Disabling a plugin hides its sidebar entry and its pages, and its API
  answers 404. Its data is kept; re-enabling restores everything.
- Plugins are on or off per install. Nothing is downloaded at runtime.

## The plugin catalog

The list of plugins you see under **Settings → Plugins** comes from a public
plugin catalog at `https://inkvoice.app/plugins/catalog.v1.json`. The catalog
carries each plugin's name, description, availability and latest version, so
the tab can also describe plugins that are planned or ship only with
Inkvoice Cloud.

- The app fetches the catalog **server-side**, on a 6 hour TTL. Your browser
  never talks to inkvoice.app directly; the server fetches the catalog from
  one URL and demand votes from another.
- A snapshot of the catalog ships with the app, so the Plugins tab works even
  with no internet at all. The remote catalog only ever improves on it.
- **Turning it off**: click **Turn off catalog sync** at the foot of the
  Plugins tab (it sets the `plugin_catalog_url` setting to an empty string).
  This stops all catalog egress, including demand votes for planned plugins.
  The tab then shows the bundled snapshot only, and **Turn on catalog sync**
  brings the default catalog back.
- When a plugin shows an update, it means a newer version of that plugin
  exists in a newer release of Inkvoice: upgrade Inkvoice to get it. Plugins
  are never updated in place.

A plugin can be blocked from enabling for five reasons:

| `blockedReason` | What it means for you |
|---|---|
| `null` | The enable switch works. |
| `planned` | The plugin does not exist yet. Vote for it if you want it built. |
| `cloud_only` | The plugin ships with Inkvoice Cloud only, not the self-hosted app. |
| `requires_feature` | The plugin needs a plan feature this install does not have. |
| `requires_app_upgrade` | This build of Inkvoice predates the plugin. Upgrade the app first. |

## Time Tracking

Track time against projects and turn unbilled hours into draft invoices.

- **Projects** group time by client work. A project can be linked to a
  customer with a default hourly rate. Project management is admin-only. An
  archived project leaves the timer and the project list until **Show
  archived** is on.
- **Rates**: an hour costs what its entry says, otherwise the rate of the
  project, otherwise the rate of the customer, otherwise nothing. Admins set a
  customer's rate on the customer's page. A new rate counts for every hour that
  isn't billed yet, also for past ones; billed hours keep theirs.
- **Timer**: start/stop a personal timer from the Time Tracking page. One
  running timer per user.
- **Entries**: manual or timer-captured time with duration, rate, and
  billable flag. Non-admin users see and edit only their own entries;
  admins see and manage all entries. The list filters by project, user (admins)
  and period, such as this week or last month.
- **Week**: the second tab of the page is a timesheet with a row per project and a
  column per day, for your own time. Type `1.5`, `1:30` or `90m` into a cell; it
  is saved when you leave it, and stays red with the reason when it could not be
  saved. Tab, the arrow keys and Enter move between the cells, Esc takes back what
  you typed, and an emptied cell deletes its entry. **Copy last week's projects**
  brings last week's rows over, without their hours. A cell with several entries
  shows their sum and opens the list of them, as Shift+Enter does for every cell.
  Billed hours can't be changed. The week starts on the day that is usual in the
  **Region** of your settings, and a phone shows one day at a time.
- **Days without a time**: hours typed into the week, or added without a start
  time, belong to their day in every time zone. They have no start time, and
  invoices, filters and totals go by the day.
- **Import**: admins can bring in time from a CSV, with **Harvest** and
  **FreshBooks** as ready choices. The preview shows how many entries, hours,
  customers and projects it adds, and you pick the account each person's
  entries belong to. Hours such as `1.5`, `1:30`, `1h 30m` and `90 minutes` are
  read, also with the words in German, French, Spanish and Turkish. When every
  date in the file can be read both ways, such as `05/12/2026`, your date format
  decides, or your region if the format starts with the year, and the preview
  says how such a date is read. Importing the same file again adds nothing. See
  [Migrate from Harvest](/guide/migrate-from-harvest) and
  [Migrate from FreshBooks](/guide/migrate-from-freshbooks).
- **Summary**: per-project totals (total, billable, unbilled time and value).
- **Invoice from unbilled time**: pick a customer and a period to create a
  draft invoice from unbilled billable time. Choose one line per project and
  rate, or one per time entry with its day and description. Both come to the
  same hours, and the service date covers the days worked.
  The period takes in whole days in your time zone, the last one included.
  Requires invoice creation permission. Entries are marked billed and linked
  to the invoice. Only the description of a billed entry can still be changed;
  deleting the invoice frees its hours again.

## Bank statements

Import a file from your bank and record the payments in it on your invoices. The
plugin is off until an admin turns it on under **Settings → Plugins**; it then adds
**Bank** to the sidebar. Click **Import file** there.

These formats work, up to 5 MB and 5,000 transactions a file:

| Format | Where it comes from |
|---|---|
| CAMT.053 (`.xml`) | Banks in Europe |
| OFX (`.ofx`, `.qfx`) | Banks in North America and the United Kingdom, also for cards |
| CSV | Nearly every bank |

MT940, PDF and Excel files can't be read. Export CSV instead.

**A CSV looks different at every bank.** Inkvoice recognizes how the file is
written (character set, separator, decimal sign, date order) and what is in its
columns, and shows how it reads the first rows. Check it and correct what is wrong:
the date and the amount are needed, or one column for money in and one for money
out. When the amounts have no minus and another column says which way the money went
("Af" and "Bij", "S" and "H", "DR" and "CR"), choose **In or out** for it. What you
choose is remembered for the next file with the same header row. Rows that can't be
read are named by their line number.

**What is recorded right away.** A payment that names the invoice number and pays
exactly what the invoice has left open, in its currency, is recorded with its date.
The reduced amount of an
[early payment discount](./invoices.md#early-payment-discount-skonto) that the
invoice offers does the same when it was booked by the last day.

**Everything else waits under To do**, with a suggestion where there is one: by the
invoice number in the text, by amount and customer name, or by the amount alone. A
suggestion is never recorded without your click.

- **Record payment** or **Choose invoice** opens the payment. Search by number,
  customer or amount. You can record a part of the money, or more than is open; the
  rest stays on the invoice as an overpayment.
- One transfer can pay several invoices of the same customer. They become
  [one payment](./payments.md#one-payment-for-several-invoices) in Inkvoice.
- When a payment of the same amount was entered by hand around that day, the line
  says so. Click **It is the same**, and nothing is recorded twice.
- **Ignore** puts a line aside. **Take back** under **Ignored** returns it.
- Deleting the payment opens the line again.

**Money that went out** is only listed when you tick it at the import. It has its
own tab, where **Make an expense from this** opens the expense form filled in. The
amount is what you paid, so when you pick a tax there, it is taken out of it.

Bookings that the bank has only noted are left out until a later file has them.
Files may overlap, and the same file can be imported again: what is there already
is skipped. Tick **Email a confirmation to each customer** to send a
[payment confirmation](./payments.md#payment-confirmations) for every payment
that is recorded.

**What is kept.** Inkvoice does not keep the file, so keep the bank's original for
as long as the tax law of your country asks. The name, account number and text of a
line are deleted 90 days after you book or ignore it, or 12 months after the upload
if it is still open. Only the first and last characters of an account number are
stored. Deleting a file takes its lines out of the list; payments and expenses stay.
A payment keeps the text as its reference, and an expense the name and the text.
On your own server you are responsible for this data, and your backups keep it
longer.

Needs the permission to edit invoices, and for expenses the one to create them. For
API tokens see [Integrations](../api/integrations.md).

## Planned plugins

The catalog also lists plugins that are **planned**: they are not built yet, so
they have no switch. If you would use one, open it and click **I want this**, or
vote on [inkvoice.app/plugins](https://inkvoice.app/plugins). The votes help us
decide what to build next.

| Plugin | What it would do |
|---|---|
| Accounts Payable | Vendors, bills and purchase orders alongside what you invoice. |
| Mac Timer | Start and stop your timer from the menu bar of your Mac. |
| Mollie Payments | iDEAL, Bancontact and card payments with your own Mollie account. |

## API

Plugin endpoints live under `/api/v1/plugins/<plugin-id>/...` and require
authentication (session JWT or API token). Notes for integrators:

- `GET /api/v1/plugins` lists the catalog with per-install enablement.
- `PUT /api/v1/plugins/:id` toggles a plugin (admin only).
- `GET /api/v1/plugins/catalog` returns the full catalog view, merged with
  this install's state (any authenticated user).
- `POST /api/v1/plugins/catalog/refresh` forces a catalog re-sync, ignoring
  the TTL (admin only).
- `POST /api/v1/plugins/catalog/vote` registers interest in a planned plugin
  (any authenticated user).
- Scoped API tokens (tokens with an explicit scope list) cannot reach the
  management routes above. A `plugins:<id>:read` or `plugins:<id>:write` scope
  opens that plugin's own routes below `/api/v1/plugins/<id>/`, see
  [Integrations](/api/integrations#_3-scopes). Unscoped API tokens act as their
  owner and can access every plugin endpoint.
