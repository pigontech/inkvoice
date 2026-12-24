# Accounting Export

Inkvoice can export your invoices, credit notes, payments and expenses as CSV files formatted for import into **QuickBooks Online** or **Xero**, and invoices, credit notes and payments as a **DATEV** Buchungsstapel for a German tax advisor. It's a one-way hand-off: Inkvoice does not sync data back, so you can keep invoicing in Inkvoice while your accountant books the figures in their ledger.

## How it works

Open **Reports → Accounting export** and:

1. Choose a target format: **QuickBooks Online**, **Xero** or **DATEV**.
2. Pick a date range. The presets respect your [fiscal-year start month](./reports) setting.
3. (Xero only) Optionally set the sales/expense account codes.
4. Download a CSV for each dataset you need: **Invoices**, **Payments**, **Expenses**, and **Credit notes** for QuickBooks. For Xero, the invoices file has the credit notes in it.

## What's exported

- **Invoices:** finalized invoices (`sent`, `paid`, `partially paid`, `overdue`, `written off`, `complete`), filtered by issue date, **one row per line item** grouped by invoice number. Drafts and voided invoices are excluded.
- **Credit notes:** issued [credit notes](/features/invoices#credit-notes-and-refunds), filtered by their own issue date, one row per line item. Xero reads them from the invoices file, QuickBooks from a file of their own. See [Credit notes](#credit-notes).
- **Payments:** recorded payments, filtered by payment date, as a **bank-statement-style CSV** you import to a bank/clearing account and reconcile against the invoices. A payment by credit is no money on the account, so it is left out: apply that credit to the invoice in your ledger. A credit note that was [paid back](/features/invoices#credit-notes-and-refunds) has a row with a negative amount.
- **Expenses:** expenses, filtered by expense date, mapped to **bills / purchases**.

## Conventions

- **Native amounts.** Figures are exported in each document's own currency, with a `Currency` column. QuickBooks/Xero perform any currency conversion on their side. There is no base-currency consolidation here.
- **Discounts are in the lines.** A discount on the whole invoice is spread over its lines, so price, amount and tax of each line are what is left after it, and the lines add up to what the customer owes. There is no separate discount line: QuickBooks does not import negative lines, and Xero takes a discount only as a percentage of a line. An invoice from before version 0.3.4 charged the tax on the amount before that discount. The Xero file has that tax, but QuickBooks works the tax out itself from the lines, so it comes to less there than on the invoice: correct it by hand.
- **ISO dates.** Dates are `YYYY-MM-DD`. If your accounting organization expects a different date format, adjust it during import.
- **Quantity times price makes the amount.** Xero gets no line amount, it multiplies the two. So the unit price of an invoice line (`UnitAmount` for Xero, `ItemRate` for QuickBooks) has four decimals where two do not give the amount on the invoice, for example at a price of 0.025, after a discount or when your prices include tax. If four are not enough either, which takes a large quantity, the line has quantity `1` and its whole amount as the price.

## Credit notes

Up to version 0.7.1 the files for QuickBooks and Xero had no credit notes. **If you entered some in your accounting by hand, leave them out of the import**, or they count twice.

- **Xero** has no import of its own for credit notes. It goes by the sign of `UnitAmount`: a negative one makes a credit note, and the quantity stays positive. So the invoices file has the credit notes among the invoices, with negative amounts and the number of their invoice as `Reference`. A credit note has no due date in Inkvoice, but Xero wants the column filled, so it is the issue date.
- **QuickBooks Online** imports credit notes separately and takes no negative amounts. So they have a file of their own, with positive amounts and the number of their invoice as `Memo`. QuickBooks takes up to 100 credit notes at a time: for more, export shorter periods one after the other.
- **Check documents with mixed signs by hand.** An invoice with a negative line, such as a rebate, and a credit note that takes such a line back have positive and negative amounts in one document. QuickBooks doesn't take negative lines, and Xero doesn't say what it makes of them.
- We know these rules from the guides for both programs and have not tried the files with an account of our own. Look at the drafts in Xero, and at the first few credit notes in QuickBooks, before you approve them. If something is off, please [tell us](https://github.com/pigontech/inkvoice/issues).

## Early payment discounts

When a customer takes an [early payment discount](/features/invoices#early-payment-discount-skonto), the
payment is less than the invoice. The files for Xero and QuickBooks have the invoice in full and the
payment as it came in, and nothing about the discount: Inkvoice has no document for it that these
programs could take. So a rest stays open there until you book it:

- **Xero:** add a credit note for the discount and allocate it to the invoice.
- **QuickBooks Online:** add a credit memo for the discount and use it when you match the payment.

Use the tax rates of the invoice only if the discount lowers the tax where you are, otherwise no tax.
Ask your accountant whether your customer needs a credit note from you as well.

The [tax summary](./reports.md#tax-summary) has the discounts of a period with their tax by rate. The DATEV file
books them, see [below](#early-payment-discounts-in-datev).

## Xero account codes & tax types

Xero's invoice/bill import requires an **Account Code** and **Tax Type** on every line, which Inkvoice can't know from your chart of accounts. The export fills them with safe defaults you should review:

- **Account Code:** taken from the export panel (default `200` for sales, `400` for expenses). Change these to match your Xero accounts.
- **Tax Type:** `Tax Exempt` for zero-rate lines, otherwise `Tax on Sales` / `Tax on Purchases`. The actual tax value is always in the `TaxAmount` column. Adjust the tax type to match your org's configured rates if needed.

## Column mappings

### Invoices → Xero (Sales Invoices)

| Xero column | Inkvoice field |
|---|---|
| ContactName | Customer name |
| EmailAddress | Customer email |
| POAddressLine1 / POCity / PORegion / POPostalCode / POCountry | Customer address |
| InvoiceNumber | Invoice number |
| Reference | Invoice notes. For a credit note, the number of its invoice |
| InvoiceDate | Issue date |
| DueDate | Due date. For a credit note without one, its issue date |
| Description | Line item description |
| Quantity | Line quantity |
| UnitAmount | Line unit price after the invoice discount, negative on a credit note |
| AccountCode | Sales account code (default `200`) |
| TaxType | Derived from the line tax rate |
| TaxAmount | Line tax amount after the invoice discount, negative on a credit note |
| Currency | Invoice currency |

### Invoices → QuickBooks Online (Invoices)

| QuickBooks column | Inkvoice field |
|---|---|
| InvoiceNo | Invoice number |
| Customer | Customer name |
| InvoiceDate | Issue date |
| DueDate | Due date |
| Item(Product/Service) | Blank (map a default product/service on import) |
| ItemDescription | Line item description |
| ItemQuantity | Line quantity |
| ItemRate | Line unit price after the invoice discount |
| ItemAmount | Line total after the invoice discount |
| Currency | Invoice currency |
| Taxable | `Y`/`N` from the line tax rate |
| TaxRate | Line tax rate |

### Credit notes → QuickBooks Online (Credit notes)

| QuickBooks column | Inkvoice field |
|---|---|
| CreditNoteNo | Credit note number |
| Customer | Customer name |
| CreditNoteDate | Issue date |
| Item(Product/Service) | Blank (map a default product/service on import) |
| ItemDescription | Line item description |
| ItemQuantity | Line quantity |
| ItemRate | Line unit price after the discount, as a positive amount |
| ItemAmount | Line total after the discount, as a positive amount |
| Currency | Credit note currency |
| Taxable | `Y`/`N` from the line tax rate |
| TaxRate | Line tax rate |
| Memo | `Invoice <number>`, or the notes of a credit note without an invoice |

### Payments → Xero (Bank Statement)

| Xero column | Inkvoice field |
|---|---|
| Date | Payment date |
| Amount | Payment amount |
| Payee | Customer name |
| Description | `Invoice <number>`, or `Refund <number>` for a credit note that was paid back |
| Reference | Payment reference (falls back to invoice number) |

### Payments → QuickBooks Online (Bank Transactions)

| QuickBooks column | Inkvoice field |
|---|---|
| Date | Payment date |
| Description | `<Customer> - Invoice <number> (reference)`, or `<Customer> - Refund <number>` for a credit note that was paid back |
| Amount | Payment amount |

### Expenses → Xero (Bills / Purchases)

| Xero column | Inkvoice field |
|---|---|
| ContactName | Vendor |
| InvoiceNumber | Receipt reference |
| InvoiceDate / DueDate | Expense date |
| Description | Expense description |
| Quantity | `1` |
| UnitAmount | Expense amount (pre-tax) |
| AccountCode | Expense account code (default `400`) |
| TaxType | Derived from the tax rate |
| TaxAmount | Expense tax amount |
| Currency | Expense currency |

### Expenses → QuickBooks Online (Bills)

| QuickBooks column | Inkvoice field |
|---|---|
| BillNo | Receipt reference |
| Supplier | Vendor |
| BillDate / DueDate | Expense date |
| Account | Expense category |
| LineDescription | Expense description |
| LineAmount | Expense total |
| Currency | Expense currency |

## Importing the files

- **QuickBooks Online:** Settings (gear) → *Import data* → *Invoices*, *Credit notes*, *Bills*, or *Bank transactions*.
- **Xero:** *Business → Invoices / Bills → Import* for invoices and bills; *Accounting → Bank accounts → Import a Statement* for payments.

Because account and tax mapping vary by organization, review the imported data in QuickBooks/Xero before finalizing.

## Giving your accountant access

To let your accountant or tax advisor pull these files themselves, add them under **Users** with the role **External accountant**. They can open every invoice, quote, customer, product and expense and download any export, but they can't create, edit, send or delete anything.

## DATEV (Germany)

Choose **DATEV** to hand your bookings to a German Steuerberater. The download is a DATEV-Format Buchungsstapel (EXTF, format version 13), the file your advisor imports into DATEV Rechnungswesen.

### What you enter

| Field | What it is |
|---|---|
| Beraternummer | Your tax advisor's DATEV consultant number (1001 to 9999999). |
| Mandantennummer | Your client number at the advisor (1 to 99999). |
| Account length | Sachkontenlänge, usually 4. |
| Debtor account | One collective debtor account for all customers. Default: 10000 (one digit longer than the account length). |
| Bank account | Default 1200 for SKR03, 1800 for SKR04. |
| Chart of accounts | SKR03 or SKR04. |

Ask your advisor for these numbers. They are kept in your browser, so you enter them once.

### What it contains

- **Invoices:** invoices and credit notes past draft, by issue date, voided invoices left out. Each invoice is booked gross from the debtor account (Soll) to a revenue account, one booking per tax rate; a credit note books the same way on the Haben side. The invoice number goes to Belegfeld 1, the service date to Leistungsdatum and the due date to Fälligkeit.
- **Payments:** recorded payments by payment date, booked from the bank account to the debtor account, with the invoice number in Belegfeld 1 so DATEV can clear the open item. A payment by credit is left out, since nothing reached the bank: your advisor clears the invoice against the credit note. What was [paid back](/features/invoices#credit-notes-and-refunds) for a credit note is booked the other way round, on the Haben side of the bank account, with the number of the credit note.
- **Early payment discounts:** in the payments file, right after the payment that took one, with its date and the same invoice number in Belegfeld 1. So the payment and the discount together close the open item. See [below](#early-payment-discounts-in-datev).
- Expenses are not exported to DATEV: your advisor books them from the receipts.

### Revenue accounts

The revenue accounts are DATEV automatic accounts, so DATEV splits off the VAT itself:

| Case | SKR03 | SKR04 |
|---|---|---|
| 19 % | 8400 | 4400 |
| 7 % | 8300 | 4300 |
| 0 %, small business (Kleinunternehmer setting on) | 8195 | 4185 |
| 0 %, customer in another EU country (reverse charge) | 8336 | 4336 |
| 0 %, customer outside the EU (export) | 8338 | 4338 |
| Any other rate | 8200 | 4200 |

### Early payment discounts in DATEV

Files made with version 0.7.1 or older have no discounts, so the rest of such an invoice stayed open.
**If your advisor closed it by hand, do not import the payments of that period again.**

A discount (Skonto) is booked from a discount account to the debtor account, one booking per tax rate,
split in proportion to the gross amounts. Those for 19 % and 7 % are automatic accounts too, so DATEV
takes the VAT in the discount back itself:

| Case | SKR03 | SKR04 |
|---|---|---|
| 19 % | 8736 | 4736 |
| 7 % | 8731 | 4731 |
| 0 %, customer in another EU country (reverse charge) | 8742 | 4742 |
| Everything else | 8730 | 4730 |

When a [credit note](/features/invoices#credit-notes-and-refunds) for the whole invoice charges the discount
again, it is booked the other way round, on the date of the credit note.

### Rules

- The reporting currency (**Settings → General**, formerly base currency) must be **EUR**. Invoices in another currency are booked in EUR at the invoice's exchange rate, with the currency named in the Buchungstext.
- A file covers **one fiscal year**, following your fiscal-year start month, because DATEV dates carry no year.
- The file is Windows-1252 with `;` separators and a decimal comma, as DATEV expects. Bookings are not locked (Festschreibung 0), so your advisor can still correct them.
