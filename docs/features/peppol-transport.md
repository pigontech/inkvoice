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

Like the German e-invoicing module, PEPPOL is **disabled by default** and
invisible until enabled. Enable it under **Settings → PEPPOL**, then:

1. Pick a **transport provider**. OSS ships the `peppol.sh` driver with
   bring-your-own credentials (environment variables only, never stored in
   the database).
2. Set your **sender identity** (EAS scheme + identifier). Sending works the
   moment these are set.
3. Optionally enable **auto-send** so every sent invoice is transmitted when
   the customer is reachable.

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

Each customer stores a receiver identifier under **Customers → E-Rechnung**
(`einvoice_receiver_scheme` + `einvoice_receiver_id`). The customer form has a
**Check PEPPOL** button that looks the participant up on the network and caches
the result (24 h TTL). The invoice form warns inline when the selected customer
was last checked as unreachable.

## What goes out with the document

- **Between two German companies** PEPPOL asks for your phone number, email
  address and IBAN, so fill them in under **Settings → Business**.
- **VAT ID**: peppol.sh has no field for a tax number (Steuernummer), so an
  invoice with VAT or an exempt one needs your VAT ID.
- **Buyer reference**: the customer's Leitweg-ID, or the invoice number when
  there is none.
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
