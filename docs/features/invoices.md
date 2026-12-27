# Invoices

Invoices are the core of Inkvoice. Each invoice goes through a lifecycle from draft to paid (or voided).

## Invoice Lifecycle

```
Draft → Sent → Paid
  ↓       ↓
Voided  Overdue → Paid
```

### Statuses

| Status | Description |
|--------|-------------|
| **Draft** | Invoice is being created or edited. Not visible to the customer. |
| **Sent** | Invoice has been published and optionally emailed to the customer. |
| **Partially paid** | A part has been paid and the rest is not due yet. |
| **Paid** | Money came in and nothing is left open. |
| **Overdue** | Past the due date with something left to pay, also after a partial payment. |
| **Voided** | Invoice has been cancelled. Cannot be edited or paid. |
| **Written off** | You no longer expect the rest, see [Writing Off](#writing-off). The customer still owes it. |

An invoice can also carry the mark **Disputed** beside its status, see
[Disputed Invoices](#disputed-invoices).

## Finding an Invoice

The address of the invoice list keeps the page, search, filters and sort order.
Reload the list or go back from an invoice to pick up where you left off. Switching
status tabs keeps the filters and starts on page 1.

To see one customer's invoices, click the invoice count in the customer list.

## Creating an Invoice

1. Navigate to **Invoices** and click **New invoice**
2. Pick a customer, or add a new one from the customer list
3. Add items: type to search your product catalog, or describe the work. Enter moves to the next line, Shift+Enter starts a new line inside the item text, and **Same as last time** copies the lines of the customer's last invoice. A longer invoice can have [headings, texts and subtotals](#headings-texts-and-subtotals)
4. Choose when the invoice is due: on receipt, in 7 to 60 days, or on a date you pick
5. Review the totals (subtotal, discount, subtotal after discount, tax, total). The preview beside the form shows the invoice as it will print
6. **Send invoice** to email it, or **Save draft** to finish it later

The invoice saves itself as a draft once it has a customer and an item. **More options** holds
the invoice number, service date, currency, language, template, tags and early payment discount.

## Invoice Numbers

A draft has a temporary number (`DRAFT-…`) and gets its real number when it is sent, from the
pattern under **Settings › Invoicing › Number patterns**, such as `INV-{YYYY}-{SEQ4}`. Click a
token below the patterns to put it where the cursor is: `{YYYY}`, `{YY}`, `{MM}` and `{DD}` for
the date, `{SEQ4}` for a sequence padded to four digits (`{SEQ}` unpadded), `{RAND4}` for four
random digits and `{CUSTOMER}` for the customer's initials. The sequence continues from the
highest number in use that starts the same way, so it starts over when the text before it
changes.

### Restart invoice numbers every year

Put the year before the sequence, as in `INV-{YYYY}-{SEQ4}`. After `INV-2026-0458`, the first invoice
you send in January is `INV-2027-0001`, with nothing to switch over. With `{YYYY}{MM}` before the
sequence it starts over every month. For numbers that never start over, leave the date out or put it
after the sequence: `INV-{SEQ5}`. What counts is the day you send the invoice, not its invoice date.

### Initials of the customer

`{CUSTOMER}` is the first letter of up to four words of the customer's name, without accents, or
`X` for a name without letters. `{CUSTOMER}-{SEQ4}` numbers an invoice for Acme Widgets Company
`AWC-0001`: each set of initials has its own sequence, which customers with the same initials
share. Put it after the sequence, as in `{SEQ4}-{CUSTOMER}`, for one sequence across all
customers. A quote or pro forma invoice gets its number when it is first saved and keeps it when you change its
customer.

### Start at a number of your choice

**Next number** beside each pattern sets where the sequence goes on, for continuing from the tool
you used before: enter `457` and the next invoice is `INV-2026-0457`. It can't go below a number
already in use. Quotes, [pro forma invoices](./quotes.md#pro-forma-invoices) and credit notes have their
own patterns and next numbers. With `{CUSTOMER}` before the sequence, it is where the sequence of every
customer starts.

To continue a different number for each customer, set **Next invoice number** in the customer's
form, under **Preferences**. Enter `1274` for Acme Widgets Company and their next invoice is
`AWC-1274`, whatever the settings say. The field shows with `{CUSTOMER}` before `{SEQ}` in the
invoice pattern. Customers with the same initials share the sequence, so the number you set last
counts for all of them.

## Service Date

The date of supply (Leistungsdatum), which German invoices must state (§ 14 Abs. 4 Nr. 6
UStG). Enter one date, or switch to **Use a period instead** for a service period. It is
printed on the invoice PDF and sent in e-invoices (BT-72 for a date, BG-14 for a period). A
credit note keeps the service date of the invoice it corrects; a duplicate starts without one.

## Line Items

Each line item has:

- **Description** — What you're billing for. It can span several lines (Shift+Enter), up to 500 characters
- **Quantity** — How many units
- **Unit price**: Price per unit, with up to six decimals (0.0125 per request)
- **Unit** — The unit type (piece, hour, day, kg, etc.)
- **Tax** — Tax rate applied to this line

Totals are calculated automatically: a line's amount is quantity × unit price, and the tax is
worked out once per tax rate, on the total of the lines with that rate after the discount.

A unit price shows the decimals it has, on the invoice page and on the PDF: 1,000 × 0.025 = 25.00.
The PDF of an invoice you sent before version 0.9.0 keeps the cents it went out with (0.03).
One that was worked out and has more than six, such as a third of 100, shows as few as still give
the line's amount. With **Prices include tax**, the net unit prices on the PDF are rounded to cents.

### Headings, texts and subtotals

**Heading, text or subtotal** beside **Add item** puts a line between the items that has no quantity, price
or tax:

- **Heading**: starts a section, such as "Design" or "March".
- **Text**: a note between the items, up to 500 characters.
- **Subtotal**: adds up the items above it, back to the last heading or subtotal. It is worked out
  each time the invoice is shown, so it follows every change. Leave its text empty and it is called
  "Subtotal" in the language of the invoice.

Drag any line by its handle to move it. A subtotal adds the amounts that the lines above it show: before
the discount, and without tax on the invoice. While you edit an invoice whose prices include tax, the
lines show amounts with tax, and so does the subtotal.

These lines change no total, and an invoice needs at least one item. They stay when you duplicate an
invoice, turn a quote into an invoice, merge drafts, credit the whole invoice or bill it again with a
[recurring invoice](./recurring.md). A credit note for some of the items has only those. Reports, CSV and
accounting exports leave them out, and an e-invoice carries headings and texts as
[notes](./e-invoicing.md).

The built-in templates print them. A template you edited or made yourself prints them too, as rows with
their text, and with the amount of a subtotal in the column of the line total.
[Template Variables](../TEMPLATE_VARIABLES.md#line-items) shows how to give each kind its own look.

### Bold, links and lists

Turn on **Markdown in descriptions, notes and payment terms** under **Settings → Invoicing → Text
formatting**, and these signs format the text of every kind of line, the notes and the payment terms:

| You type | It prints |
|----------|-----------|
| `**bold**` or `__bold__` | **bold** |
| `*italic*` or `_italic_` | *italic* |
| `[our terms](https://example.com/terms)` | a link, to an `https`, `http` or `mailto` address |
| `- first` and `- second` on lines of their own | a list |
| `1. first` and `2. second` on lines of their own | a numbered list |

Signs inside a word or a number stay as they are, as in `A_1_B` or `2*3*4`, and so does HTML. A backslash
before a sign prints the sign itself: `\*`. Anything else, such as headings and images, prints as you typed
it.

The setting is off at first. It goes for drafts and for everything you send from then on. What has already
gone out stays as it was, also when you turn the setting off again. Texts without room for formatting have
the words without the signs: e-invoices, the accounting export and reports. The fields you type in and the
search have the text as typed.

The built-in templates and the online page print the formatting. A template you edited or made yourself
prints the signs until you give it the [variables for it](../TEMPLATE_VARIABLES.md#text-with-markdown).

### Enter prices with the tax included

With **Prices include tax** on, above the items, you type gross prices: 119.00 with 19 % VAT is 100.00
net and 19.00 of tax. The same switch under **Settings → Tax** sets how new invoices and quotes start,
and you can change it on each one. The PDF shows the net unit prices, the tax and the total.

### More than one tax on a line

Where a sale carries two taxes, such as GST and QST in Quebec, add each one under
**Settings → Tax** with its own rate, then add a tax of the type **Combined taxes** that combines
them (for example "GST + QST"). Pick it on a line like any other tax. Each tax is worked out on the
net amount, side by side, not on top of each other: $26.99 with GST 5 % and QST 9.975 % is $1.35 +
$2.69 = $4.04 of tax, $31.03 in total. The totals, the PDF and the tax report show each tax on its
own line. On the PDF the line names its taxes with their rates (GST 5% + QST 9.975%), never the
summed 14.975%, which Revenu Québec doesn't allow on an invoice. Give GST and QST their
**Registration number** in the same dialog: a document that charges a tax prints its number under
your details, as Revenu Québec asks for both on an invoice from $100. An invoice with a combined tax
can't be sent as an e-invoice
([E-invoicing](/features/e-invoicing)).

## Files

**Files** in the invoice form and on the invoice page takes what belongs to the invoice, such as a
timesheet, a delivery note or a photo of the finished work. Drop the files there or pick them; on a
phone you can take a photo. The first file on a new invoice saves it as a draft.

- PDF, JPG, PNG and HEIC files, up to 10 MB each. An invoice can have 10 files and 12 MB in all, so
  that its email still arrives; the card says how much is left. The type is read from the content, so
  another file with a changed ending is refused.
- **Customer can see this file** is on for a new file. The customer then gets it with the invoice
  email and can download it from the invoice link, and from the customer portal unless you stopped
  sharing the invoice or voided it. Switch it off for a file that only your team should see.
- A click on the name opens the file. The menu beside it downloads, renames or deletes it.

You can add and change files at any time, also after the invoice was sent. The customer sees a file
you add later on the invoice link at once, but gets no email about it.

A [recurring invoice](./recurring.md) brings the files of its template along every time, and the card
says so on an invoice that is repeated. A [consolidated invoice](#consolidated-invoice) gets the files
of its drafts. A duplicate and a credit note start without files.

Files are stored in the database, so they are part of the SQLite backup. The JSON export, the CSV
export and the customer portal's yearly download leave them out. An invoice in the trash keeps its
files, and they go when it is deleted for good.

## Actions

| Action | Description |
|--------|-------------|
| **Publish** | Generates a share token and makes the invoice available via public link |
| **Send** | Emails the invoice to the customer (requires SMTP configuration). An overdue or partially paid one can be sent again from the menu, which changes neither its status nor its reminders |
| **Mark sent** | Manually mark as sent without emailing |
| **Mark paid** | Record a payment of what is still open. With nothing open, as after a credit note of the whole total, only the status changes. On a credit note, see [Credit notes and refunds](#credit-notes-and-refunds) |
| **Record payment** | Record a partial payment, while something is open |
| **Duplicate** | Create a new draft with the same line items and customer, issued today with the same time to pay |
| **Credit Note** | Generate a credit note from the invoice |
| **Void** | Cancel the invoice |
| **Write off** | Stop expecting what is still open, as a small difference or a bad debt |
| **Mark as disputed** | Pause reminders, late fees and automatic charges while the customer contests the invoice |
| **Download PDF** | Generate and download a PDF |

## Balance Due

What is still open on an invoice is its total less the payments, the early-payment discount taken
the credit notes issued against it and a [small difference](#writing-off) written off. The invoice
page shows it as **Balance due** once it differs from the total, and the payment dialog, the invoice
link, online payments, reminders and reports all use the same amount. The built-in templates print
the payments, the credit notes and the small difference below the total and end with that amount too.
Lines, tax and total stay as they were issued, and so does an [e-invoice](./e-invoicing.md).
A template you edited needs [new rows](/TEMPLATE_VARIABLES#payments-and-what-is-still-open) for the
credit notes.

A credit note counts from the moment it is sent or marked as sent. A draft one changes nothing,
and voiding one or moving it to the trash opens the amount again. You can also credit the rest of
a partially paid invoice, and it then becomes **Paid**. An invoice credited in full before any
payment keeps its status, with nothing left to pay. When you delete a payment of a completed
invoice, or void or delete its credit note, and something is open after it, the invoice is open again
too.

## Bank Details and Payment QR Code

Fill in **Bank account** under **Settings → Business** and your bank details stand on every invoice.
With **Add a scannable payment QR code to invoices** ticked below your IBAN, unpaid invoices in euros
also get a SEPA QR code (EPC, known as GiroCode in Germany): the customer's banking app fills in your
IBAN, the open amount and the invoice number. The code needs an IBAN from the SEPA area. A template
of your own needs [a few lines](/TEMPLATE_VARIABLES#payment-qr-code) for it.

## Credit Notes and Refunds

The built-in [templates](/features/templates#credit-notes-and-quotes) title the page as a credit note,
name the invoice it corrects with its date, and leave out the due date, payment terms and bank
details. **Send** on the credit note emails it, see [Sending by Email](#sending-by-email).

A credit note lowers its invoice first. What the invoice did not need, because the customer had
already paid, is credit of the customer. You see it on the customer's page, and there are two ways
it goes:

- **Used on another invoice**: record a payment there with the method **Credit**.
- **Paid back**: send the money, then open the credit note and click **Mark as refunded**. The dialog
  names the amount and asks for the day and the method, which you can leave open. Inkvoice sends no money
  itself. If the customer paid a [card fee](/features/payments#refunds), it also says how much of the fee
  to give back.

The amount is what the customer can still get for this credit note: its total, but not more than
what the invoice was paid too much, nor than the credit the customer has left. An
[early-payment discount](#early-payment-discount-skonto) was never paid, so it is no credit: when an
invoice of 100 was settled with 98 and is credited in full, 98 goes back.

After it, the credit note is **Paid** and says how much went back, when and how. The refund is on the
[account statement](/features/customers#account-statements), comes off the revenue of the customer
and is in the [files for your accountant](/features/accounting-export).

Marked the wrong one, or with the wrong day? **Undo** on the line that names the refund, or **Undo
refund** in the menu, opens the credit note again, and the amount is credit of the customer once more.
Undo the refund before you void the credit note.

All credit notes of an invoice together can't come to more than its total. The credit note dialog says
how much can still be credited, drafts included. To credit more, void or delete another credit note of
the invoice first. If an older invoice was credited twice, only its total can be paid back.

A credit note with nothing to pay back has **Mark paid** instead, which only changes its status.
Marking several at once records each refund with today's date. A credit note takes no payment of its
own.

## Writing Off

**Write off** in the invoice's menu closes an invoice whose rest you no longer expect. It covers all
that is open, and you say which of the two it is:

- **Small difference**: the customer paid, but a little is missing, such as a bank fee or a rounding.
  The invoice becomes **Paid**. This one is picked for you when at most 5% of the total is open, and
  it is off when nothing was paid at all. Deleting a payment of the invoice takes it back.
- **Bad debt**: the money will not come, for example because the customer is insolvent. The invoice
  becomes **Written off**. Its balance stays open, reminders, late fees and automatic charges stop,
  and it leaves the outstanding amounts and the aging report.

Pick the date it counts from and add a note if you like. The invoice shows the line with the date,
the amount and the note, which only your team sees.

A write-off is a mark in your books, not a waiver. The customer gets no message about it, and the
invoice link, the customer portal and the PDF never call an invoice written off: a bad debt is shown
there as unpaid, with what is still owed, and can still be paid online. When the customer no longer
owes the money, create a credit note instead.

Money can still come in on a bad debt. **Record payment** on it as usual: a part lowers what is
written off, and the full amount makes the invoice **Paid**.

**Undo** beside the line opens the invoice again, and it is overdue at once when its due date has
passed. Undo a bad debt before you void the invoice, mark it as paid or create a credit note for it.

Writing off needs the permission to void invoices. See
[Reports](/features/reports#written-off) for what a write-off does to revenue and tax.

## Disputed Invoices

**Mark as disputed** in the menu is for an invoice the customer contests. It is a mark beside the
status, not a status of its own: the invoice stays outstanding and counts in every report as before.
While the mark is on:

- Reminder rules send nothing about the invoice.
- No late fee is added.
- No automatic card or SEPA charge is made. A retry that comes due waits until the mark is gone.
- The invoice is no reason to send an [automatic statement](./customers.md#automatic-statements). One
  that goes out for another invoice still lists it.

The customer does not see the mark or its note, and can still open and pay the invoice.

**Remove** takes the mark off. Reminder rules whose day passed in the meantime do not fire late: only
those with a day still to come do. Late fees wait for another grace period, one day at least. The
mark also goes away on its own when the invoice is paid, written off or credited in full.

**Saved filters** in the invoice list has **Disputed**, which lists every invoice with the mark.

## Sending by Email

**Send** opens the email as it will go out, with the invoice number, total, due date and link
filled in from your email template (**Settings > Email > Email templates**, one tab for invoices
and one for quotes). A draft shows the number it gets when you send it.

A blank subject or body sends the built-in text. It is in the language of the invoice, else of the
customer, else of your **Region** setting: English, German, French, Spanish or Turkish, and English
for any other language. The empty fields in Settings show it in the language you use Inkvoice in. A
template of your own goes out as you wrote it, in one language for everybody, so leave it blank when
your customers speak different ones.

A credit note has a **Send** too. It always starts from the built-in text, in the customer's language,
because a template of your own is written for invoices. The email names the invoice it corrects and
has no due date.

- **Subject** and **Message** can be changed for this email only. Changed text goes out as plain
  text, with its web addresses as links; text you leave alone keeps the template's layout.
- **Cc** sends copies to up to 10 more addresses, separated by commas, and **Bcc** does the same
  without showing them to the customer. Addresses under **Settings > Email > BCC email** get a
  hidden copy of every invoice, quote, statement, payment confirmation and reminder. An
  invoice's copy holds the customer's link, so opening it there counts as a view.
- **Attachments** lists the files the email carries, and each one can be removed for this
  email. With e-invoicing on, that is the e-invoice. When the server has a PDF renderer (see
  [PDF attachments](/guide/configuration#pdf-attachments)), it is also the invoice as a PDF,
  printed with its template, such as `INV-2026-0042.pdf`. A ZUGFeRD e-invoice is itself a PDF of
  the invoice, so then the PDF starts off and **Attach PDF** adds it. Without a renderer the
  invoice is not attached: the email links to it online. Below them are the
  [files](#files) for the customer, each with a tick box: untick one to leave it out of this
  email. Reminders don't carry files.

### Send an invoice to several recipients

The email goes to the customer's address. When the customer has **More email addresses**, such as
one per department, the invoice form lists them all under the customer and you tick the ones this
invoice goes to. **Send** then fills in the first as **To** and the others as **Cc**, and payment
reminders and recurring invoices made from this one go to the same addresses. If a ticked address
is later removed from the customer, the main one takes its place.

### Your own subject and reply address

Write the subject and text of all invoice emails once under **Settings > Email > Email templates**, with
fields such as the invoice number: <code v-pre>Invoice {{invoice_number}} from {{company_name}}</code>.
**Reply-To email** in the email settings is the address your customers' answers go to, when it is not the
one you send from.

## Payment Reminders

Reminder rules (**Settings > Reminders**) email a customer on their own before, on or after an
invoice's due date. Each rule has its own subject and text, and can be limited to invoices the
customer has or has not opened.

A new install starts with one rule, **Overdue reminder**, which goes out seven days after the due
date and is worded in the language of the region from the
[first setup](/guide/getting-started#first-setup). Change it, switch it off or delete it as you like.
An install that was set up before this rule existed keeps the rules it has and gets none added.

If the server was off on a reminder's day, its next run makes up for it, going back up to three
days. Only rules that send after the due date do this. When several rules fit one invoice in the
same run, the customer gets only the later reminder. A day on which the server was running is never
made up for, so a new rule, or an invoice entered with an old due date, sends nothing for the days
before. The same goes for a day on which email wasn't set up.

Reminders only go out when email is set up, to customers that have an email address, and once per
rule and invoice. Paid, voided, written-off, [disputed](#disputed-invoices) and draft invoices are
never reminded about, and neither are invoices a credit note has settled. The amount in a reminder
is the [balance due](#balance-due). While an [early payment discount](#early-payment-discount-skonto)
runs, a line under the text says what it comes to and until when.

The subject and text are sent as you wrote them. The labels around them, such as **Amount due** and
**View invoice**, are in the language of the invoice, else of the customer, else of your
**Region** setting.

**Reminders** on the invoice's page lists the ones that went out, with the date and the rule, and
those that failed with the reason. Deleting a rule removes its entries from the list.

Rules can also remind customers about [quotes](./quotes.md#reminders) they have not answered.

## Late Fees

With **Enable late fees** on (**Settings > Reminders**), an overdue invoice gets a fee as an extra
line once the grace period is over, once or every month. The fee is a fixed amount or a percentage
of the invoice total less its credit notes; payments do not lower it. An invoice with nothing left
to pay gets no fee, and neither does one that is written off or [disputed](#disputed-invoices). The
line is worded in the language of the invoice, else of the customer, else of your **Region**
setting.

The server adds the fee within the hour in which it falls due, before the reminders and statements of
that hour, so they name what is owed. Nobody has to open the app for it. Fees that were due before
you updated to version 0.9.0 are added the next time somebody opens the invoice list. The last day to
pay ends when it is over in your **Country** (**Settings > Company**).

- While a [bank debit](./payments.md#sepa-direct-debit) is on its way, no fee is added. If the debit
  fails, the fee comes with the next hour.
- Whoever opened the payment page before the fee was added pays the amount shown there. The fee stays
  open on the invoice.

The fee stays on the invoice that was paid late: a duplicate, a quote made from it and the
invoices of a [recurring schedule](./recurring.md) are without it. Version 0.7.1 and older copied the
fee too. Such a copied fee counts as an ordinary line, also in the template invoice of a schedule.

## Early Payment Discount (Skonto)

An invoice can have a discount for paying early:

- Under **More options** in the invoice form, set a discount type (`%` or fixed amount), a value, and for how many days from the issue date the offer is valid. The last day counts.
- From version 0.9.0 on, the invoice says it in a line under the total, for example `2% discount if you pay by 10 January 2027: 980.00 instead of 1,000.00`, and so does the [e-invoice](./e-invoicing.md). If you wrote the discount into the notes or payment terms yourself, take it out there, or the invoice has it twice.
- Until the last day, the invoice link, the customer portal, invoice emails and reminders name the reduced amount too, and [online payments](./payments.md#early-payment-discount) take it. The line on the invoice stays after that day and after the payment.
- When you record a payment dated up to the last day, tick **Apply early-payment discount**. The amount is prefilled to the discounted balance and the invoice settles as paid. If the invoice offers the discount, typing exactly the reduced amount ticks it for you.
- If the last day has passed, the option is disabled. Deleting the payment that used the discount takes the discount back as well. Deleting another one leaves it.
- A payment on account or a credit note does not end the offer. A payment counts toward the reduced amount, and a credit note lowers a discount in percent along with the invoice, while a fixed one stays as it is.
- When your customer takes the discount, the tax can become less too. For businesses in Germany, Austria and Switzerland, the [tax summary](./reports.md#tax-summary) takes it off on the day of the payment. In Belgium and Canada the tax stays as on the invoice. Everywhere else the discount stands below the total for information, because many countries want a credit note or a sentence on the invoice first. Ask your accountant.

These invoices do not have the line, and your customer is not told about a discount:

- Invoices issued with version 0.7.1 or older. They stay as they are, and you can still apply their discount when you record the payment.
- Invoices whose last day has already passed when you issue them, credit notes, and invoices with a [late fee](#late-fees).
- Invoices that a [recurring schedule](./recurring.md) charges automatically.
- Invoices printed with a template you edited or made yourself, until you add the [line](/TEMPLATE_VARIABLES#cash-discount-early-payment-skonto) there. The link, the emails and the e-invoice have it all the same.
- **Belgium:** VAT is due there on the reduced price, also when nobody takes the discount. Inkvoice cannot calculate that yet, so invoices of businesses in Belgium do not offer it.

**France:** an invoice to a business also has to say when there is no such discount. Switch on the [French notes](./france-e-invoicing.md#set-up-your-business) in the settings and Inkvoice adds it, only on invoices without a discount. If you wrote "Escompte pour paiement anticipé : néant" into your default notes, take it out there.

## Sharing

Published invoices get a unique share link that customers can use to:

- View the invoice in the browser
- Download the PDF
- Download the [files](#files) you added for them
- Pay online (if Stripe or PayPal is configured)

When credit notes were taken off the invoice, a line above it says how much and what is still open,
with a link to each credit note that is published. The invoice itself lists them
[below its total](#balance-due).

## Batch Operations

Select multiple invoices to:

- Delete drafts in bulk
- Move to trash
- Restore from trash
- Write off as a bad debt, with today's date

An invoice in the trash can be opened, but not changed or sent until you restore it.

## Consolidated Invoice

Merge several draft invoices for one customer into a single consolidated draft:

1. Open any draft invoice and choose **Consolidate** from the actions menu.
2. Pick the target customer (defaults to the current invoice's customer).
3. Select at least two draft invoices for that customer and confirm.

What the new draft gets:

- **Line items** of every draft, the oldest draft first. The merged invoice is taxed as one: its tax is rounded once per tax rate over all the lines, so the total can be a few cents away from the sum of the drafts. When only some of the drafts have prices including tax, the merged one has prices without tax.
- **Notes, tags and files** of every draft. A note or a file that several drafts have comes once. Together the files have to fit on one invoice ([Files](#files)).
- **What the drafts agree on**: language, payment terms, days until the due date, template, early payment discount and a discount in percent. What differs is left empty, and with different languages the merged draft is in the customer's. A fixed discount is not carried over either, and the dialog says so when a discount is lost.
- **Service date**: from the first date of supply to the last, when every draft has one.
- **Exchange rate**: the merged draft has today's date, so it gets the rate of a draft from today, else the one a new invoice starts with.

The drafts have to belong to the same customer and share a currency.

### On the PDF

The line items are grouped by draft, with a subtotal each. The heading is the draft's service date or period, else its issue date, and its number when you gave it one. Drafts with the same heading make one group, and with a single group there are no headings. A [late fee](#late-fees) comes after the groups, in the built-in templates. As soon as you change the line items, the PDF prints them as a plain list, as on any invoice.

### What happens to the drafts

They go to the trash, so that nothing is billed twice. A draft that a [recurring invoice](./recurring.md) copies stays open. The page of a draft links to the invoice it was merged into.

Tracked time, expenses and quotes that were billed on a draft count as billed on the merged invoice, also when you delete the draft for good. To take a merge back, move the merged invoice to the trash and restore the drafts: the work is billed on them again, as before. As long as the merged invoice is in the trash and the drafts are too, the tracked time can be billed anew.

The API route is [`POST /api/v1/invoices/consolidate`](/api/invoices#consolidate-drafts).

## CSV Export

Export your invoice list as a CSV file from the Invoices page. The export includes invoice number, customer, dates, status, totals, since when an invoice is disputed and what was written off on it.

## Import from Another App

**Invoices → Import** brings in your invoice history as CSV from another invoicing app, such as Harvest, FreshBooks or Invoice Ninja.

1. Export your invoices from the other app as CSV. In Invoice Ninja v5, use **Reports → Invoice** (or **Invoice Item** for line items) and **Export**. Wave has no invoice CSV export of its own; its Wave Connect add-on can download invoices to a Google Sheet, which you can save as CSV.
2. Drop the file on the import dialog, or click to choose it. Inkvoice suggests which column is which (Invoice Ninja's column names are recognised exactly); check the matches. The invoice number, customer name and issue date are required.
3. Preview the import. It lists any rows it can't use and why, how many customers it will create and how many invoices already exist.

Coming from Harvest or FreshBooks? Pick the app in the dialog, and it says where to find the export. For Harvest, drop the invoice report and the line items together. Customers and [time entries](/features/plugins#time-tracking) have the same choice. See [Migrate from Harvest](/guide/migrate-from-harvest) and [Migrate from FreshBooks](/guide/migrate-from-freshbooks).

Coming from Crater, InvoiceShelf or Invoice Ninja? Pick **Crater, InvoiceShelf or Invoice Ninja backup** in the same dialog and drop the app's backup zip. It brings line items, payments, quotes, recurring invoices and expenses too, and checks the totals before it saves anything. See [Migrate from Crater](/guide/migrate-from-crater), [Migrate from InvoiceShelf](/guide/migrate-from-invoiceshelf) and [Migrate from Invoice Ninja](/guide/migrate-from-invoice-ninja).

InvoicePlane has no export, and Akaunting spreads an invoice over several sheets. The guides have ready queries and formulas for both: [Migrate from InvoicePlane](/guide/migrate-from-invoiceplane) and [Migrate from Akaunting](/guide/migrate-from-akaunting).

To see the layout Inkvoice reads without any matching, use **Download a sample CSV** in the import dialog. Customers, products and expenses have the same link in their import dialogs.

How the import works:

- **One row per invoice or per line item.** Rows that share an invoice number become one invoice. Without line item columns, each invoice gets one line for its subtotal, with the tax rate worked out from the subtotal and tax.
- **Numbers, dates and status stay as they were.** Paid and partly paid invoices get a payment for the amount paid, dated on the paid date (or the due date). Cancelled, reversed and written-off invoices are imported as void, drafts as drafts, and everything else as sent, or as overdue when it is past due. The status can be in English, German, French, Spanish or Turkish. The preview names every status Inkvoice does not know, such as one in another language. Those invoices come in as unpaid, unless the amount paid in the file covers them, so change the word in the file first if they were paid.
- **Nothing is sent or charged.** No email goes out, no e-invoice is transmitted, and late fees are never added to imported invoices. Payment reminders and automatic statements that you have switched on leave the imported invoices alone for a day, then follow your settings. If you import every day, a statement waits two days at most.
- **Customers are matched by name**, ignoring case, and created when missing.
- **Invoices without a currency** in the file get the customer's, or your workspace's when the customer has none.
- **Safe to repeat.** An invoice number that already exists is skipped.
- **Totals are checked.** An invoice whose line items don't add up to the total in the file is not imported and is listed with both amounts. Credit notes (a negative total) are not imported, while a single negative line, such as a discount, is.
- **Closed without the money.** When the file has a balance column and an invoice shows a balance of 0 but was not paid in full, what is open is [written off](#writing-off) as a bad debt. The preview lists those invoices.
- **Partly paid without an amount.** When the file only says that an invoice is partly paid, it comes in as unpaid and the preview lists its number, so you can record the payment.
- The file can be in UTF-8, in UTF-16 or in what Excel on Windows saves in your country.
- Amounts may use either decimal separator (`1,234.50` or `1.234,50`). A number that can be read both ways, such as `1.250`, is read the way the other numbers in the file are written, or in your number format if they don't show it. The file itself shows whether the day or the month comes first. When every date in it can be read both ways, such as `05/12/2026`, your date format decides, or your region if the format starts with the year. The preview says how such a date is read.

## Businesses in Spain

Inkvoice is not made for invoicing by businesses and self-employed people established in Spain. It does not create the records that Royal Decree 1007/2023 (VERI*FACTU) requires and has no producer's declaration. Anyone who adapts the code for use in Spain has to make that declaration for their own version.
