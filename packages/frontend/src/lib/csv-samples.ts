export type CsvImportResource = "customers" | "products" | "expenses" | "invoices" | "time";

/**
 * Example files for the CSV imports. The headers are the field names the
 * server matches on its own, so a sample maps itself in the next step.
 */
const SAMPLES: Record<CsvImportResource, string[][]> = {
  customers: [
    [
      "name",
      "contact_person",
      "email",
      "extra_emails",
      "phone",
      "address_line1",
      "address_line2",
      "city",
      "state",
      "postal_code",
      "country",
      "tax_id",
      "notes",
    ],
    [
      "Example Studio LLC",
      "Jordan Reed",
      "billing@example.com",
      "events@example.com, office@example.com",
      "+1 555 0100",
      "100 Main Street",
      "Suite 4",
      "Springfield",
      "IL",
      "62701",
      "US",
      "",
      "",
    ],
    [
      "Beispiel GmbH",
      "",
      "rechnung@example.de",
      "",
      "+49 30 1234567",
      "Hauptstraße 5",
      "",
      "Berlin",
      "",
      "10115",
      "DE",
      "DE123456789",
      "Pays by bank transfer",
    ],
  ],
  products: [
    ["name", "description", "sku", "unit_price", "unit", "category"],
    [
      "Website design",
      "Design of a five page website",
      "WEB-001",
      "1500.00",
      "lump_sum",
      "service",
    ],
    ["Consulting", "Hourly consulting", "CONS-H", "95.00", "hour", "service"],
  ],
  expenses: [
    ["vendor", "category", "description", "expense_date", "amount"],
    ["Paper & Co", "Office", "Printer paper, 5 packs", "2026-01-15", "24.90"],
    ["Example Hosting", "Hosting", "Server for January", "2026-01-31", "49.00"],
  ],
  // Rows that share a number become one invoice with several lines.
  invoices: [
    [
      "invoice_number",
      "customer_name",
      "customer_email",
      "issue_date",
      "due_date",
      "status",
      "currency",
      "description",
      "quantity",
      "unit_price",
      "tax_rate",
      "notes",
    ],
    [
      "INV-1001",
      "Example Studio LLC",
      "billing@example.com",
      "2026-01-10",
      "2026-02-09",
      "paid",
      "USD",
      "Website design",
      "1",
      "1500.00",
      "0",
      "",
    ],
    [
      "INV-1002",
      "Example Studio LLC",
      "billing@example.com",
      "2026-02-01",
      "2026-03-03",
      "sent",
      "USD",
      "Consulting",
      "4",
      "95.00",
      "0",
      "Thank you for your business",
    ],
    [
      "INV-1002",
      "Example Studio LLC",
      "billing@example.com",
      "2026-02-01",
      "2026-03-03",
      "sent",
      "USD",
      "Hosting",
      "1",
      "49.00",
      "0",
      "Thank you for your business",
    ],
  ],
  time: [
    ["date", "hours", "client", "project", "task", "notes", "billable", "rate", "person"],
    ["2026-01-12", "2.5", "Example Studio LLC", "Website", "Design", "Home page", "yes", "95", ""],
    ["2026-01-13", "1:30", "Example Studio LLC", "Website", "Support", "", "no", "", ""],
  ],
};

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The sample file for an import, as CSV text. */
export function sampleCsv(resource: CsvImportResource): string {
  return `${SAMPLES[resource].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/** Saves the sample file for an import, such as inkvoice-customers-sample.csv. */
export function downloadSampleCsv(resource: CsvImportResource) {
  const blob = new Blob([sampleCsv(resource)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `inkvoice-${resource}-sample.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Whether a picked or dropped file looks like a CSV file. */
export function isCsvFile(file: File): boolean {
  return /\.csv$/i.test(file.name) || file.type === "text/csv";
}
