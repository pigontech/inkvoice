# Expenses

Keep what you spend next to what you bill: the [reports](/features/reports) set it off against your income, and what you spent for a customer goes onto an invoice in one click.

## Adding an expense

1. Open **Expenses** and choose **Add expense**
2. Fill in the vendor, the date, a description and a category. Vendors and categories you used before come up as suggestions
3. Enter the amount before tax and pick a tax. The total with tax is shown under it
4. Attach the receipt: a photo or a PDF, up to 10 MB
5. Save

An expense in a foreign currency keeps the exchange rate of its date, and you can change it.

## Mileage

For a trip with your own car, turn on **Mileage (distance × rate)** in the expense and enter the distance and the rate. Inkvoice works out the amount: 120 km × €0.30 = €36.00. **Double it for the way back** saves you the sum for a return trip. Put where you went and why into the description, as tax offices ask for it.

Set the rate and the unit (kilometers or miles) that new mileage expenses start with under **Settings → General → Mileage**. A rate has up to four decimals. Inkvoice doesn't come with official rates: they change, and they depend on the country and the vehicle. A new default leaves the expenses alone that you already have.

Billed to a customer, a mileage expense becomes a line with the distance as its quantity, such as 120 km at €0.30. Turn the switch off to make it a normal expense. The amount stays.

## Finding expenses

Search the Expenses page, or filter it by date and by customer. The filters work together, and the list, the numbers on the tabs and **Export CSV** follow them. **Recurring** always shows every schedule.

## Billing an expense to a customer

Turn on **Billable to customer** and choose the customer. **Re-bill to client** then makes a draft invoice with the expense on it, and the expense links to it. The **Unbilled** tab lists what still waits.

To bill several at once, tick them on the Expenses page and choose **Re-bill to client**. Inkvoice makes one draft invoice per customer and currency, with a line for each expense, oldest first. If one of the ticked expenses has no customer, is not billable or is billed already, no invoice is made, and the message says which one it is. A single draft opens right away.

## Expenses that repeat

Rent, hosting, insurance: turn on **Repeat this expense**. See [Recurring Expenses](/features/recurring#recurring-expenses).

## Import and export

**Import CSV** and **Export CSV** are on the Expenses page. The file can be in UTF-8, in UTF-16 or in what Excel on Windows saves in your country. Amounts such as 1,234.56 and 1.234,56 and dates such as 2026-12-28, 28.12.2026, 28. 12. 2026, 12/28/2026, 28-Dec-26 and 28 déc. 2026, with or without a time, are read. The name of a month can be in English, German, French, Spanish or Turkish. A number that can be read both ways, such as `1.250`, is read the way the other numbers in the file are written, or in your number format if they don't show it. When every date in the file can be read both ways, such as `05/12/2026`, your date format decides, or your region if the format starts with the year. The preview says how such a date is read, and lists every row it can't read, with the reason.

The [accounting export](/features/accounting-export) writes files for QuickBooks and Xero.

The API is described under [Expenses API](/api/expenses).
