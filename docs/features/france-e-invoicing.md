# France E-Invoicing (Factur-X)

French e-invoicing support: create **Factur-X** e-invoices (EN 16931 profile) with French
business identifiers (SIREN and SIRET), the notes a French invoice needs and the
franchise-en-base exemption. Delivering them over the French network through an approved
platform (plateforme agréée, PA) is **planned, not available yet**. In France, **all
businesses** have to be able to receive e-invoices since **1 September 2026**. Issuing them
is mandatory since that day for grandes entreprises and ETI, and from **1 September 2027**
for PME, TPE and micro-entreprises.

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
inside), and you upload it to your platform yourself. Platforms also check rules of their
own for France. The French sample invoices are checked
[in CI](./e-invoicing.md#conformance) with version 1.4.0.04 of the rules that FNFE-MPE
publishes for this kind of file. Your platform has the last word.

## Set up your business

With France as the country of your business, **Settings → E-invoicing** has a card
**France**:

- **Your SIREN**, 9 digits.
- **What you invoice:** services, goods, or both. It stands on every invoice you issue from
  then on, as `Nature des opérations : …`, and in the e-invoice. With goods and services you
  can change it on each invoice.
- **I charge no VAT**, for the [franchise en base](#franchise-en-base-de-tva).
- **Notes on late and early payment.** An invoice to a business has to name the fixed 40 €
  for recovery costs, the penalties for paying late, and the discount for paying early or
  that there is none. Switch them on, and the fields are filled with a proposal in French.
  Change what your own terms say differently, and save.

From then on the texts stand in French under the payment terms of every invoice you issue,
whatever its language, and in the e-invoice. If your notes or payment terms have such
sentences already, take them out there, or the invoice has them twice.

- An invoice keeps the texts it was issued with. Invoices from before stay as they are.
- An invoice with an [early payment discount](./invoices.md#early-payment-discount-skonto)
  names that instead of saying that there is none. When it has VAT, it also says that your
  customer deducts only the VAT on what they pay. With that sentence you need no credit note
  for the discount. Empty the field if you send credit notes instead.
- A credit note has the notes in its e-invoice only.
- Templates you edited or made yourself need a [line for the texts](/TEMPLATE_VARIABLES#notes-of-an-invoice-from-france).
- PEPPOL files don't have the notes. The rules of that network allow only one note.

Ask your accountant whether the proposals fit your terms.

## Factur-X output

Factur-X (ZUGFeRD 2.2 / EN 16931) is one of the formats the French mandate accepts, and
Inkvoice emits it as a hybrid PDF. Set up a [PDF renderer](/guide/configuration#pdf-attachments): then the PDF is your invoice
template in the language of the document. Without one it is a plain layout, in the same language.

In the XML, the French business identifiers use the
ICD codes for SIRENE (`0002`) and SIRET (`0009`):

| Identifier | Factur-X field | Scheme | When |
|---|---|---|---|
| Buyer **SIREN** (9 digits) | Buyer legal registration (BT-47) | `0002` | When the customer has one |
| Buyer **SIRET** (14 digits) | Buyer identifier (BT-46) | `0009` | When the customer has one |
| Your **SIREN** | Seller legal registration (BT-30) | `0002` | When you entered it in the settings |

What else the file of a business in France has:

| What | Factur-X field | Values |
|---|---|---|
| Kind of operation | Business process (BT-23) | `S1` services, `B1` goods, `M1` both |
| Notes | Invoice note (BT-22) with its subject code (BT-21) | `PMT` recovery costs, `PMD` late payment, `AAB` early payment |
| VAT total in euro, on an invoice in another currency | BT-111, with BT-6 | At the exchange rate of the invoice, when your reporting currency is the euro |

The rate is the one on the invoice. French VAT law wants the one the European Central Bank
publishes, so check a rate you typed yourself.

### What the check warns about

When you create the e-invoice, Inkvoice warns about things that French platforms refuse:
missing notes or kind of operation, a SIREN without 9 digits, a SIRET that doesn't start
with the SIREN, a missing electronic address, an invoice number with other characters
than letters, digits and `+ - _ /` or with more than 35 of them, a VAT rate that is none
in France, a due date before the invoice date, a credit note without its invoice, and
another currency without a rate. They are warnings: you get the file all the same.

## Customer SIREN and SIRET fields

The customer form (e-invoice section) has two French fields:

| Field | Purpose |
|---|---|
| **SIREN (France)** | Identifies a French business buyer in the Factur-X XML. 9 digits, e.g. `123456789` |
| **SIRET (France, optional)** | 14-digit establishment number, only needed if the buyer addresses a specific site, e.g. `12345678900012` |

Emission reports a validation warning when a French buyer has no SIREN.

## Franchise en base de TVA

Businesses under the franchise en base de TVA regime are exempt from VAT (article 293 B du
CGI). **I charge no VAT** in the card **France** of the settings marks your
zero-VAT invoices as exempt in the Factur-X XML:

- Zero-VAT lines are emitted with tax category **E** instead of **Z**.
- The VAT breakdown carries the exemption reason `TVA non applicable, article 293 B du CGI`, the words
  that the CGI prescribes. An invoice from before Inkvoice 0.9.0 keeps `art.` in it.

If your notes or the name of your tax already name the article, 293 B du CGI or L. 233-3 du CIBS,
Inkvoice doesn't add the sentence a second time.
