# PEPPOL Transport

Send e-invoices over the PEPPOL network. Inkvoice is **not** an access point:
it is an API client of one, so there is no OpenPeppol membership, no Transport
Infrastructure Agreement and no conformance testing to run.

Sending only: the bundled driver, peppol.sh, can't register your business to
receive PEPPOL documents, so the receiver settings stay hidden while it is
selected. E-invoices you get another way can still be uploaded to the
**E-invoices** inbox.

## What it does

- **Send** invoices and credit notes from the invoice detail view ("Send via
  PEPPOL"), with a delivery state machine: `queued → sending → sent →
  delivered` (or `rejected` / `failed`).
- **Check** whether a customer is reachable on PEPPOL before you send.
- **Track** each delivery from the provider's status callbacks.

A driver that can receive (the `canReceive` flag on the transport) also
unlocks a receiver registration wizard (check, register, confirm KYC) that
never takes over a business already served by another access point. No
bundled driver can receive today.

peppol.sh does not accept a sending company registered in France. French
e-invoicing goes through an approved platform instead (see
[France e-invoicing](./france-e-invoicing.md)).

## Opt-in, off by default

Like the German e-invoicing module, PEPPOL is **disabled by default**. Turn on
e-invoicing under **Settings → E-invoicing** first, which shows the page
**Settings → PEPPOL**. Enable PEPPOL there, then:

1. Pick a **transport provider**. OSS ships the `peppol.sh` driver with
   bring-your-own credentials (environment variables only, never stored in
   the database).
2. Set your **sender identity**: the scheme, which says what kind of number
   it is, and the number itself. Sending works the moment these are set.
3. Optionally enable **auto-send** so every sent invoice is transmitted when
   the customer is reachable.

The page shows the identity that is stored. When its scheme belongs to another
country than your business, a line under it names the one that fits. Up to
version 0.7.1 the page suggested a scheme that is not the usual one in
Austria, Switzerland, the United Kingdom, Italy, Finland and Denmark, so if you
picked yours there, check it once.

The number is checked before a document goes out: its length, and the check
digit where the scheme has one, such as in a Belgian enterprise number. The
sender identity is also your electronic address in the XRechnung, ZUGFeRD and
[PEPPOL files](./e-invoicing.md#peppol-bis-files) that you create while PEPPOL
is on.

A changed identity counts for everything sent from then on, documents that
are waiting or sent again included. The peppol.sh driver passes the change on
to your company at the provider before the next document. The provider wants a
scheme of your own country or an international one, and a VAT number that is
the same as the VAT ID in your business details.

## Environment variables (OSS, self-hosted)

| Variable | Purpose |
|---|---|
| `PEPPOL_SH_API_KEY` | Provider API key; its presence enables the peppol.sh driver |
| `PEPPOL_SH_WEBHOOK_SECRET` | HMAC secret verifying the provider's status callbacks; without it they are refused |
| `PEPPOL_SH_BASE_URL` | Override for sandbox or a self-hosted proxy. Must be https |

To try it without sending anything for real, use a sandbox key (`ps_test_…`)
with `PEPPOL_SH_BASE_URL=https://sandbox.peppol.sh`, and give a customer the
sandbox's test receiver: scheme `0208`, identifier `1234567894`.

## Customer addressing

Each customer stores a receiver identifier in the customer's form,
section **E-invoicing** (`einvoice_receiver_scheme` + `einvoice_receiver_id`). It has a
**Check PEPPOL** button that looks the participant up on the network and caches
the result (24 h TTL). The invoice form warns inline when the selected customer
was last checked as unreachable.

You choose the scheme from a list with the customer's own country first. These
are the usual ones:

| Country | Scheme | Number |
|---|---|---|
| Austria | `9914` | VAT number (UID) |
| Belgium | `0208` | Enterprise number, ten digits |
| Denmark | `0184` | CVR number |
| Finland | `0216` | OVT code |
| France | `0225` | E-invoicing address |
| Germany | `9930` | VAT number (USt-IdNr.) |
| Germany, public sector | `0204` | Leitweg-ID |
| Ireland | `9935` | VAT number |
| Italy | `0211` | VAT number (Partita IVA) |
| Netherlands | `0106` | KVK number |
| Norway | `0192` | Organisation number |
| Poland | `9945` | VAT number (NIP) |
| Spain | `9920` | VAT number (NIF) |
| Sweden | `0007` | Organisation number |
| Switzerland | `9927` | VAT number |
| United Kingdom | `9932` | VAT number |
| Everywhere | `0088` | GLN |

Ask the customer which one they are registered with: a business can have
another one, and many have a GLN. EU VAT numbers include their country prefix
(`DE123456789`), except in Greece.

The number can be typed as it is printed. Spaces go away, dots and hyphens too
where the scheme has none (a Leitweg-ID keeps them), and a number with its
scheme in front, such as `9930:DE123456789`, is taken apart. A Belgian
enterprise number can have the `BE` of the VAT number in front, which goes away
too. Through the API or an import, the names of the Peppol list work as well:
`DE:VAT` is `9930`.

## What goes out with the document

- **Between two German companies** PEPPOL asks for your phone number, email
  address and IBAN, so fill them in under **Settings → Business**.
- **VAT ID**: peppol.sh has no field for a tax number (Steuernummer), so an
  invoice with VAT or an exempt one needs your VAT ID.
- **Buyer reference**: the customer's Leitweg-ID, or the invoice number when
  there is none. Public buyers in Germany need their own Leitweg-ID there.
- **Reverse charge and exempt invoices** carry their VAT category and the
  reason. peppol.sh takes one category per document and has no delivery
  address, so an invoice that mixes such lines with others, and an
  intra-community supply of goods (category K), fail with a message instead of
  going out with the wrong category.

When the provider refuses a document, the transmission panel shows its reason.

## Delivery states

- `queued` / `sending`: ours, not yet accepted by the provider.
- `sent`: the provider accepted the document. Network delivery is still
  pending — `sent` is never `delivered`.
- `delivered` / `rejected`: only ever set by the provider's status callback
  (Message Level Response).
- `failed`: retries exhausted. Backoff is 1m, 5m, 15m, 1h, 6h, 24h; permanent
  errors (4xx other than 408/429) fail immediately. Failed rows can be
  retried from the transmission panel.

Every attempt is recorded (`einvoice_transmission_attempts`) and shown in the
invoice detail panel. Terminal transitions also fire outgoing webhook events:
`einvoice.transmitted`, `einvoice.delivered`, `einvoice.rejected`,
`einvoice.failed`, and `einvoice.received` with a driver that can receive.

## Status webhooks

The provider calls `POST /api/v1/webhooks/peppol` (public, like the payment
gateway webhooks). Verification uses the provider's `X-Peppol-Signature-V2`
header: HMAC-SHA256 over `<timestamp>.<raw body>`, so the timestamp is signed
and must be within 5 minutes; either signature is accepted during a secret
rotation. The legacy body-only `X-Peppol-Signature` is not accepted, since it
gives no replay protection. The event id inside the signed body is the replay
key. A transmission that is already delivered or rejected keeps that status.
Any verification failure returns 401 with no detail. Bodies are capped at 10 MB before
anything touches SQLite.

## Swapping providers

The transport is an adapter: interface in
`packages/backend/src/services/einvoice-transports/types.ts`, drivers in the
same directory, registry selects by the `peppol_transport` setting. A new
provider is one new file plus a settings change — never a refactor.
