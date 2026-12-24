# Customers

Manage your client directory. Each customer stores contact information and billing details used when creating invoices and quotes.

## Customer Fields

| Field | Description |
|-------|-------------|
| **Name** | Company or individual name (required) |
| **Contact person** | The person to address at a company. Printed under the name on invoices, quotes and statements |
| **Email** | Used for sending invoices |
| **More email addresses** | Addresses of other departments, up to 10, separated by commas. You choose which ones an invoice goes to when you create it, and which ones get [statements](#account-statements) under **Preferences** |
| **Phone** | Contact phone number |
| **Address** | Street address (line 1 and line 2) |
| **City / State / Postal code** | Billing address |
| **Country** | ISO country code |
| **Tax ID** | VAT or GST registration number |
| **E-invoice format** | Per-customer e-invoice format override (visible when the E-Rechnung module is enabled) |
| **Tax number (Steuernummer)** | German customer's tax number, used as buyer tax number in e-invoices |
| **Leitweg-ID** | Official ID for public-sector (B2G) customers; forces XRechnung |
| **Receiver ID / scheme** | The number the customer receives e-invoices under (XRechnung, ZUGFeRD, PEPPOL), and what kind of number it is, e.g. `DE123456789` with `9930` for a German VAT number. See [the usual schemes](/features/peppol-transport#customer-addressing) |
| **SIREN / SIRET** | French registration and establishment numbers, used for French e-invoicing |
| **Automatic statements** | Whether the customer gets their statement when [statements go out on their own](#automatic-statements). On for every customer until you turn it off |
| **Send statements to** | Which of the customer's addresses get their statements. Shows once the customer has an address besides the main one |
| **Notes** | Internal notes about the customer |

> E-invoice fields only appear in the form when the **E-invoice module** is enabled in Settings. See [E-Invoicing (E-Rechnung)](/features/e-invoicing). The German fields (Steuernummer, Leitweg-ID) show for customers in Germany and the French ones (SIREN, SIRET) for customers in France. A customer without a country gets the fields of your business's country, and a field that already holds a value always shows.

## Customer Detail View

Clicking a customer shows:

- Their full contact information
- A summary of their invoice history (total invoiced, total paid, outstanding balance)
- A list of all associated invoices
- When their last account statement was emailed, for which period and to whom, and one that could not be sent

## Account Statements

**Statement** on a customer's page shows what they were charged and paid in a period, with the
balance before and after it and how long the open part has been due. All of it is as of the last
day of the period: an invoice or a payment dated later does not count. A credit note lowers the
open part of its invoice, and money in the customer's favor, such as an overpayment, comes off
**Current**, so **Total due** always matches the closing balance.

A statement is in your reporting currency. A document in another currency also names its own, such as
**Invoice (CHF 100.00)**, and a sentence under the table says that such amounts are converted at the
exchange rate of each invoice.

A payment by **credit** uses such money on an invoice. It is not paid again, so the statement has no
line for it and the balance stays: the overpayment or the credit note it comes from is on it already.
When the customer had less credit than that at this point, the rest is a payment on the statement and
lowers the balance. That is how you take over credit the customer had in another tool.

Money you paid back for a [credit note](/features/invoices#credit-notes-and-refunds) is on the
statement as **Refund**, with the number of the credit note and on the day it went back. It is a
charge, because the customer no longer has that credit.

When an invoice that was settled with an early-payment discount is credited in full, the statement
takes the discount back: it is a charge with the same name, right after the credit note, so the
customer is left with the credit for what they paid.

A small difference you [wrote off](/features/invoices#writing-off) is on the statement as **Balance
adjustment**, dated on the day of the write-off, so the balance closes. A bad debt is still owed: it
stays open on the statement, without a word about the write-off, and so does a
[disputed](/features/invoices#disputed-invoices) invoice.

**Email statement** sends it to the customer's main address. A statement lists all of the
customer's invoices for the period, so other addresses get one only when you tick them: edit the
customer and choose under **Preferences > Send statements to**. When a ticked address is later
removed from the customer, the main one takes its place. When the server has a PDF renderer (see
[PDF attachments](/guide/configuration#pdf-attachments)), the PDF goes along.

### Automatic Statements

Under **Settings > Reminders**, **Automatic statements** emails customers their statement for the
last full week (Monday to Sunday), month or quarter, without anyone pressing send. It is off until
you turn it on.

- **How often** and the day: a day of the week, or a day of the month from 1 to 28. Quarterly
  statements go out in the month after the quarter ends. The first ones go out on the next such
  day, never on the day you turn it on.
- **Who gets one**: customers who owe you money, only those with an overdue invoice, or everyone
  with an invoice, a payment other than one by credit, or a refund in the period. The first two leave
  out a customer who has paid everything on the statement since. An invoice you wrote off as a bad
  debt or marked as disputed is no reason to send one, but it is on a statement that goes out for
  another invoice.
- Settings show how many customers would get one now, how many are left out because they have no
  address to send to, and how the last run went.

To leave a customer out, edit them and turn off **Automatic statements** under **Preferences**.

Each customer gets a period once. If you already emailed them the statement for exactly that
period, the schedule skips them. If the server was off on the day, they go out when it is back; after
a longer break, only the latest period does. A long list goes out in batches of 100 an hour.

An email that fails is tried again in the next two hourly runs. After that, the customer's page
shows the error with a **Send again** button. If the server stopped while sending one, it is not
sent again on its own, because it may have arrived.

## Client Portal

**Enable portal** on a customer's page gives them a private link to all their invoices and credit
notes, except drafts and what is in the trash. They need no password: whoever has the link can open
it, so it goes to the customer's main email address only. **Disable portal** ends the link at once,
and a new one is made when you turn the portal on again. On Inkvoice Cloud, turning the portal on is
part of Pro.

The portal has the name and logo of your business at the top, and below it what the customer has to
pay in total, for each currency, with the overdue part apart. That is the sum of the open amounts in
the list, so payments, credit notes and late fees are already in it.

- **Invoices and credit notes** with their status and what is still open. The customer opens one,
  downloads its files, writes to you about it, and pays online if you take online payments. An
  invoice you never shared opens too: the portal makes a link that works only for as long as the
  portal does, and you see nothing but the mark that it was viewed. An invoice whose sharing you
  stopped, or that you voided, is in the list but does not open.
- **Quotes** with their status and how long they are valid. A click opens the quote's page, where the
  customer picks options and accepts or declines it. Drafts never show, and without a quote there is
  no such list.
- **A year of invoices** as one download. With a [PDF renderer](/guide/configuration#pdf-attachments) on the server
  these are PDFs, else pages to print. An invoice that has a ZUGFeRD PDF comes as the one you sent, not
  as a new one. With more than 200 documents in a year, the portal offers its quarters.

The customer can also remove a saved card. Amounts are written in the customer's language, as on the
documents.

### Messages About an Invoice

The customer can write to you about an invoice in the portal, and you answer on the invoice's page,
under **Messages**. Both sides see every message and when it was written. On yours, the customer sees
the name of your business, and your team sees who wrote it.

- **When the customer writes**, the bell in the header names them and opens the invoice at the
  message, and an email with the message goes to your company address. Turn that email off under
  **Settings > Email > Notifications**.
- **When you write**, the customer gets an email with your message and a link to the portal, in the
  language of the invoice, or else theirs. The line under the field says so before you send, or why
  there is no email: the portal is off, no address is saved, email is not set up, or the invoice is
  still a draft. If the email can't be sent, your message is still saved and the page tells you.

Answer on the invoice's page, not by replying to the email: a reply doesn't reach the customer.
Writing needs the permission to change invoices; everybody who can see an invoice can read its
messages. An invoice in the trash keeps them, but nobody can add one.

Keep a message to the invoice: an offer or a request for a review can turn the email into
advertising, which needs the customer's consent in many countries.

## Batch Operations

Select multiple customers for bulk deletion. Customers with existing invoices cannot be deleted — remove or reassign their invoices first.

## CSV Export

Export your full customer list as a CSV file.
