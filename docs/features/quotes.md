# Quotes

Send quotes (estimates) to potential clients before creating an invoice.

## Quote Lifecycle

```
Draft → Sent → Accepted → Converted to Invoice
                 ↓
              Rejected or expired
```

### Statuses

| Status | Description |
|--------|-------------|
| **Draft** | Quote is being prepared |
| **Sent** | Quote has been published and optionally emailed |
| **Accepted** | Client accepted the quote |
| **Rejected** | Client declined the quote |
| **Expired** | The last valid day is over and nobody answered |
| **Converted** | An invoice was made from the quote |

## Creating a Quote

Click **New quote** on the Quotes page. The form works like the invoice form: pick a customer,
add items, with [headings, texts and subtotals](./invoices.md#headings-texts-and-subtotals) between them
if you like, with [bold text, links and lists](./invoices.md#bold-links-and-lists) when you turned
that on, and choose how long the quote is valid (no end date, 14 to 90 days, or a date you
pick). A new quote starts with the validity and note set under **Settings › Invoicing › Quote
defaults**. The quote saves itself as a draft once it has a customer and an item, with a live preview
beside the form. **Send quote** emails it to the customer, and **Discard** deletes a new draft.
The send dialog works as for [invoices](./invoices.md#sending-by-email): it opens with the
email as it will go out, in the language of the quote, else of the customer, else of your **Region**
setting, takes copies under **Cc** and hidden copies under **Bcc**, links to the
quote online and, when the server has a PDF renderer, attaches the quote as a PDF.
**Prices include tax** above the items works as on invoices. **More options** holds the quote
number (leave it empty for the next number in your sequence), the service date or period, the
currency, language, template and tags.

Converting a quote to an invoice carries its tax-inclusive pricing, service date and tags over.

## Optional Lines

Tick **Optional** under an item to let the customer decide whether to take it, such as hosting on top
of a website. Headings, texts and subtotals can't be optional.

- **The total** of the quote leaves the options out. Next to it the form, the quote and the document
  say what it comes to with all of them. Emails and the list of quotes have the total without options.
- **On the quote's page** the customer sees the options under the document, each with what it adds to
  the total, tax included. Nothing is ticked beforehand. With every tick the total and the document
  change, and accepting takes what is ticked. If you change the quote while the page is open, the
  customer is asked to look at the new version first.
- **When you accept a quote in Inkvoice** for the customer, the dialog asks which options they take.
  **Convert to invoice** asks the same when nobody has accepted the quote yet.
- **After that** the choice stays. The quote still lists every option and says which ones were
  chosen. The invoice and the instalments have the chosen ones only, and a section of which nothing
  was taken leaves out its heading and subtotal too.

A quote can consist of options only. The customer then has to take at least one. A discount applies to
what the customer takes, so what an option adds can be less than its price on the document. A
duplicate keeps the options and starts without a choice.

## Expiry

A draft or sent quote expires when its **Valid until** day is over. That day counts until it has
ended everywhere in the world, 12 hours after midnight UTC, so a customer in New York can still
accept in the evening. After that the quote's link says that it has expired and asks the customer
to request a new one, and it can no longer be accepted or rejected there. A quote without an end
date never expires.

## Reminders

A reminder rule can email customers about quotes they have not answered yet. Under
**Settings > Reminders**, click **Add rule** and set **Remind about** to **Quotes**. A rule sends

- **After it was sent**: a number of days after the quote was last emailed to the customer or marked
  as sent. Send the quote again and the days count from then, and the rule reminds again.
- **Before it expires**: a number of days before its last valid day. Quotes without an end date get
  none.

Each rule has its own subject and text, and can use the customer's name, the quote number, the total
and the last valid day. The email has a button that opens the quote, where the customer can accept
it. The button needs your public address (`PUBLIC_BASE_URL`, or **Public URL** in the settings).

A new install has no rule for quotes. With one in place, reminders go to the addresses the quote was
sent to, or to the customer's main address when it was not emailed from Inkvoice. They stop as soon
as the quote is accepted, rejected, converted or expired. A quote gets no reminder on the day it was
sent, and a rule does not make up for a day the server was off. When an email fails, the server tries
again up to two more times on that day.

**Reminders** on the quote's page lists the ones that went out, with the date, the rule and the
addresses, and those that failed with the reason. Deleting a rule removes its entries from the list.

## When a Customer Answers

**Accept quote** on the quote's page opens a last look: the lines, the options that were chosen and the
total with tax. Only the button under it accepts the quote. It says that accepting means an
obligation to pay, unless the total is zero.

When a customer accepts on the page, they get an email that confirms the quote, the options they chose
and the total. It is in the language of the quote and has the quote with it as a PDF, if a
[PDF renderer](/guide/configuration#pdf-attachments) is set up. It goes to the addresses you sent the quote to,
or to the customer's main address. Without email set up, or without an address, nothing goes out:
send the accepted quote yourself. The bell, and the email you get, tell you when that is so.

**Selling to consumers:** Inkvoice shows the total with tax and names the obligation to pay on the last
button. What your customers have to be told beyond that, such as who you are, delivery times and the
right of withdrawal, depends on your country and on what you sell. Put it in the quote's notes.

When a customer accepts or rejects a quote on its page, the bell in the header shows it and opens the
quote, and an email goes to your company address. Turn that email off under
**Settings > Email > Notifications**. For a quote with [options](#optional-lines) the bell, the email and
the activity log name the ones that were taken. Answers that you or your team enter in Inkvoice show in the bell
too, but send no email. For other tools there are the `quote.accepted` and `quote.rejected`
[webhooks](/api/webhooks).

## Converting to Invoice

Once a quote is accepted, click **Convert to invoice**. A dialog offers two modes:

- **Single invoice** — creates one draft invoice with the same customer, line items, and totals. The quote is linked to the resulting invoice for traceability. The invoice starts with your default payment terms and their due date.
- **Split into instalments** — creates several draft invoices that add up to the quote total (e.g. a deposit plus staged payments).

The notes of the quote go onto its invoices. A quote without notes gives them your default notes for invoices, so a sentence about your taxes in those is on them too.

A quote from version 0.7.1 or older keeps its amounts, but its invoices round the tax once per tax rate ([Tax rounding](/api/invoices#tax-rounding)). The single invoice, or the instalments together, can then be a few cents away from the quote.

## Instalments

When converting to instalments, each row defines one invoice:

| Field | Description |
|-------|-------------|
| **Value** | The share of the quote this instalment covers, entered as a percentage or a flat amount. Toggle the unit to convert between the two. |
| **Due in days** | Days from the conversion date until the invoice is due. |
| **Label** | Optional label shown on the generated invoices (e.g. "Deposit", "Stage 2"). Unlabelled instalments default to "Deposit", "Stage 2", ... with the final one labelled "Final". |

- Presets: **Deposit 50%** (50% today, 50% in 30 days) and **Equal split** (three equal parts).
- Instalments must total 100%. The dialog validates this live and disables conversion until it resolves.
- Discounts are carried over proportionally: a percentage discount scales with the subtotal, a fixed-amount discount is split across instalments in the same share.
- The invoices add up to the quote exactly: the lines, the discount, the tax at each rate and the total. The last one takes the cents that rounding leaves, so its tax can differ by a few cents from its own lines. It is worked out from its lines again when you edit it.
- A unit price gets more than two decimals where the share needs it (1,000 pieces at 0.05, half of it: 0.025).

The quote is marked **Converted** and the quote view lists each generated invoice with its number, status, and total.

## Pro forma invoices

A pro forma invoice asks for the money before there is an invoice, for example when a customer has to
pay in advance or needs a paper for their own approval. It has the lines, the total and your bank
details, says that it is not a tax invoice, and has a number of its own, such as `PRO-2026-0001`.
It lives on the **Quotes** page, with the label **Pro forma** beside its number. Once you have one,
**Type** above the list shows only the quotes or only the pro forma invoices.

There are two ways to make one:

- **New pro forma invoice** on the Quotes page opens the same form as a quote, without optional lines.
- **Create pro forma invoice** under **More actions** on a quote's page takes over its customer, lines,
  discount, tags and service date. The notes and the last valid day of the quote stay behind. With
  [optional lines](#optional-lines) that nobody has chosen yet, it first asks which ones to take. Each
  of the two pages links to the other.

**Send** emails it with a link and, when a [PDF renderer](/guide/configuration#pdf-attachments) is set
up, as a PDF. The email has a text of its own, not the one you saved for quotes, and you can change it
before it goes out. With the [payment code](./invoices.md#bank-details-and-payment-qr-code) turned on, the document has
one for the whole total. The customer has nothing to accept or reject, it gets no
[reminders](#reminders), and it doesn't expire: a **Valid until** day is only printed.

A pro forma invoice is not a tax invoice: it is in no report, no tax figure and no export for your
accountant, your customer can't reclaim tax with it, and it goes through no e-invoicing network. Send
one only for something the customer has ordered.

### When the money arrives

Turn the pro forma into an invoice: **Convert to invoice** makes one draft invoice for the full
total. The quote it was made from counts as converted too, so the same work is not billed twice.

Complete the draft before you choose **Mark sent**, because an invoice can't be edited after that. If you
deliver later, enter the expected service date or period. **Mark sent** gives the invoice its number.
Record the payment with the day it came, and then send the invoice with **Send** under **More actions**, so
that it shows the payment. The email then says that the invoice is paid in full.

In the EU, the UK and Switzerland do that right away. Tax is usually due there as soon as you are paid,
also when you deliver later, and a business customer in the EU or the UK needs an invoice for the payment,
in some countries by the middle of the next month. Elsewhere, ask your accountant when to make the
invoice: in Türkiye, for example, an invoice before the delivery makes the VAT due.

Paying online with Stripe or PayPal comes with the invoice: a pro forma invoice has only your bank details.
Once the invoice has gone out, the page behind the link of the pro forma says so, and the pro forma no
longer prints your bank details. If you delete the invoice for good, the pro forma is open again.

### Tax on a pro forma invoice

In some countries a business owes the tax that such a paper shows, although it is no invoice. When your
business is in the EU, Switzerland or Liechtenstein, or has no country under **Settings › Business**, a
pro forma invoice therefore shows the total without and with tax, but no tax rate and no tax amount, and
says that the invoice will show the tax. Don't type them into a line or the notes either. A customer who
wants to see the tax first gets a quote. In every other country the tax is printed as on a quote.

## Sharing

Like invoices, published quotes get a unique public link. Customers can view the quote details and download a PDF preview.
