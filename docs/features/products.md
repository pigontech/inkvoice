# Products & Services

Maintain a catalog of the products and services you offer. When adding line items to an invoice or quote, you can pick from the catalog to auto-fill the description, price, unit, and tax rate.

## Product Fields

| Field | Description |
|-------|-------------|
| **Name** | Product or service name (required) |
| **Description** | Detailed description |
| **SKU** | Stock keeping unit code |
| **Unit price** | Default price per unit, with up to six decimals (0.0125 per request) |
| **Unit** | Unit type — piece, hour, day, kg, meter, lump sum, or custom |
| **Category** | Service, goods, subscription, or custom categories |
| **Tax** | Default tax rate applied when adding this product to an invoice |
| **Active** | Whether the product shows up in the item search on invoices and quotes |

## Categories

Create custom categories to organize your products. Categories are managed from the **Product settings** page.

## Units

Define custom unit types beyond the built-in options (piece, hour, day, kg, meter, lump sum). Manage units from the **Product settings** page.

## Deactivation

Products used on existing invoices cannot be deleted. Instead, deactivate them to hide them from the catalog. Deactivated products can be reactivated at any time.

## CSV Import and Export

**Import CSV** and **Export CSV** are on the Products page. The file can be in UTF-8, in UTF-16 or in what Excel on Windows saves in your country. Prices such as 1,234.56 and 1.234,56 are read. A number that can be read both ways, such as `1.250`, is read the way the other numbers in the file are written, or in your number format if they don't show it. The preview lists every row it can't read, with the reason.
