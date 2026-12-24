# France E-Invoicing (Factur-X)

French e-invoicing support: emit EN 16931-compliant **Factur-X** e-invoices with French
buyer identifiers (SIREN and SIRET) and the franchise-en-base exemption. Delivering them
over the French network through an approved platform (plateforme agréée, PA) is
**planned, not available yet**. In France, receiving e-invoices becomes mandatory for
**all businesses** on **1 September 2026**; issuing becomes mandatory on
**1 September 2026** for grandes entreprises and ETI, and on **1 September 2027** for PME,
TPE and micro-entreprises.

## Mandate dates

| Who | Receive | Issue |
|---|---|---|
| All businesses | 1 September 2026 | see below |
| Grandes entreprises and ETI | 1 September 2026 | 1 September 2026 |
| PME, TPE and micro-entreprises | 1 September 2026 | 1 September 2027 |

## Delivery through an approved platform: planned

French e-invoices must be exchanged over the public network through an immatriculated
PA. Inkvoice does not deliver through a PA yet, in the self-hosted app or on Inkvoice
Cloud. A managed delivery path through Qonto, an approved platform, is planned for
Inkvoice Cloud; this page will say when it is available.

Until then, Inkvoice produces the Factur-X hybrid PDF (PDF/A-3 with the EN 16931 XML
inside), but French platforms also check rules of their own, and Inkvoice does not cover
all of them yet. Ask your platform before you rely on the file.

## Factur-X output

Factur-X (ZUGFeRD 2.2 / EN 16931) is one of the formats the French mandate accepts, and
Inkvoice emits it as a hybrid PDF. In the XML, the French business identifiers use the
ICD codes for SIRENE (`0002`) and SIRET (`0009`):

| Identifier | Factur-X field | Scheme | When |
|---|---|---|---|
| Buyer **SIREN** (9 digits) | Buyer legal registration (BT-47) | `0002` | When the customer has one |
| Buyer **SIRET** (14 digits) | Buyer identifier (BT-46) | `0009` | When the customer has one |
| Your **SIREN** | Seller legal registration (BT-30) | `0002` | When the `france_sender_siren` setting is set |

## Customer SIREN and SIRET fields

The customer form (e-invoice section) has two French fields:

| Field | Purpose |
|---|---|
| **SIREN (France)** | Identifies a French business buyer in the Factur-X XML. 9 digits, e.g. `123456789` |
| **SIRET (France, optional)** | 14-digit establishment number, only needed if the buyer addresses a specific site, e.g. `12345678900012` |

Emission reports a validation warning when a French buyer has no SIREN.

## Franchise en base de TVA

Businesses under the franchise en base de TVA regime are exempt from VAT (article 293 B du
CGI). The **Franchise en base** toggle in Settings (`einvoice_franchise_fr`) marks your
zero-VAT invoices as exempt in the Factur-X XML:

- Zero-VAT lines are emitted with tax category **E** instead of **Z**.
- The VAT breakdown carries the exemption reason `TVA non applicable, article 293 B du CGI`, the words
  that the CGI prescribes. An invoice from before Inkvoice 0.8.0 keeps `art.` in it.
