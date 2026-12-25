# Migrate from Akaunting to Inkvoice

Akaunting exports customers and invoices as Excel files. The customers come over almost as they are. An invoice is spread over several sheets, with its lines on one, its customer on another and its payments on a third, so you join them first with one row of formulas from this page.

Plan an afternoon, most of it for checking.

::: info Which versions
Written for Akaunting 3.3.3, for the self-hosted app and for Akaunting's own cloud. In Inkvoice you need version 0.9.0 or later, or Inkvoice Cloud. The Free plan there holds 5 customers.
:::

## Before you switch

Akaunting is an accounting app, and Inkvoice is for invoicing. Check these first:

- **Bookkeeping.** Inkvoice has no bank accounts with balances, transfers, vendors or bills. It has [expenses](/api/expenses), [reports](/features/reports) and an [export for your accountant](/features/accounting-export).
- **Apps.** What you added from Akaunting's app store has no counterpart here, apart from Inkvoice's own [plugins](/features/plugins).
- **Several companies.** Inkvoice is one business per install. Export each company on its own.
- **Payments with their own dates, recurring invoices, attachments and categories** don't come over with the files. An invoice gets one payment with the whole amount paid, dated on the last payment.
- **Item descriptions.** Akaunting's export has the description of the item, not the text you typed on the invoice. Only the item's name comes over.

The export changes nothing in Akaunting. Keep it running until you have checked your data in Inkvoice.

## 1. Set up Inkvoice

1. Install Inkvoice and sign in, see [Getting Started](/guide/getting-started), or create a workspace on [Inkvoice Cloud](https://cloud.inkvoice.app).
2. Fill in **Settings**: company name, address and tax ID, logo, default currency, payment terms and email.

## 2. Export from Akaunting

**Export** in the menu of the customer or invoice list saves only as many records as one page of the list shows, which is 25 unless you changed it. The highest page size under **Settings → Default → Records Per Page** is 100. To get all of them at once, open the export's address yourself while you are signed in:

```text
https://akaunting.example.com/1/sales/customers/export?limit=10000
https://akaunting.example.com/1/sales/invoices/export?limit=10000
```

Put in your own address. The `1` is the number of the company, as in the address of every page in Akaunting. You get two `.xlsx` files. Compare the number of rows with the lists in Akaunting before you go on.

If the server gives up on thousands of invoices, take them in parts: `?limit=1000&page=1`, then `&page=2` and so on, and import one file after the other.

## 3. Prepare the customers file

Open the customers file in a spreadsheet app and save its first sheet, `customers`, as a CSV file. That is all. Further contact persons are on the second sheet and are not part of it.

## 4. Prepare the invoices file

Google Sheets, LibreOffice Calc and Excel all work. The formulas below are for an app set to English.

- **Google Sheets:** you can set that for one file, under **File → Settings → Locale → United States**.
- **LibreOffice:** open **Tools → Options → LibreOffice Calc → Formula** (on a Mac **LibreOffice → Settings**). Set the formula syntax to **Excel A1**, tick **Use English function names**, and put a comma as the separator for **Function**. Without that the cells say `#NAME?` or `Err:508`. When you paste, leave **Tab** and **Evaluate formulas** ticked.
- **Excel** in another language has other names for the functions.

1. Open the invoices file. It has six sheets, among them `invoices`, `invoice_items`, `invoice_totals` and `invoice_transactions`. Leave their names as they are.
2. Add an empty sheet and name it `inkvoice`.
3. Copy this block, click cell **A1** of the new sheet and paste. It is two rows, the headers and the formulas, in 16 columns.

   ```text
   invoice_number	customer_name	customer_email	issue_date	due_date	status	currency	item_name	quantity	unit_price	line_tax	discount	total	amount_paid	paid_date	notes
   =invoice_items!$A2	=INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("contact_name",invoices!$1:$1,0))	=INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("contact_email",invoices!$1:$1,0))&""	=TEXT(INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("invoiced_at",invoices!$1:$1,0)),"yyyy-mm-dd")	=TEXT(INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("due_at",invoices!$1:$1,0)),"yyyy-mm-dd")	=INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("status",invoices!$1:$1,0))	=INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("currency_code",invoices!$1:$1,0))	=INDEX(invoice_items!$A2:$AZ2,MATCH("item_name",invoice_items!$1:$1,0))	=INDEX(invoice_items!$A2:$AZ2,MATCH("quantity",invoice_items!$1:$1,0))	=INDEX(invoice_items!$A2:$AZ2,MATCH("total",invoice_items!$1:$1,0))/INDEX(invoice_items!$A2:$AZ2,MATCH("quantity",invoice_items!$1:$1,0))	=INDEX(invoice_items!$A2:$AZ2,MATCH("tax",invoice_items!$1:$1,0))	=SUMIFS(invoice_totals!$D:$D,invoice_totals!$A:$A,$A2,invoice_totals!$B:$B,"discount")	=INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("amount",invoices!$1:$1,0))	=SUMIF(invoice_transactions!$A:$A,$A2,invoice_transactions!$D:$D)	=IFERROR(TEXT(INDEX(invoice_transactions!$C:$C,MATCH($A2,invoice_transactions!$A:$A,0)),"yyyy-mm-dd"),"")	=INDEX(invoices!$A:$AZ,MATCH($A2,invoices!$A:$A,0),MATCH("notes",invoices!$1:$1,0))&""
   ```

4. Look at the last row number of the sheet `invoice_items`. In `inkvoice`, copy row 2 down to the same row. Every line of every invoice now has a row with its customer, dates and amounts. Rows below that show `0`: delete them.
5. Save the sheet `inkvoice` as a CSV file.

The price in the file is what is left after the line's own discount and without included taxes. The discount on the whole invoice has its own column.

::: tip Without the lines
For old invoices that are paid, their amount may be enough. Save the sheet `invoices` as a CSV file and import that. Every invoice then gets one line with its whole amount and no tax, and a partly paid one comes in as unpaid, because that sheet doesn't say how much was paid. The preview lists those.
:::

## 5. Import, customers first

1. **Customers → Import CSV**, with the customers file.
2. **Invoices → Import**, with the invoices file and **CSV file** as the source. The columns are matched for you. Preview before you import.

The preview lists each invoice it can't use, with the reason. **Line items add up to …, but the total is …** means that Akaunting put something on the invoice that is not a line, such as a shipping fee from an app. Add it as a line in the CSV file, or enter that invoice by hand.

Nothing is emailed and nobody is charged. An invoice number that is already in Inkvoice is skipped, so you can run the import again.

## 6. Check the totals

In the sheet `invoices`, add up the column `amount`. In Inkvoice, **Invoices → Export CSV** gives you the same invoices with their totals and what was paid. Compare the number of invoices and the sum for each currency, then open a few invoices next to Akaunting: one with a discount, one with an included tax, a partly paid one.

## 7. Continue your numbering

Imported invoices keep their numbers. Inkvoice numbers new ones from the pattern in **Settings → Invoicing → Number patterns**, and goes on from the highest number in use that starts the same way. Akaunting's usual numbers, such as `INV-00042`, are `INV-{SEQ5}`, and the next invoice is `INV-00043`. The number the next invoice gets is shown under the pattern.

## What goes where

| Akaunting | Inkvoice |
|---|---|
| Customer | Customer, with email, phone, tax number and address. Website, currency, reference and further contact persons are not imported. |
| Invoice | Invoice, with its number, dates, currency, lines, discount and notes. |
| Draft / Sent / Viewed / Partial / Paid | Draft, sent, sent, partly paid and paid. An unpaid invoice past its due date is overdue. |
| Cancelled | Void. |
| Taxes on a line | One tax rate, worked out from the amount of tax on the line. Two taxes are added up. An included tax is taken out of the price. |
| Payments | One payment on each invoice, for the amount paid, dated on the last payment. |
| Items | Not in these files. They can come in as a CSV under **Products → Import CSV**, from **Items → Export** in Akaunting, where you match the columns yourself. |
| Bills, vendors, accounts, transfers, recurring invoices, categories, attachments | Not imported. |

## Checklist

- [ ] Both files exported with all rows, and kept safe
- [ ] Company details, logo, payment terms and email set up in **Settings**
- [ ] Customers imported, then invoices
- [ ] Number of invoices and total for each currency match
- [ ] Number pattern in **Settings → Invoicing** matches your Akaunting numbers
- [ ] Recurring invoices set up again under **Recurring**, and turned off in Akaunting
- [ ] Online payments connected again, if you take them ([Online Payments](/features/payments))
