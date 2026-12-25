import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { suggestInvoiceImportMapping } from "../services/invoice-import.service";
import { countryCode } from "../utils/country";
import { parseCsv } from "../utils/csv-parser";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-harvest-freshbooks-import.db";
let app: Hono;
let token: string;

const cell = (v: string) => (/[",;\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const file = (header: string, ...rows: string[][]) =>
  [header, ...rows.map((r) => r.map(cell).join(","))].join("\n");

// The columns of the two files Harvest exports for its invoices.
const REPORT =
  "Issue Date,Last Payment Date,ID,PO Number,Client,Subject,Invoice Amount,Paid Amount,Balance,Subtotal,Discount,Tax,Tax2,Currency,Currency Symbol,Document Type,Client Address";
const LINES =
  "Invoice ID,Client,Project,Item Type,Item Description,Item Quantity,Item Unit Price,Item Amount,Item Discount,Item Tax,Item Tax2,Currency,Invoice Type,Issue Date";

interface Report {
  id: string;
  client?: string;
  date?: string;
  paidOn?: string;
  total: string;
  paid?: string;
  balance?: string;
  subtotal: string;
  discount?: string;
  tax?: string;
  tax2?: string;
  currency?: string;
}

const reportRow = (r: Report) => [
  r.date ?? "2026-03-02",
  r.paidOn ?? "",
  r.id,
  "",
  r.client ?? "Nordwind GmbH",
  "Website",
  r.total,
  r.paid ?? "0.0",
  r.balance ?? r.total,
  r.subtotal,
  r.discount ?? "0.0",
  r.tax ?? "0.0",
  r.tax2 ?? "0.0",
  r.currency ?? "Euro - EUR",
  "€",
  "Invoice",
  "Hafenstr. 1\n20457 Hamburg",
];

interface Line {
  id: string;
  client?: string;
  type?: string;
  text: string;
  qty: string;
  price: string;
  discount?: string;
  tax?: string;
  tax2?: string;
}

const lineRow = (l: Line) => [
  l.id,
  l.client ?? "Nordwind GmbH",
  "Website",
  l.type ?? "Service",
  l.text,
  l.qty,
  l.price,
  String(Number(l.qty) * Number(l.price)),
  l.discount ?? "0.0",
  l.tax ?? "0.0",
  l.tax2 ?? "0.0",
  "Euro - EUR",
  "Free-form",
  "2026-03-02",
];

const FRESHBOOKS =
  "Client Name,Invoice #,Date Issued,Invoice Status,Date Paid,Item Name,Item Description,Rate,Quantity,Discount Percentage,Line Subtotal,Tax 1 Type,Tax 1 Amount,Tax 2 Type,Tax 2 Amount,Line Total,Currency";

async function preview(resource: string, ...files: string[]) {
  const form = new FormData();
  for (const [i, text] of files.entries()) form.append("csv", new File([text], `${i}.csv`));
  const res = await app.request(`/api/v1/${resource}/import/preview`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, ...((await res.json()) as any) };
}

/** Preview, dry run and import, as the dialog does them. */
async function importFiles(resource: string, ...files: string[]) {
  const { data } = await preview(resource, ...files);
  const send = async (dry_run: boolean) => {
    const res = await app.request(`/api/v1/${resource}/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ csv: data.csv ?? files[0], mapping: data.suggested_mapping, dry_run }),
    });
    const body = (await res.json()) as any;
    expect(body.error).toBeUndefined();
    return body.data;
  };
  const dry = await send(true);
  return { preview: data, dry, done: await send(false) };
}

const invoice = (number: string) => {
  const row = getDb()
    .query(
      `SELECT i.*, c.name AS customer FROM invoices i JOIN customers c ON c.id = i.customer_id
        WHERE i.invoice_number = ?`,
    )
    .get(number) as Record<string, any>;
  const items = getDb()
    .query(
      `SELECT description, quantity, unit_price, tax_rate FROM invoice_items
        WHERE invoice_id = ? ORDER BY sort_order`,
    )
    .all(row.id) as Record<string, any>[];
  return { ...row, items } as Record<string, any>;
};

const customers = () =>
  getDb().query("SELECT * FROM customers ORDER BY name").all() as Record<string, any>[];

function removeFiles() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeFiles();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  token = createToken(admin.id, "import", []).token;
});

beforeEach(() => {
  getDb().run("DELETE FROM payments");
  getDb().run("DELETE FROM invoices");
  getDb().run("DELETE FROM customers");
});

afterAll(() => {
  closeDatabase();
  removeFiles();
});

describe("invoices from Harvest", () => {
  test("Harvest's report takes a due date from a column that was added to it", async () => {
    const report = file(`${REPORT},Due Date`, [
      ...reportRow({ id: "90", total: "100.0", subtotal: "100.0" }),
      "2026-04-01",
    ]);
    const lines = file(LINES, lineRow({ id: "90", text: "Work", qty: "1.0", price: "100.0" }));
    const { done } = await importFiles("invoices", report, lines);
    expect(done).toMatchObject({ created: 1, failed: 0 });
    expect(invoice("90")).toMatchObject({ issue_date: "2026-03-02", due_date: "2026-04-01" });
  });

  test("the report alone: one line for each invoice, with the money of the file", async () => {
    const report = file(
      REPORT,
      reportRow({
        id: "101",
        paidOn: "2026-03-20",
        subtotal: "1000.0",
        tax: "190.0",
        total: "1190.0",
        paid: "1190.0",
        balance: "0.0",
      }),
      // 5 % GST and 9.975 % QST, and a discount of 10 %.
      reportRow({
        id: "102",
        client: "Blue Fern Ltd",
        currency: "Canadian Dollar - CAD",
        subtotal: "1000.0",
        discount: "100.0",
        tax: "45.0",
        tax2: "89.78",
        total: "1034.78",
        paid: "34.78",
        balance: "1000.0",
        paidOn: "2026-03-05",
      }),
      reportRow({ id: "103", subtotal: "80.0", total: "80.0", paid: "30.0", balance: "0.0" }),
    );
    const { dry, done } = await importFiles("invoices", report);
    expect(dry).toMatchObject({ would_create: 3, new_customers: 2, errors: [] });
    expect(dry.written_off).toEqual(["103"]);
    expect(done).toMatchObject({ created: 3, failed: 0 });

    expect(invoice("101")).toMatchObject({
      customer: "Nordwind GmbH",
      status: "paid",
      currency: "EUR",
      issue_date: "2026-03-02",
      due_date: null,
      notes: "Website",
      subtotal: 1000,
      tax_total: 190,
      total: 1190,
      items: [{ tax_rate: 19 }],
    });
    expect(invoice("102")).toMatchObject({
      status: "partially_paid",
      currency: "CAD",
      discount_amount: 100,
      tax_total: 134.78,
      total: 1034.78,
      amount_paid: 34.78,
      items: [{ unit_price: 1000, tax_rate: 14.975 }],
    });
    const payment = getDb()
      .query("SELECT payment_date FROM payments WHERE invoice_id = ?")
      .get(invoice("101").id);
    expect(payment).toEqual({ payment_date: "2026-03-20" });
    // Closed in Harvest without the rest of the money.
    expect(invoice("103")).toMatchObject({
      status: "written_off",
      write_off_kind: "bad_debt",
      written_off_amount: 50,
      amount_paid: 30,
    });
  });

  test("the report and its line items become invoices with their lines", async () => {
    const report = file(
      REPORT,
      reportRow({
        id: "201",
        subtotal: "300.0",
        discount: "30.0",
        tax: "51.3",
        total: "321.3",
      }),
      reportRow({ id: "202", subtotal: "40.0", total: "40.0" }),
      // Two clients with the same number.
      reportRow({ id: "7", client: "Blue Fern Ltd", subtotal: "10.0", total: "10.0" }),
      reportRow({ id: "7", client: "Kiefer AG", subtotal: "20.0", total: "20.0" }),
    );
    const lines = file(
      LINES,
      lineRow({
        id: "201",
        text: "Design",
        qty: "2.5",
        price: "80.0",
        discount: "20.0",
        tax: "34.2",
      }),
      lineRow({ id: "201", text: "Hosting", qty: "1", price: "100", discount: "10", tax: "17.1" }),
      lineRow({ id: "999", text: "Somebody else's", qty: "1", price: "5" }),
    );
    for (const pair of [
      [report, lines],
      [lines, report],
    ]) {
      const { data } = await preview("invoices", ...pair);
      expect(data.lines_without_invoice).toBe(1);
      expect(data.total_rows).toBe(5);
    }
    const { done } = await importFiles("invoices", lines, report);
    expect(done.created).toBe(2);
    expect(done.errors).toEqual([
      {
        row: 5,
        reason: "7: The number belongs to two customers, Blue Fern Ltd and Kiefer AG",
      },
    ]);
    expect(invoice("201")).toMatchObject({
      subtotal: 300,
      discount_amount: 30,
      tax_total: 51.3,
      total: 321.3,
      items: [
        { description: "Design", quantity: 2.5, unit_price: 80, tax_rate: 19 },
        { description: "Hosting", quantity: 1, unit_price: 100, tax_rate: 19 },
      ],
    });
    expect(invoice("202").items).toHaveLength(1);
  });

  test("two files that don't belong together are refused", async () => {
    const report = file(REPORT, reportRow({ id: "1", subtotal: "1", total: "1" }));
    const res = await preview("invoices", report, report);
    expect(res.status).toBe(400);
    expect(res.error).toContain("Harvest");
  });
});

describe("invoices from FreshBooks", () => {
  test("lines, a discount, two taxes and the status", async () => {
    const csv = file(
      FRESHBOOKS,
      [
        "Nordwind GmbH",
        "0001",
        "2026-04-01",
        "paid",
        "2026-04-09",
        "Design",
        "Homepage",
        "100",
        "10",
        "10",
        "1000",
        "GST",
        "45",
        "QST",
        "89.78",
        "1034.78",
        "CAD",
      ],
      [
        "Nordwind GmbH",
        "0001",
        "2026-04-01",
        "paid",
        "2026-04-09",
        "Hosting",
        "",
        "0.5",
        "1",
        "10",
        "0.5",
        "GST",
        "0.02",
        "QST",
        "0.04",
        "0.51",
        "CAD",
      ],
      [
        "Nordwind GmbH",
        "0002",
        "2026-04-02",
        "partial",
        "",
        "Support",
        "",
        "50",
        "2",
        "0",
        "100",
        "",
        "",
        "",
        "",
        "100",
        "CAD",
      ],
      [
        "Blue Fern Ltd",
        "0003",
        "2026-04-03",
        "auto-paid",
        "2026-04-03",
        "Support",
        "",
        "50",
        "2",
        "0",
        "100",
        "HST",
        "13",
        "",
        "",
        "113",
        "CAD",
      ],
      [
        "Blue Fern Ltd",
        "0004",
        "2026-04-04",
        "draft",
        "",
        "Rent",
        "",
        "200",
        "1",
        "0",
        "200",
        "",
        "",
        "",
        "",
        "200",
        "Dollars",
      ],
    );
    const { dry, done } = await importFiles("invoices", csv);
    expect(dry.paid_amount_unknown).toEqual(["0002"]);
    expect(done.created).toBe(3);
    expect(done.errors).toEqual([{ row: 6, reason: '0004: Unknown currency "Dollars"' }]);

    const first = invoice("0001");
    expect(first).toMatchObject({
      status: "paid",
      currency: "CAD",
      discount_type: "percentage",
      discount_value: 10,
      items: [
        { description: "Design\nHomepage", quantity: 10, unit_price: 100, tax_rate: 14.975 },
        // Its 6 cents of tax alone would fit many rates.
        { description: "Hosting", unit_price: 0.5, tax_rate: 14.975 },
      ],
    });
    expect(first.amount_paid).toBe(first.total);
    expect(Math.abs(first.total - 1035.29)).toBeLessThan(0.011);
    expect(invoice("0002")).toMatchObject({ status: "sent", amount_paid: 0, total: 100 });
    expect(invoice("0003")).toMatchObject({ status: "paid", total: 113, tax_total: 13 });
  });

  test("the known columns win over their usual meaning", () => {
    const map = suggestInvoiceImportMapping(FRESHBOOKS.split(","));
    const by = Object.fromEntries(
      Object.entries(map).map(([i, f]) => [FRESHBOOKS.split(",")[+i], f]),
    );
    expect(by).toEqual({
      "Client Name": "customer_name",
      "Invoice #": "invoice_number",
      "Date Issued": "issue_date",
      "Invoice Status": "status",
      "Date Paid": "paid_date",
      "Item Name": "item_name",
      "Item Description": "description",
      Rate: "unit_price",
      Quantity: "quantity",
      "Discount Percentage": "line_discount_percent",
      "Tax 1 Amount": "line_tax",
      "Tax 2 Amount": "line_tax_2",
      "Line Total": "line_total",
      Currency: "currency",
    });
  });
});

describe("invoices from any file", () => {
  test("a negative line is a discount; a negative invoice is still refused", async () => {
    const csv = [
      "invoice_number,customer_name,issue_date,description,quantity,unit_price,total,status",
      "A-1,Nordwind GmbH,2026-05-01,Work,1,100,90,paid",
      "A-1,Nordwind GmbH,2026-05-01,Friends,1,-10,90,paid",
      "A-2,Nordwind GmbH,2026-05-01,Refund,1,-10,-10,sent",
    ].join("\n");
    const { done } = await importFiles("invoices", csv);
    expect(done.created).toBe(1);
    expect(done.errors[0].reason).toContain("credit notes");
    expect(invoice("A-1")).toMatchObject({ total: 90, status: "paid", amount_paid: 90 });
  });

  test("a discount on the whole invoice does not bend the tax rates", async () => {
    const csv = [
      "invoice_number,customer_name,issue_date,description,quantity,unit_price,line_tax,discount,total",
      // The discount's share of the second line is rounded to 74.34, its tax was not.
      "D-1,Nordwind GmbH,2026-05-01,One,1,797.48,136.37,175.02,1874.48",
      "D-1,Nordwind GmbH,2026-05-01,Two,1,743.42,127.12,175.02,1874.48",
      "D-1,Nordwind GmbH,2026-05-01,Three,1,209.32,35.79,175.02,1874.48",
      // 1899.91 is 18.9991 % of the line, and 19 % of what the discount leaves.
      "D-2,Nordwind GmbH,2026-05-01,Work,1,10000,1899.91,0.50,11899.41",
      "D-3,Nordwind GmbH,2026-05-01,Work,1,100,19,,119",
    ].join("\n");
    const { done } = await importFiles("invoices", csv);
    expect(done.errors).toEqual([]);
    for (const number of ["D-1", "D-2", "D-3"]) {
      for (const item of invoice(number).items) expect(item.tax_rate).toBe(19);
    }
    expect(invoice("D-1").total).toBe(1874.48);
  });

  test("a cent of rounding stays as the customer saw it", async () => {
    const csv = [
      "invoice_number,customer_name,issue_date,description,quantity,unit_price,tax_rate,total,status",
      "R-1,Nordwind GmbH,2026-05-01,Work,1,10.03,19,11.95,paid",
    ].join("\n");
    await importFiles("invoices", csv);
    expect(invoice("R-1")).toMatchObject({
      total: 11.95,
      tax_total: 1.92,
      amount_paid: 11.95,
      status: "paid",
    });
  });
});

describe("customers", () => {
  test("country names", () => {
    expect(countryCode("United States")).toBe("US");
    expect(countryCode("USA")).toBe("US");
    expect(countryCode("uk")).toBe("GB");
    expect(countryCode("EL")).toBe("GR");
    expect(countryCode("Germany")).toBe("DE");
    expect(countryCode("Deutschland")).toBe("DE");
    expect(countryCode("Türkiye")).toBe("TR");
    expect(countryCode("Czech Republic")).toBe("CZ");
    expect(countryCode("ca")).toBe("CA");
    expect(countryCode("Atlantis")).toBeNull();
  });

  test("country names in capitals, without accents, with dots and in the country's own language", () => {
    const names = {
      TR: ["TÜRKİYE", "TURKIYE", "Turkiye"],
      BE: ["BELÇİKA", "Belcika", "België"],
      AT: ["Osterreich", "OESTERREICH"],
      CI: ["Côte d'Ivoire", "COTE D’IVOIRE", "Ivory Coast"],
      GB: ["U.K.", "Großbritannien", "İngiltere"],
      US: ["U.S.A.", "EE. UU."],
      TT: ["Trinidad and Tobago", "Trinidad & Tobago"],
      LC: ["Saint Lucia", "St. Lucia"],
      GM: ["The Gambia"],
      PL: ["Polska"],
      CZ: ["Česko", "Ceska republika"],
      GR: ["Ελλάδα", "ΕΛΛΆΔΑ"],
    };
    for (const [code, all] of Object.entries(names)) {
      for (const name of all) expect([name, countryCode(name)]).toEqual([name, code]);
    }
    for (const name of ["", ".", "D", "D.E.", "Bavaria", "Europe", "n/a"]) {
      expect([name, countryCode(name)]).toEqual([name, null]);
    }
  });

  test("Harvest's clients and then their contacts complete one customer each", async () => {
    const clients = file(
      "Client Name,Address",
      ["Nordwind GmbH", "Hafenstr. 1\n20457 Hamburg\nGermany"],
      ["Blue Fern Ltd", ""],
    );
    expect((await importFiles("customers", clients)).done.created).toBe(2);

    const contacts = file(
      "Client,Title,First Name,Last Name,Email,Office Phone,Mobile Phone,Fax",
      ["Nordwind GmbH", "", "Jonas", "Berg", "jonas@example.com", "+49 40 1", "", ""],
      ["Nordwind GmbH", "", "Lea", "Sand", "lea@example.com", "+49 40 2", "", ""],
      ["Kiefer AG", "", "Ute", "Kiefer", "ute@example.com", "", "+49 170 5", ""],
    );
    const { dry, done } = await importFiles("customers", contacts);
    expect(dry).toMatchObject({ would_create: 1, would_update: 1, skipped_existing: 0 });
    expect(done).toMatchObject({ created: 1, updated: 1, failed: 0 });
    expect(customers()).toMatchObject([
      { name: "Blue Fern Ltd", contact_person: null },
      {
        name: "Kiefer AG",
        contact_person: "Ute Kiefer",
        email: "ute@example.com",
        // Only a mobile phone, where the other two have one of the office.
        phone: "+49 170 5",
      },
      {
        name: "Nordwind GmbH",
        contact_person: "Jonas Berg",
        email: "jonas@example.com",
        extra_emails: "lea@example.com",
        phone: "+49 40 1",
        address_line1: "Hafenstr. 1",
        address_line2: "20457 Hamburg, Germany",
      },
    ]);
    expect((await importFiles("customers", contacts)).done).toMatchObject({
      created: 0,
      updated: 0,
      skipped_existing: 2,
    });
  });

  test("FreshBooks' clients: a person without an organization, and a second contact", async () => {
    const csv = file(
      "Organization,First Name,Last Name,Email,Phone,Street,City,Province/State,Country,Postal Code,Notes",
      [
        "Maple & Co",
        "Ana",
        "Reis",
        "ana@example.com",
        "1",
        "5 King St",
        "Toronto",
        "Ontario",
        "Canada",
        "M5H 1A1",
        "VIP",
      ],
      ["Maple & Co", "Tom", "Hale", "tom@example.com", "", "", "", "", "", "", ""],
      ["", "Kim", "Roe", "kim@example.com", "", "", "", "", "United States", "", ""],
    );
    expect((await importFiles("customers", csv)).done).toMatchObject({ created: 2, failed: 0 });
    expect(customers()).toMatchObject([
      { name: "Kim Roe", contact_person: null, email: "kim@example.com", country: "US" },
      {
        name: "Maple & Co",
        contact_person: "Ana Reis",
        email: "ana@example.com",
        extra_emails: "tom@example.com",
        address_line1: "5 King St",
        city: "Toronto",
        state: "Ontario",
        country: "CA",
        postal_code: "M5H 1A1",
        notes: "VIP",
      },
    ]);
  });

  test("a file of people, without a column for the name", async () => {
    const { done } = await importFiles(
      "customers",
      "First Name,Last Name,Email\nIda,Kessler,i@k.test",
    );
    expect(done.created).toBe(1);
    expect(customers().some((c) => c.name === "Ida Kessler" && c.email === "i@k.test")).toBe(true);
  });

  test("the customers sheet of Akaunting's export", async () => {
    const csv = file(
      "name,email,tax_number,phone,address,country,state,zip_code,city,website,currency_code",
      // Akaunting puts an apostrophe before a cell that starts with a plus.
      ["Nordwind GmbH", "", "DE1", "'+49 40 1", "Hafenstr. 1", "Germany", "", "20457", "Hamburg"],
    );
    expect((await importFiles("customers", csv)).done.created).toBe(1);
    expect(customers()).toMatchObject([
      { tax_id: "DE1", phone: "+49 40 1", postal_code: "20457", city: "Hamburg", country: "DE" },
    ]);
  });

  test("two customers with one name stay two", async () => {
    const csv = [
      "name,email,city",
      "John Smith,john@example.com,Leeds",
      "John Smith,js@example.com,",
      "John Smith,john@example.com,York",
    ].join("\n");
    expect((await importFiles("customers", csv)).done.created).toBe(3);
  });

  test("two companies with the name of one customer that has no details", async () => {
    await importFiles("customers", "name\nNordwind GmbH");
    const csv = "name,email,city\nNordwind GmbH,a@n.test,Berlin\nNordwind GmbH,b@n.test,Bremen";
    expect((await importFiles("customers", csv)).done).toMatchObject({ updated: 1, created: 1 });
    expect(customers().map((c) => [c.email, c.city])).toEqual([
      ["a@n.test", "Berlin"],
      ["b@n.test", "Bremen"],
    ]);
  });

  test("semicolons, and what is there already is never overwritten", async () => {
    const first = 'name;email;notes\nNordwind GmbH;info@example.com;"Pays late; call"';
    await importFiles("customers", first);
    const second = "name;email;city;notes\nnordwind gmbh;info@example.com;Hamburg;Other";
    expect((await importFiles("customers", second)).done).toMatchObject({ updated: 1 });
    expect(customers()).toMatchObject([
      { name: "Nordwind GmbH", city: "Hamburg", notes: "Pays late; call" },
    ]);
  });
});

test("a separator inside quotes does not count", () => {
  expect(parseCsv('"a;b;c",d\n1,2').headers).toEqual(["a;b;c", "d"]);
  expect(parseCsv("a\tb\n1\t2").rows).toEqual([["1", "2"]]);
});
