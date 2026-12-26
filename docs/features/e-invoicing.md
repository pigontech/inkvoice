# E-Invoicing (E-Rechnung)

German e-invoicing support: emit XRechnung and ZUGFeRD e-invoices, deliver them by email, and
receive incoming e-invoices from suppliers. The output is checked in CI with the official KoSIT
validator and Mustang (see [Conformance](#conformance)). In Germany, receiving e-invoices has been mandatory
for all businesses since **1 January 2025**; sending becomes mandatory in **2027** (businesses
above €800k) and **2028** (all businesses). The duty to send leaves out Kleinunternehmer, invoices of
up to €250, and sales that are exempt under § 4 Nr. 8 to 29 UStG.

## Opt-in module

E-Rechnung is **disabled by default** and invisible unless you turn it on — non-German users
never see the E-Rechnung UI. Enable it under **Settings → E-invoicing**:

- Shows the **E-invoices** panel on every invoice detail view
- Adds the **E-invoices** inbox to the sidebar (`/einvoices`)
- Shows the section **E-invoicing** in the customer form
- Enables auto-attaching the e-invoice to sent invoice emails
- The setting applies immediately after saving, no restart needed

## Formats

| Format | When it is used | Output |
|---|---|---|
| **ZUGFeRD / Factur-X**, profile **EN 16931** | Default (`zugferd`) | CII XML (`factur-x.xml`) embedded in a **PDF/A-3b hybrid PDF** |
| **XRechnung 3.0** (UBL) | Customer has a **Leitweg-ID**, or format set to `xrechnung` | UBL 2.1 XML (no hybrid PDF) |
| **PEPPOL BIS 3.0** | Customer or business format set to `peppol` | UBL 2.1 XML, checked with the BIS Billing rules (see [PEPPOL BIS files](#peppol-bis-files)) |

Resolution order per invoice: **customer format → business setting → ZUGFeRD**. A Leitweg-ID turns
ZUGFeRD into XRechnung.

Set up a [PDF renderer](/guide/configuration#pdf-attachments): then the PDF is your invoice
template in the language of the document. Without one it is a plain layout, in the same language.

## Company requirements

E-invoices take your business profile from **Settings → Business**, the same fields your PDFs
print:

- **Street, postal code, city and country**
- **USt-IdNr.** (`DE` + 9 digits) or, if you have none, the **Steuernummer** (both under Tax
  Registration)
- Company name, email, phone and **IBAN/BIC** (payment instructions in the e-invoice).
  XRechnung also requires a phone number and an email address.

With the module on, **Settings → E-invoicing** names anything still missing there and
holds the **Default format** (ZUGFeRD or XRechnung) and the **Kleinunternehmer (§ 19 UStG)**
switch: a Kleinunternehmer's 0 % lines are emitted as VAT category `E` with the exemption
reason "Umsatzsteuerfrei nach § 19 UStG (Steuerbefreiung für Kleinunternehmer)". The same sentence is
sent as a note, unless your own notes name § 19 already or nothing on the invoice falls under it, such
as a service with reverse charge. An invoice from before Inkvoice 0.9.0 keeps the words it went out with.

**VAT IDs**, yours and your customers', may be typed with spaces, dots or small letters, but need the
country in front (`ATU12345678`). XRechnung and ZUGFeRD leave out a customer's number without it, such as
a tax number from the United States (EIN); your own goes in as your tax number if you have not entered one.
The check names such a number when its country has VAT IDs.

PDFs print the address and bank account from these fields. For an address or account the
fields can't express (an account without an IBAN, say), type the text to print under **Type the
address as it should print** or **Type the bank details as they should print**. E-invoices
keep using the fields. Credit notes print no bank details.

**VAT categories.** With the module on, the tax rate dialog (Settings → Tax) has an EN 16931
VAT category: `S` for 19 % and 7 %, `Z` zero rated, `E` exempt, `AE` reverse charge (§ 13b
UStG), `K` intra-EU supply, `G` export, `O` not subject to VAT. Exempt and reverse-charge
breakdowns carry the exemption reason the standard requires. An invoice with `O` lines leaves
out the VAT IDs (the Steuernummer identifies the seller) and can't mix `O` with other categories.
`K` (intra-EU supply of goods) needs your USt-IdNr, the customer's VAT ID and the service date;
the e-invoice sends the customer's address as the delivery address, so goods shipped to another
address can't be shown yet.

**One tax per line.** EN 16931 (and FatturaPA) allows one VAT rate per line, so an invoice with a
combined tax on a line (such as GST + QST) gets no e-invoice: the panel and the send dialog name
the lines, and the invoice goes out by email without it. Give each of those lines one tax to make
the e-invoice.

**VAT adds up per rate.** The VAT of an e-invoice has to be the rate times the net total, and a
difference of 1.00 or more is rejected. Invoices are calculated that way. Older ones had their VAT
rounded on every line, which can add up to that much on a long invoice (about 160 lines or more):
such an invoice gets no e-invoice, and the panel and the send dialog say why. Open a draft and save
it again to fix it. An issued invoice keeps its amounts: correct it as your country's rules require,
usually with a credit note for the full amount and a new invoice. A credit note keeps the rounding
of its invoice, so it can get no e-invoice either: credit the lines in two or more credit notes, so
that the difference in each stays below 1.00. Send either one without the e-invoice only if the sale
doesn't need one. With tax-inclusive prices the VAT is what the gross total contains, which can be a
cent away from the rate times the net total. E-invoice checks accept that.

Missing or malformed fields do not block emission (sending over PEPPOL does block on errors).
The e-invoice panel lists the errors before you create the e-invoice, and the warnings with them
after **Create**. What is entered on another page has a link to it: your own details in the
settings, the customer's in the customer form. The send dialog lists the errors before an email
goes out, so you can fix them or send without the e-invoice.
Scheduled emails (recurring invoices, auto-bill) leave out an e-invoice with errors and log a
warning.

## Customer e-invoice fields

In the customer form (visible when the module is enabled):

| Field | Purpose |
|---|---|
| **E-invoice format** | Overrides the business default for this customer |
| **Tax number (Steuernummer)** | Kept for your records; EN 16931 has no field for the buyer's tax number. The e-invoice carries the customer's **USt-IdNr.** |
| **Leitweg-ID** | Official ID for public-sector (B2G) customers. Turns ZUGFeRD into XRechnung |
| **Receiver ID / scheme** | The number the customer receives e-invoices under, and what kind of number it is, e.g. `DE123456789` with `9930` for a German VAT number. See [the usual schemes](/features/peppol-transport#customer-addressing) |

## Emitting an e-invoice

1. Mark the invoice as sent (or send it): a draft has a placeholder number, so the panel waits
   until the invoice has its final number.
2. Open the invoice → **E-invoices** panel → **Create**.
3. The invoice is checked against the EN 16931 rules (and the XRechnung rules for XRechnung);
   the XML (and hybrid PDF for ZUGFeRD) is generated and stored as an immutable revision.
4. Download the XML or hybrid PDF from the panel.

What the output contains:

- **Credit notes** (type 381) carry positive amounts and name the corrected invoice and its date
  (BT-25, BT-26). The PDF shows the same amounts with a minus sign.
- A **document discount** is split per VAT rate and lowers each rate's taxable amount.
- **Quantity times unit price** (BT-129, BT-146) makes the line's net amount: a quantity keeps its
  decimals, and a price has as many as that takes, up to ten (eight in FatturaPA, six for a
  seller in France).
- **Buyer reference** (BT-10, mandatory in XRechnung): the customer's Leitweg-ID, otherwise the
  invoice number, with a warning in XRechnung. Between businesses that is enough. Public buyers in
  Germany need their own Leitweg-ID there, so ask them for it.
- **Electronic addresses** (BT-34/BT-49): your PEPPOL ID (**Settings → PEPPOL**, while PEPPOL is on)
  or email, the customer's Leitweg-ID, receiver ID or email. A receiver ID needs its scheme: without one, only a GLN (recognised by
  its check digit) is used, and for any other number the customer's email takes its place, with a
  warning. PEPPOL has no address type for an email, so there the missing scheme is an error.
- **A `#` in your own words** is text, although XRechnung and PEPPOL read it as the start of a code
  in two places. A note such as "Order #1, #2" is sent as `#AAI#Order #1, #2` (AAI: general
  information), and a line of the payment terms that starts with `#` gets a dash in front. The page
  shows both as you typed them. A subject code in a note (`#REG#...`) and a discount written as
  `#SKONTO#TAGE=14#PROZENT=2.00#` on a line of its own stay what they are.
- **[Headings, texts and subtotals](./invoices.md#headings-texts-and-subtotals)** between the items are no
  lines of the e-invoice, since each of those needs a price. A text becomes the note of the item above it
  (BT-127), or a note of the document (BT-22) when it stands above the first one. A heading is the first
  line of that note for each of its items, up to the next heading or subtotal, and a text right below a
  heading goes to the item that follows. Subtotals stay out. FatturaPA has no note for a line, so there
  both are part of the description, and the texts of the document are in `Causale`.
- An **early payment discount** that the invoice [offers](./invoices.md#early-payment-discount-skonto)
  is a sentence in the payment terms (BT-20). When you and your customer are both in Germany and the
  discount is a percentage, the line that German software reads follows it, such as
  `#SKONTO#TAGE=14#PROZENT=2.00#`. If you typed such a line yourself, yours is sent and no second one.
  FatturaPA has the amount and the last day in fields of their own.
- **FatturaPA** (over the [API](/api/invoices#fatturapa)) takes only the letters of Western Europe and
  a limited length for each text. The rest is written another way: `€` as `EUR`, `–` as `-`, `ş` as `s`,
  Greek and Cyrillic in Latin letters. A name or an address that is too long ends at a word.
- **Service date** (Leistungsdatum, § 14 Abs. 4 Nr. 6 UStG), set on the invoice form as one
  date or a period: a date is sent as the actual delivery date (BT-72), a period as the
  invoicing period (BG-14). The hybrid PDF prints it too.
- **Payments** dated up to the invoice date are sent as already paid (BT-113) and taken off the
  amount due (BT-115). What comes later, a payment, a credit note or a write-off, changes neither.
  The page of the hybrid PDF says the same as its XML, also when your template prints it, so it
  shows the invoice as it was issued. The plain invoice and the invoice link show later payments
  and credit notes.

### PEPPOL BIS files

With the format `peppol` the file follows PEPPOL BIS Billing 3.0. It is written like the XRechnung
file, with these differences:

- **Both electronic addresses** have to be on PEPPOL's own list, so an email address can't take their
  place. Yours is the sender identity under **Settings → PEPPOL**, the customer's is the receiver ID,
  or the Leitweg-ID when there is none.
- **Numbers are checked** before the file is made: the length, and the check digit where the scheme
  has one (`0007`, `0088`, `0151`, `0192`, `0208`). VAT IDs go out without spaces and dots.
- **One note**: your notes and the texts above the first item are one note, each on a line of its own.
- **National rules.** The check knows what these countries ask of their sellers: Germany, the
  Netherlands, Italy and Iceland (addresses, contact, IBAN), Denmark (CVR number), Sweden (25, 12 and
  6 %), and the Netherlands again for a credit note, which has to be made from its invoice.
- **Norway**: the invoices of an AS, an ASA or a branch of a foreign company must have the word
  `Foretaksregisteret` on them. For the e-invoice, enter it as your tax number (**Settings →
  Business**). For the paper, add it to your default notes.
- **Greece**: a Greek seller's file needs a number from myDATA, which Inkvoice doesn't have, so it
  can't make a valid one. The number of a Greek customer keeps its prefix `EL`, which is the right one
  on an invoice. The PEPPOL rules that apply from 22 February 2027 refuse it, a known fault of the
  rule files that is
  [corrected but not yet released](https://github.com/ConnectingEurope/eInvoicing-EN16931/issues/532).

The [PEPPOL transport](./peppol-transport.md) sends the invoice's data to your provider, and the
provider writes the file that goes out. The file you download here is the one described above.

### Via API

```http
POST /api/v1/invoices/:id/einvoice/emit
GET  /api/v1/invoices/:id/einvoice/check
GET  /api/v1/invoices/:id/einvoices
GET  /api/v1/invoices/:id/einvoices/:recordId/xml
GET  /api/v1/invoices/:id/einvoices/:recordId/pdf
DELETE /api/v1/invoices/:id/einvoices/:recordId
```

Emit returns the new record's `id`, its `xml` and the validation `issues`. Download the hybrid PDF
from `GET …/einvoices/:recordId/pdf`. Each issue has a stable `code`, an English `message` and,
when the message quotes a value, `params` holding those values. The app shows each issue in
the user's language by its code. `GET …/einvoice/check` returns the same issues without
creating an e-invoice, plus the format and the file an email would attach:
`{ "format": "xrechnung-ubl", "file": "xml", "issues": [...] }` (`file` is `pdf`, `xml`, or
`null` when the format can't be emitted).

## Sending by email

When the module is enabled, **Send** on an invoice emits the e-invoice and attaches it to the
email automatically: a **ZUGFeRD hybrid PDF** for `zugferd`, the **raw XML** for XRechnung.
The send dialog lists the file under **Attachments**, named as this customer gets it (for
example XRechnung XML when they have a Leitweg-ID). Remove it there to send one email without it;
the global switch is the module toggle itself.

## Inbox (receiving)

The **E-invoices** page (`/einvoices`) is a mailbox for incoming e-invoices:

- **Import**: upload XRechnung (UBL) or ZUGFeRD (CII) XML files, or ZUGFeRD / Factur-X hybrid
  PDFs; duplicates (sha256) are rejected
- **Parse**: supplier, document number, issue date and total are extracted automatically, from
  invoices, credit notes and corrections with a minus. An XML that is none of them is stored with
  a note in the parse column
- **Link**: optionally link a document to a customer in your address book
- **Status**: move documents through *inbox → processed → archived*
- **Raw download**: keep the original file for tax archives (8 years, §147 AO)

### Hybrid PDFs

For a ZUGFeRD 2.x or Factur-X PDF, the inbox reads the XML embedded in it (`factur-x.xml`,
`zugferd-invoice.xml` or `xrechnung.xml`, found through the PDF's `EmbeddedFiles` name tree or
its `AF` array) and extracts the same fields as from an XML upload. The PDF itself is stored
unchanged. A PDF without such an XML, such as a scan, is archived as before, with a note in the
parse column.

Received files are untrusted, so the PDF is read in a separate, short-lived process, within
these limits:

| Limit | Value |
|---|---|
| PDF size | 20 MB (the upload limit) |
| Embedded XML, decompressed | 10 MB |
| Object streams, decompressed | 8 MB in total |
| Parsed PDF objects | 200,000 (an invoice has a few hundred) |
| Time | 10 seconds, at most two PDFs at once |

A PDF that exceeds a limit, is encrypted or cannot be parsed is still stored as it is, with the
reason in the parse column.

### Via API

```http
GET    /api/v1/einvoices/inbox
POST   /api/v1/einvoices/inbox/import          (multipart XML or PDF, max 20 MB)
GET    /api/v1/einvoices/inbox/:id
GET    /api/v1/einvoices/inbox/:id/raw
POST   /api/v1/einvoices/inbox/:id/link        ({ customer_id })
POST   /api/v1/einvoices/inbox/:id/status      ({ status: inbox|processed|archived })
DELETE /api/v1/einvoices/inbox/:id
```

## Conformance

`.github/workflows/einvoice-conformance.yml` generates a set of sample invoices with
`scripts/einvoice-samples.ts` (19 %, 19 % + 7 %, discount, reverse charge, credit note,
Kleinunternehmer, Leitweg-ID, zero rated, exempt, export, not subject to VAT, service date,
service period, intra-EU supply, two pages, paid in advance, paid later, small prices, quantities with three
decimals, prices including tax, the last instalment of a quote and its credit note, a receiver ID
with its scheme, 200 lines, an early payment discount, headings and texts between the items, an IBAN from
outside the SEPA area, invoices and credit notes of a business in France, and for PEPPOL also
invoices and credit notes inside Belgium, Denmark, France, Italy, the Netherlands, Norway and Sweden)
and checks them with:

- the **KoSIT validator** with the **XRechnung 3.0.2 configuration**: XRechnung (UBL) and the
  ZUGFeRD XML (EN 16931, CII);
- the **KoSIT validator** with the **PEPPOL BIS configuration 3.0.21**, the version in force since
  17 August 2026. Version 3.1.0 becomes mandatory on 22 February 2027;
- **Mustang**: the ZUGFeRD hybrid PDF (PDF/A-3 via veraPDF, embedded XML, profile), and that
  the amounts add up to the cent. It gets every file twice: in the app's own layout, and as the
  invoice's template printed by [Gotenberg](/guide/configuration#pdf-attachments), and each
  built-in template once more with a logo;
- the **rules of FNFE-MPE for France** (BR-FR, version 1.4.0.04 for CII): the Factur-X XML of a business
  in France. They come compiled from
  [`phive-rules-france`](https://github.com/phax/phive-rules).

To run the same check locally (Java 11+), download the versions pinned in the workflow, then:

```bash
bun run scripts/einvoice-samples.ts samples
java -jar validator-standalone.jar -s xrechnung/scenarios.xml -r xrechnung -o reports samples/*.xml
java -jar validator-standalone.jar -s peppol/scenarios.xml -r peppol -o reports samples/ubl-peppol/*.xml
java -jar Mustang-CLI.jar --action validate --source samples/01-zugferd-19.pdf
java -cp validator-standalone.jar net.sf.saxon.Transform -s:samples/28-zugferd-france-siren-siret.xml -xsl:BR-FR-CII.xslt -o:report.svrl
```

## Storage & retention

- Emitted revisions are stored in `einvoice_documents` (XML + optional PDF + sha256 hash).
- Incoming files are stored in `einvoice_inbox` with their original bytes.
- Deleting an emitted revision is possible but **not recommended** — e-invoices must be kept
  for tax purposes for 8 years (§147 AO).
