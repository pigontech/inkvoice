# Migrate from InvoicePlane to Inkvoice

InvoicePlane has no export for its data. It keeps everything in a MySQL or MariaDB database though, and three queries turn that into CSV files Inkvoice reads: your customers, your products, and your invoices with their lines. You run them in phpMyAdmin or on the command line. They only read, and change nothing in InvoicePlane.

Plan an afternoon, most of it for checking.

::: info Which versions
The queries were tried on InvoicePlane 1.7.2 with MariaDB 11.4, MySQL 8.4 and MySQL 5.7, and also fit the tables of version 1.5.0. In Inkvoice you need version 0.9.0 or later, or Inkvoice Cloud. The Free plan there holds 5 customers.
:::

## Before you switch

Check these first, because they don't come over or work differently:

- **Payments with their own dates.** An invoice gets one payment with the whole amount paid, dated on the last payment.
- **Quotes, recurring invoices, attachments, notes, custom fields, projects and tasks** are not in the files.
- **One currency.** InvoicePlane has one currency for the whole install, and every invoice gets that one.
- **Taxes.** InvoicePlane has a tax for each line and taxes on the whole invoice. In Inkvoice each line has one rate, with both added up.
- **Client logins.** Customers don't get an account in Inkvoice. They open an invoice with its link, or all of theirs in the [client portal](/features/customers#client-portal), without signing in.

Keep InvoicePlane running until you have checked your data in Inkvoice, and make a copy of its database before you turn it off.

## 1. Set up Inkvoice

1. Install Inkvoice and sign in, see [Getting Started](/guide/getting-started), or create a workspace on [Inkvoice Cloud](https://cloud.inkvoice.app).
2. Fill in **Settings**: company name, address and tax ID, logo, default currency, payment terms and email.

## 2. Get the three files

### With phpMyAdmin

1. Open your InvoicePlane database and click the **SQL** tab.
2. Paste the first query below and click **Go**. You see the first 25 rows.
3. Under the table, in the box **Query results operations**, click **Export**. The **Export** tab at the top of the page is a different one: it exports the whole database.
4. Leave **Quick** on, pick **CSV** as the format (not "CSV for MS Excel") and click **Export**. The file has all rows, not only the 25.
5. Do the same with the other two queries.

### On the command line

Save each query as a file, then run this for `customers`, `products` and `invoices`. It asks for the database password. The user, the password and the name of the database are in InvoicePlane's `ipconfig.php`.

```bash
mysql --batch --default-character-set=utf8mb4 -u DB_USER -p DB_NAME < invoices.sql | perl -pe 'chomp; s/"/""/g; s/\t/","/g; s/\\(.)/{n=>"\n",t=>" ",0=>""}->{$1}\/\/$1/ge; $_="\"$_\"\n"' > invoices.csv
```

The part after `|` turns the output of `mysql` into a CSV file. On newer MariaDB installs the program is called `mariadb`.

### Customers

```sql
SELECT
  TRIM(CONCAT(c.client_name, ' ', COALESCE(c.client_surname, ''))) AS name,
  COALESCE(c.client_email, '') AS email,
  COALESCE(NULLIF(c.client_phone, ''), c.client_mobile, '') AS phone,
  COALESCE(c.client_address_1, '') AS address_line1,
  COALESCE(c.client_address_2, '') AS address_line2,
  COALESCE(c.client_city, '') AS city,
  COALESCE(c.client_state, '') AS state,
  COALESCE(c.client_zip, '') AS postal_code,
  COALESCE(c.client_country, '') AS country,
  COALESCE(NULLIF(c.client_vat_id, ''), c.client_tax_code, '') AS tax_id
FROM ip_clients c
ORDER BY c.client_id;
```

This takes all clients, inactive ones too. To leave those out, add `WHERE c.client_active = 1` above the last line. A client who still has invoices is created again with the invoices, but then without an address.

### Products

```sql
SELECT
  p.product_name AS name,
  COALESCE(p.product_description, '') AS description,
  COALESCE(p.product_sku, '') AS sku,
  COALESCE(p.product_price, 0) AS unit_price,
  COALESCE(u.unit_name, '') AS unit
FROM ip_products p
LEFT JOIN ip_units u ON u.unit_id = p.unit_id
ORDER BY p.product_id;
```

### Invoices

```sql
SELECT
  COALESCE(NULLIF(i.invoice_number, ''), CONCAT('DRAFT-', i.invoice_id)) AS invoice_number,
  TRIM(CONCAT(c.client_name, ' ', COALESCE(c.client_surname, ''))) AS customer_name,
  COALESCE(c.client_email, '') AS customer_email,
  i.invoice_date_created AS issue_date,
  i.invoice_date_due AS due_date,
  ELT(i.invoice_status_id, 'draft', 'sent', 'sent', 'paid') AS status,
  COALESCE((SELECT setting_value FROM ip_settings
            WHERE setting_key = 'currency_code' LIMIT 1), '') AS currency,
  IF(l.item_id IS NULL, 'Discount', l.item_name) AS item_name,
  IF(l.item_id IS NULL, '', l.description) AS description,
  IF(l.item_id IS NULL, 1, l.quantity) AS quantity,
  IF(l.item_id IS NULL, a.invoice_total - l.amount, l.unit_price) AS unit_price,
  IF(l.item_id IS NULL, 0, l.tax_rate) AS tax_rate,
  IF(l.item_id IS NULL, 0, l.line_discount) AS line_discount,
  a.invoice_total AS total,
  COALESCE(a.invoice_paid, 0) AS amount_paid,
  COALESCE((SELECT MAX(p.payment_date) FROM ip_payments p
            WHERE p.invoice_id = i.invoice_id), '') AS paid_date,
  COALESCE(i.invoice_terms, '') AS notes
FROM ip_invoices i
JOIN ip_clients c ON c.client_id = i.client_id
JOIN ip_invoice_amounts a ON a.invoice_id = i.invoice_id
JOIN (
  -- One row for each line, and one with the sum of the lines (item_id is NULL)
  SELECT
    n.invoice_id,
    n.item_id,
    COUNT(*) AS line_count,
    MAX(n.item_order) AS item_order,
    MAX(n.item_name) AS item_name,
    MAX(n.description) AS description,
    MAX(n.quantity) AS quantity,
    MAX(n.unit_price) AS unit_price,
    MAX(n.tax_rate) AS tax_rate,
    MAX(n.line_discount) AS line_discount,
    SUM(ROUND((n.subtotal - n.line_discount) * (1 + n.tax_rate / 100), 2)) AS amount
  FROM (
    SELECT
      it.invoice_id,
      NULLIF(it.item_id, 0) AS item_id,
      it.item_order,
      it.item_name,
      COALESCE(it.item_description, '') AS description,
      it.item_quantity AS quantity,
      it.item_price AS unit_price,
      am.item_subtotal AS subtotal,
      -- The tax of the line, and the taxes on the whole invoice
      COALESCE(t.tax_rate_percent, 0) + COALESCE(w.rate, 0)
        + COALESCE(w.rate_on_tax, 0) * COALESCE(t.tax_rate_percent, 0) / 100 AS tax_rate,
      -- A discount that lowered the tax belongs to the line
      IF(ABS(am.item_tax_total - am.item_subtotal * COALESCE(t.tax_rate_percent, 0) / 100) < 0.006,
         0, am.item_subtotal + am.item_tax_total - am.item_total) AS line_discount
    FROM ip_invoice_items it
    JOIN ip_invoice_item_amounts am ON am.item_id = it.item_id
    LEFT JOIN ip_tax_rates t ON t.tax_rate_id = it.item_tax_rate_id
    LEFT JOIN (
      SELECT r.invoice_id, SUM(wt.tax_rate_percent) AS rate,
        SUM(IF(r.include_item_tax = 1, wt.tax_rate_percent, 0)) AS rate_on_tax
      FROM ip_invoice_tax_rates r
      JOIN ip_tax_rates wt ON wt.tax_rate_id = r.tax_rate_id
      GROUP BY r.invoice_id
    ) w ON w.invoice_id = it.invoice_id
  ) n
  GROUP BY n.invoice_id, n.item_id WITH ROLLUP
) l ON l.invoice_id = i.invoice_id
-- The sum is only a line of its own when a discount is missing from the lines
WHERE l.item_id IS NOT NULL OR ABS(a.invoice_total - l.amount) > 0.01 * l.line_count
ORDER BY i.invoice_id, l.item_id IS NULL, l.item_order, l.item_id;
```

The first line of each file has Inkvoice's own field names, so every column is matched for you.

**Discounts.** Depending on its calculation setting, InvoicePlane takes a discount off before or after tax. Where the discount lowered the tax, it lowers the price of the line. Where it did not, the invoice gets a line called "Discount" without tax. The total is the same as in InvoicePlane in both cases.

## 3. Import, in this order

1. **Customers → Import CSV**, with `customers.csv`.
2. **Products → Import CSV**, with `products.csv`.
3. **Invoices → Import**, with `invoices.csv` and **CSV file** as the source. Preview before you import.

The preview lists each invoice it can't use, with the reason. These are the usual ones:

- **Negative amounts (credit notes) are not imported.** InvoicePlane's credit invoices are invoices below zero. InvoicePlane leaves the invoice they correct open, so it comes in as open too. Create the credit note in Inkvoice from that invoice.
- **The number belongs to two customers.** InvoicePlane allows a number twice. Change one of them there and run the query again.

Nothing is emailed and nobody is charged. An invoice number that is already in Inkvoice is skipped, so you can run the import again.

## 4. Check the totals

Run this in InvoicePlane's database:

```sql
SELECT
  COUNT(*) AS invoices,
  SUM(a.invoice_total) AS total,
  SUM(a.invoice_total - COALESCE(a.invoice_paid, 0)) AS open_amount
FROM ip_invoices i
JOIN ip_invoice_amounts a ON a.invoice_id = i.invoice_id
WHERE i.invoice_status_id <> 1 AND a.invoice_total >= 0;
```

It counts what is not a draft and not a credit invoice. In Inkvoice, **Invoices → Export CSV** gives you the same invoices with their totals and what was paid. Then open a few invoices next to InvoicePlane: one with a discount, one with two taxes, a partly paid one.

## 5. Continue your numbering

Imported invoices keep their numbers. Inkvoice numbers new ones from the pattern in **Settings → Invoicing → Number patterns**, and goes on from the highest number in use that starts the same way. Set it to the format of your invoice group (**Settings → Invoice Groups** in InvoicePlane):

| InvoicePlane | Left pad | Inkvoice |
|---|---|---|
| <code v-pre>{{{id}}}</code>, the default | 0 | `{SEQ}` |
| <code v-pre>INV-{{{id}}}</code> | 5 | `INV-{SEQ5}` |
| <code v-pre>{{{year}}}-{{{id}}}</code> | 4 | `{YYYY}-{SEQ4}` |
| <code v-pre>{{{year}}}/{{{month}}}/{{{id}}}</code> | 0 | `{YYYY}/{MM}/{SEQ}` |

With a year in the pattern, Inkvoice starts at 1 again every new year. The number the next invoice gets is shown under the pattern. Use **Next number** if it should go on from a higher one.

## What goes where

| InvoicePlane | Inkvoice |
|---|---|
| Client | Customer, with address, email, phone (or mobile) and VAT ID (or tax code). A surname is added to the name. |
| Product | Product, with its description, SKU, price and unit. |
| Invoice | Invoice, with its number, dates, lines, terms (in the notes) and total. |
| Draft / Sent / Viewed / Paid | Draft, sent, sent and paid. An unpaid invoice past its due date is overdue. |
| Payments | One payment on each invoice, for the amount paid, dated on the last payment. |
| Invoice marked as paid without a payment | Paid in full, dated on the due date. |
| Draft without a number | Draft with the number `DRAFT-` and InvoicePlane's ID. |
| Credit invoice, quote, recurring invoice, attachment, custom field, project, task | Not imported. |

## Checklist

- [ ] The three files exported and a copy of InvoicePlane's database kept safe
- [ ] Company details, logo, payment terms and email set up in **Settings**
- [ ] Customers, products and invoices imported
- [ ] Number of invoices, total and open amount match
- [ ] Credit notes created again where InvoicePlane had credit invoices
- [ ] Number pattern in **Settings → Invoicing** matches your InvoicePlane numbers
- [ ] Recurring invoices set up again under **Recurring**, and turned off in InvoicePlane
- [ ] Online payments connected again, if you take them ([Online Payments](/features/payments))
