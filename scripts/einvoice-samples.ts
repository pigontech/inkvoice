#!/usr/bin/env bun
// Writes a set of German sample e-invoices (XRechnung XML, ZUGFeRD XML and
// hybrid PDF), and in folders of their own PEPPOL BIS files from several
// countries and FatturaPA files, by driving the real API in-process against a
// throwaway database, with the payload the invoice form sends. CI validates the
// output with the official KoSIT validator and Mustang
// (.github/workflows/einvoice-conformance.yml); see docs/features/e-invoicing.md
// to run the same check locally.
//
//   bun run scripts/einvoice-samples.ts <outDir>
//
// With PDF_RENDERER_URL set, the hybrid PDFs are the invoice's template printed
// by that renderer, and each built-in template gets a sample with a logo. The
// app falls back to its own layout when a renderer fails; this script stops then.

import { PDFArray, PDFDocument, type PDFRawStream } from "pdf-lib";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FRENCH_NOTES } from "../packages/frontend/src/lib/french-notes";

const outDir = resolve(process.argv[2] || "einvoice-samples");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const dbPath = join(outDir, "samples.db");
process.env.DATABASE_PATH = dbPath;
process.env.ADMIN_USER = "admin";
process.env.ADMIN_PASS = "sample-pass-123456";
process.env.JWT_SECRET = "sample-secret-key-that-is-at-least-32-chars";
process.env.RATE_LIMIT_ENABLED = "false";
process.env.LOG_LEVEL = "error";

const { resetEnvCache } = await import("../packages/backend/src/utils/env");
const { closeDatabase, getDb, initDatabase } = await import(
  "../packages/backend/src/database/connection"
);
const { runMigrations, setMigrationBackupsEnabled } = await import(
  "../packages/backend/src/database/migrations"
);
const { seed } = await import("../packages/backend/src/database/seed");
const { createApp } = await import("../packages/backend/src/app");

resetEnvCache();
setMigrationBackupsEnabled(false);
initDatabase();
runMigrations();
// A German install: the country is known at first boot, so the German VAT
// presets (19 %, 7 %, 0 %, exempt) are seeded.
getDb().run("INSERT OR REPLACE INTO settings (key, value) VALUES ('company_country', 'DE')");
await seed();
const app = createApp();

// What the renderer answered last, to see that it is what the hybrid PDF shows.
const rendererUrl = process.env.PDF_RENDERER_URL;
let printed: Uint8Array | null = null;
if (rendererUrl) {
  const plainFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (...args: Parameters<typeof fetch>) => {
      const res = await plainFetch(...args);
      if (String(args[0]).startsWith(rendererUrl) && res.ok) printed = await res.clone().bytes();
      return res;
    },
    { preconnect: plainFetch.preconnect },
  );
}
/** What is drawn on the first page of a PDF, as it stands in the file. */
async function firstPage(pdf: Uint8Array) {
  const contents = (await PDFDocument.load(pdf)).getPage(0).node.Contents();
  const stream = contents instanceof PDFArray ? contents.lookup(0) : contents;
  return Buffer.from((stream as PDFRawStream).contents);
}

const login = await app.request("/api/v1/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "admin", password: "sample-pass-123456" }),
});
const token = ((await login.json()) as { data: { token: string } }).data.token;

async function api(method: string, path: string, body?: unknown) {
  const res = await app.request(
    new Request(`http://localhost${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res;
}
async function json(method: string, path: string, body?: unknown) {
  // biome-ignore lint/suspicious/noExplicitAny: test script, loose API payloads
  return ((await (await api(method, path, body)).json()) as any).data;
}

const taxes = (await json("GET", "/api/v1/tax-definitions")) as {
  id: string;
  rate: number;
  category_code: string;
}[];
const taxId = (rate: number, code: string) => {
  const t = taxes.find((x) => x.rate === rate && x.category_code === code);
  if (!t) throw new Error(`no tax definition ${rate} % ${code}`);
  return t.id;
};
const T19 = taxId(19, "S");
const T7 = taxId(7, "S");
const TE = taxId(0, "E");
const TAE = (
  await json("POST", "/api/v1/tax-definitions", {
    name: "Reverse Charge (§ 13b UStG)",
    rate: 0,
    category_code: "AE",
  })
).id as string;

// A complete seller profile, as a German freelancer fills it in Settings.
const germanSeller = {
  company_name: "Anna Beispiel Design",
  company_email: "rechnung@example.com",
  company_phone: "+49 30 1234567",
  company_street: "Musterstraße 12",
  company_city: "Berlin",
  company_postal_code: "10115",
  company_country: "DE",
  company_tax_id: "DE123456789",
  company_tax_number: "12/345/67890",
  company_iban: "DE02120300000000202051",
  company_bic: "BYLADEM1001",
  company_account_holder: "Anna Beispiel",
  company_bank_details: "IBAN DE02 1203 0000 0000 2020 51, BIC BYLADEM1001",
  locale: "de",
  currency: "EUR",
  einvoice_enabled: "true",
  einvoice_kleinunternehmer: "false",
};
await api("PUT", "/api/v1/settings", germanSeller);

const buyer = {
  name: "Kunde GmbH",
  email: "buchhaltung@example.org",
  country: "DE",
  tax_id: "DE987654321",
  address_line1: "Marktplatz 2",
  city: "Hamburg",
  postal_code: "20095",
};
const euBuyer = {
  name: "Kunde Wien GmbH",
  email: "office@example.at",
  country: "AT",
  tax_id: "ATU12345678",
  address_line1: "Ringstraße 1",
  city: "Wien",
  postal_code: "1010",
};
const customer = async (body: Record<string, unknown>) =>
  (await json("POST", "/api/v1/customers", body)).id as string;
const zugferd = await customer({ ...buyer, einvoice_format: "zugferd" });
const xrechnung = await customer({ ...buyer, einvoice_format: "xrechnung" });
const publicBody = await customer({
  name: "Stadtverwaltung Musterstadt",
  email: "e-rechnung@example.org",
  country: "DE",
  address_line1: "Rathausplatz 1",
  city: "Musterstadt",
  postal_code: "12345",
  leitweg_id: "04011000-1234512345-06",
});
const euZugferd = await customer({ ...euBuyer, einvoice_format: "zugferd" });
const euXrechnung = await customer({ ...euBuyer, einvoice_format: "xrechnung" });

const standard = [
  { description: "Konzeption und Beratung", quantity: 8, unit_price: 95, unit: "hour", tax_id: T19, tax_rate: 19 },
  { description: "Webdesign Startseite (pauschal)", quantity: 1, unit_price: 1200, unit: "lump_sum", tax_id: T19, tax_rate: 19 },
];
const mixed = [
  { description: "Lektorat Fachartikel", quantity: 6, unit_price: 70, unit: "hour", tax_id: T19, tax_rate: 19 },
  { description: "Nutzungsrechte Fotografie", quantity: 1, unit_price: 300, unit: "piece", tax_id: T7, tax_rate: 7 },
];
const reverseCharge = [
  { description: "Beratung (Remote)", quantity: 10, unit_price: 95, unit: "hour", tax_id: TAE, tax_rate: 0 },
];
const smallBusiness = [
  { description: "Illustration Buchcover", quantity: 1, unit_price: 450, unit: "piece", tax_id: TE, tax_rate: 0 },
];

async function invoice(customerId: string, items: unknown[], extra: Record<string, unknown> = {}) {
  const inv = await json("POST", "/api/v1/invoices", {
    customer_id: customerId,
    issue_date: "2026-11-02",
    due_date: "2026-11-16",
    currency: "EUR",
    locale: "de",
    payment_terms: "Zahlbar innerhalb von 14 Tagen ohne Abzug.",
    items,
    ...extra,
  });
  // Finalise like the send flow does: the real number, status sent.
  await api("POST", `/api/v1/invoices/${inv.id}/mark-sent`);
  return inv.id as string;
}

const day = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function emit(name: string, invoiceId: string) {
  printed = null;
  const record = await json("POST", `/api/v1/invoices/${invoiceId}/einvoice/emit`);
  const errors = (record.issues as { severity: string; code: string }[]).filter(
    (i) => i.severity === "error",
  );
  if (errors.length) throw new Error(`${name}: ${errors.map((e) => e.code).join(", ")}`);
  const base = `/api/v1/invoices/${invoiceId}/einvoices/${record.id}`;
  writeFileSync(join(outDir, `${name}.xml`), await (await api("GET", `${base}/xml`)).text());
  if (record.format === "zugferd") {
    const pdf = await api("GET", `${base}/pdf`);
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    if (rendererUrl && !(printed && (await firstPage(bytes)).equals(await firstPage(printed)))) {
      throw new Error(`${name}: the PDF does not show what the renderer printed`);
    }
    writeFileSync(join(outDir, `${name}.pdf`), bytes);
  }
}

await emit("01-zugferd-19", await invoice(zugferd, standard));
await emit("02-xrechnung-19", await invoice(xrechnung, standard));
await emit("03-xrechnung-leitweg-id", await invoice(publicBody, standard));
await emit("04-zugferd-19-and-7", await invoice(zugferd, mixed));
await emit("05-xrechnung-19-and-7", await invoice(xrechnung, mixed));
const discount = { discount_type: "percentage", discount_value: 10 };
await emit("06-zugferd-discount", await invoice(zugferd, mixed, discount));
await emit("07-xrechnung-discount", await invoice(xrechnung, mixed, discount));
await emit("08-zugferd-reverse-charge", await invoice(euZugferd, reverseCharge));
await emit("09-xrechnung-reverse-charge", await invoice(euXrechnung, reverseCharge));

// Credit notes for a sent invoice, in both formats.
const credited = await invoice(xrechnung, standard);
const creditNote = (await json("POST", `/api/v1/invoices/${credited}/credit-note`)).id as string;
await emit("10-xrechnung-credit-note", creditNote);
await api("PUT", `/api/v1/customers/${xrechnung}`, { ...buyer, einvoice_format: "zugferd" });
await emit("11-zugferd-credit-note", creditNote);
await api("PUT", `/api/v1/customers/${xrechnung}`, { ...buyer, einvoice_format: "xrechnung" });

// The other VAT categories a German freelancer meets: zero rated (next to
// 19 %), exempt, export outside the EU and not subject to VAT. Intra-community
// supplies (K) also need a delivery country, which Inkvoice can't record yet.
const category = async (name: string, code: string) =>
  (await json("POST", "/api/v1/tax-definitions", { name, rate: 0, category_code: code }))
    .id as string;
const TZ = await category("Nullsatz (§ 12 Abs. 3 UStG)", "Z");
const TEX = await category("Steuerfrei nach § 4 Nr. 21 UStG", "E");
const TG = await category("Ausfuhrlieferung (§ 4 Nr. 1a UStG)", "G");
const TO = await category("Nicht im Inland steuerbare Leistung", "O");
const nonEuBuyer = {
  name: "Kunde Zürich AG",
  email: "kreditoren@example.ch",
  country: "CH",
  tax_id: "CHE-123.456.789 MWST",
  address_line1: "Bahnhofstrasse 1",
  city: "Zürich",
  postal_code: "8001",
};
const nonEuZugferd = await customer({ ...nonEuBuyer, einvoice_format: "zugferd" });
const nonEuXrechnung = await customer({ ...nonEuBuyer, einvoice_format: "xrechnung" });
const zeroRated = [
  ...standard,
  { description: "Photovoltaikanlage 10 kWp inkl. Montage", quantity: 1, unit_price: 9800, unit: "piece", tax_id: TZ, tax_rate: 0 },
];
const exempt = [
  { description: "Sprachkurs Deutsch B1", quantity: 10, unit_price: 60, unit: "hour", tax_id: TEX, tax_rate: 0 },
];
const exportGoods = [
  { description: "Kunstdrucke, Ausfuhr", quantity: 10, unit_price: 100, unit: "piece", tax_id: TG, tax_rate: 0 },
];
const notSubject = [
  { description: "Beratung (Leistungsort Schweiz)", quantity: 10, unit_price: 95, unit: "hour", tax_id: TO, tax_rate: 0 },
];
await emit("14-zugferd-zero-rated", await invoice(zugferd, zeroRated));
await emit("15-xrechnung-zero-rated", await invoice(xrechnung, zeroRated));
await emit("16-zugferd-exempt", await invoice(zugferd, exempt));
await emit("17-xrechnung-exempt", await invoice(xrechnung, exempt));
await emit("18-zugferd-export", await invoice(nonEuZugferd, exportGoods));
await emit("19-xrechnung-export", await invoice(nonEuXrechnung, exportGoods));
await emit("20-zugferd-not-subject", await invoice(nonEuZugferd, notSubject));
await emit("21-xrechnung-not-subject", await invoice(nonEuXrechnung, notSubject));

// The date of supply (Leistungsdatum, § 14 Abs. 4 Nr. 6 UStG): one date
// (BT-72) or a service period (BG-14).
const serviceDate = { service_date: "2026-10-30" };
const servicePeriod = { service_period_start: "2026-10-01", service_period_end: "2026-10-31" };
await emit("22-zugferd-service-date", await invoice(zugferd, standard, serviceDate));
await emit("23-xrechnung-service-date", await invoice(xrechnung, standard, serviceDate));
await emit("24-zugferd-service-period", await invoice(zugferd, standard, servicePeriod));
await emit("25-xrechnung-service-period", await invoice(xrechnung, standard, servicePeriod));

// An intra-community supply of goods (§ 4 Nr. 1b, § 6a UStG): VAT category K,
// both VAT IDs and the date of supply; the customer's address is sent as the
// deliver-to address.
const TK = await category("Innergemeinschaftliche Lieferung (§ 4 Nr. 1b UStG)", "K");
const intraEuSupply = [
  { description: "Kunstdrucke, Lieferung nach Österreich", quantity: 20, unit_price: 45, unit: "piece", tax_id: TK, tax_rate: 0 },
];
await emit("26-zugferd-intra-eu-supply", await invoice(euZugferd, intraEuSupply, serviceDate));
await emit("27-xrechnung-intra-eu-supply", await invoice(euXrechnung, intraEuSupply, serviceDate));

// More lines than fit on one page of the hybrid PDF.
const manyLines = Array.from({ length: 40 }, (_, i) => ({
  ...standard[0],
  description: `Beratung, Termin ${i + 1}`,
  quantity: 0.75,
}));
await emit("29-zugferd-two-pages", await invoice(zugferd, manyLines));

// Paid before the invoice date, in part or in full (BT-113): the amount due is
// what is left.
const prepaid = async (customerId: string, amount: number) => {
  const id = await invoice(customerId, standard);
  await api("POST", `/api/v1/invoices/${id}/payments`, { amount, payment_date: "2026-11-01" });
  return id;
};
await emit("30-zugferd-partly-prepaid", await prepaid(zugferd, 500));
await emit("31-xrechnung-partly-prepaid", await prepaid(xrechnung, 500));
await emit("32-zugferd-prepaid", await prepaid(zugferd, 2332.4));
await emit("33-xrechnung-prepaid", await prepaid(xrechnung, 2332.4));

// Prices below a cent and quantities with three decimals: whoever multiplies the
// two in the XML gets the line's amount (PEPPOL-EN16931-R120).
const smallPrices = [
  { description: "Etiketten", quantity: 8000, unit_price: 0.0125, unit: "piece", tax_id: T19, tax_rate: 19 },
  { description: "Druckbogen", quantity: 10000, unit_price: 0.012345, unit: "piece", tax_id: T7, tax_rate: 7 },
];
const threeDecimals = [
  { description: "Beratung (1 Stunde, 7 Minuten, 30 Sekunden)", quantity: 1.125, unit_price: 95, unit: "hour", tax_id: T19, tax_rate: 19 },
];
await emit("34-zugferd-small-prices", await invoice(zugferd, smallPrices));
await emit("35-xrechnung-small-prices", await invoice(xrechnung, smallPrices));
await emit("36-zugferd-three-decimals", await invoice(zugferd, threeDecimals));
await emit("37-xrechnung-three-decimals", await invoice(xrechnung, threeDecimals));

// Prices including tax: the net price of 10.00 at 19 % is 8.403361..., and a
// large quantity shows every decimal that is missing.
const grossPrices = [
  { description: "Notizbücher", quantity: 1000, unit_price: 10, unit: "piece", tax_id: T19, tax_rate: 19 },
  { description: "Broschüren", quantity: 7500, unit_price: 1.99, unit: "piece", tax_id: T7, tax_rate: 7 },
];
const inclusive = { prices_include_tax: true };
await emit("38-zugferd-gross-prices", await invoice(zugferd, grossPrices, inclusive));
await emit("39-xrechnung-gross-prices", await invoice(xrechnung, grossPrices, inclusive));

// The last of three instalments of a quote, which takes the cents that the
// others leave, and the credit note for it.
const instalmentLines = [
  { description: "Konzeption", quantity: 7.25, unit_price: 93.37, tax_id: T19, tax_rate: 19 },
  { description: "Druckbogen", quantity: 3333, unit_price: 0.1799, tax_id: T7, tax_rate: 7 },
  { description: "Reinzeichnung", quantity: 3, unit_price: 33.33, tax_id: T19, tax_rate: 19 },
];
const lastInstalment = async (customerId: string, items: unknown[] = instalmentLines) => {
  const quote = await json("POST", "/api/v1/quotes", {
    customer_id: customerId,
    issue_date: "2026-11-02",
    valid_until: "2026-12-02",
    currency: "EUR",
    locale: "de",
    items,
    discount_type: "percentage",
    discount_value: 7.5,
  });
  const third = { value: 100 / 3, unit: "percent", due_offset_days: 14 };
  const { invoices } = await json("POST", `/api/v1/quotes/${quote.id}/convert-invoices`, [
    third,
    third,
    third,
  ]);
  const id = invoices.at(-1).id as string;
  await api("POST", `/api/v1/invoices/${id}/mark-sent`);
  return id;
};
const creditFor = async (id: string) =>
  (await json("POST", `/api/v1/invoices/${id}/credit-note`)).id as string;
const lastZugferd = await lastInstalment(zugferd);
const lastXrechnung = await lastInstalment(xrechnung);
await emit("40-zugferd-last-instalment", lastZugferd);
await emit("41-xrechnung-last-instalment", lastXrechnung);
await emit("42-zugferd-last-instalment-credit-note", await creditFor(lastZugferd));
await emit("43-xrechnung-last-instalment-credit-note", await creditFor(lastXrechnung));

// Kleinunternehmer (§ 19 UStG): no USt-IdNr, no VAT.
await api("PUT", "/api/v1/settings", { einvoice_kleinunternehmer: "true", company_tax_id: "" });
await emit("12-zugferd-kleinunternehmer", await invoice(zugferd, smallBusiness));
await emit("13-xrechnung-kleinunternehmer", await invoice(xrechnung, smallBusiness));

// France: a French seller and buyer with their business identifiers. The
// seller SIREN is the legal registration (BT-30), the buyer SIREN its legal
// registration (BT-47), both ICD 0002; the buyer SIRET is BT-46, ICD 0009.
// The notes and what it bills are those the French rules want (BR-FR-05, -08).
await api("PUT", "/api/v1/settings", {
  einvoice_kleinunternehmer: "false",
  company_name: "Atelier Exemple SARL",
  company_street: "12 rue de la Paix",
  company_city: "Paris",
  company_postal_code: "75002",
  company_country: "FR",
  company_tax_id: "FR40552100554",
  company_tax_number: "",
  company_iban: "FR7630006000011234567890189",
  company_bic: "AGRIFRPP",
  company_account_holder: "Atelier Exemple SARL",
  locale: "fr",
  france_enabled: "true",
  france_sender_siren: "552 100 554",
  french_notes_enabled: "true",
  french_operation_kind: "services",
  ...FRENCH_NOTES,
});
const frBuyer = await customer({
  name: "Client Exemple SAS",
  email: "compta@example.fr",
  country: "FR",
  tax_id: "FR83404833048",
  address_line1: "1 place de la Bourse",
  city: "Lyon",
  postal_code: "69002",
  siren: "404833048",
  siret: "40483304800022",
  einvoice_format: "zugferd",
});
const TFR = (
  await json("POST", "/api/v1/tax-definitions", { name: "TVA 20 %", rate: 20, category_code: "S" })
).id as string;
await emit(
  "28-zugferd-france-siren-siret",
  await invoice(frBuyer, [
    { description: "Création graphique", quantity: 8, unit_price: 90, unit: "hour", tax_id: TFR, tax_rate: 20 },
  ]),
);
// The French rules take four decimals for a quantity and six for a price.
await emit(
  "44-zugferd-france-decimals",
  await invoice(
    frBuyer,
    [
      { description: "Étiquettes", quantity: 15000, unit_price: 1.99, unit: "piece", tax_id: TFR, tax_rate: 20 },
      { description: "Conseil", quantity: 1.33333, unit_price: 90, unit: "hour", tax_id: TFR, tax_rate: 20 },
    ],
    inclusive,
  ),
);
const TFR5 = (
  await json("POST", "/api/v1/tax-definitions", { name: "TVA 5,5 %", rate: 5.5, category_code: "S" })
).id as string;
const inFrench = { locale: "fr", payment_terms: "Paiement à 30 jours." };
// The catalogues have a round price on purpose. The last of several instalments
// takes the cent that the others leave of the VAT, as it should, but Mustang
// adds the VAT up by itself and warns, and the workflow takes that for an
// error. At 12.50 no cent is left.
const frenchLines = [
  { description: "Création graphique", quantity: 8, unit_price: 90, unit: "hour", tax_id: TFR, tax_rate: 20 },
  { description: "Catalogues imprimés", quantity: 40, unit_price: 12.5, unit: "piece", tax_id: TFR5, tax_rate: 5.5 },
];
const frenchOffer = await invoice(frBuyer, frenchLines, {
  ...inFrench,
  operation_kind: "both",
  issue_date: day(0),
  due_date: day(30),
  cash_discount_type: "percentage",
  cash_discount_value: 2,
  cash_discount_days: 10,
});
await emit("110-zugferd-france-early-payment", frenchOffer);
await emit("111-zugferd-france-early-payment-credit-note", await creditFor(frenchOffer));
const frenchLast = await lastInstalment(frBuyer, frenchLines);
await emit("112-zugferd-france-last-instalment", frenchLast);
await emit("113-zugferd-france-last-instalment-credit-note", await creditFor(frenchLast));
// The VAT is in euro too, at the rate of the invoice (BR-FR-CO-12).
await emit(
  "114-zugferd-france-us-dollar",
  await invoice(frBuyer, frenchLines, { ...inFrench, currency: "USD", exchange_rate: 0.85317 }),
);
await emit(
  "115-zugferd-france-reverse-charge",
  await invoice(euZugferd, reverseCharge, { ...inFrench, ...discount, operation_kind: "services" }),
);
await api("PUT", "/api/v1/settings", { einvoice_franchise_fr: "true" });
await emit(
  "116-zugferd-france-franchise",
  await invoice(frBuyer, smallBusiness, { ...inFrench, operation_kind: "goods" }),
);
await api("PUT", "/api/v1/settings", { einvoice_franchise_fr: "false" });

// Back in Germany, with buyers that have a VAT number as their receiver ID:
// once with the scheme's code and once with its name, as people typed it.
await api("PUT", "/api/v1/settings", {
  ...germanSeller,
  france_enabled: "false",
  france_sender_siren: "",
});
const receiver = { ...buyer, einvoice_receiver_id: "DE123456789" };
for (const [name, body] of Object.entries({
  "45-zugferd-receiver-id": { einvoice_format: "zugferd", einvoice_receiver_scheme: "9930" },
  "46-xrechnung-receiver-id": { einvoice_format: "xrechnung", einvoice_receiver_scheme: "9930" },
  "47-zugferd-receiver-scheme-name": {
    einvoice_format: "zugferd",
    einvoice_receiver_scheme: "DE:VAT",
  },
  "48-xrechnung-receiver-scheme-name": {
    einvoice_format: "xrechnung",
    einvoice_receiver_scheme: "DE:VAT",
  },
})) {
  await emit(name, await invoice(await customer({ ...receiver, ...body }), standard));
}

// A number without a country in front is no VAT ID and stays out (BR-CO-09), and
// one with it may be typed with spaces and small letters.
const american = {
  name: "Customer Inc.",
  email: "ap@example.com",
  country: "US",
  tax_id: "12-3456789",
  address_line1: "1 Main Street",
  city: "Springfield",
  postal_code: "62701",
};
const smallLetters = { ...euBuyer, tax_id: "atu 123 456 78" };
for (const [n, einvoice_format] of [[117, "zugferd"], [118, "xrechnung"]] as const) {
  const to = await customer({ ...american, einvoice_format });
  await emit(`${n}-${einvoice_format}-us-customer`, await invoice(to, exportGoods));
  const typed = await customer({ ...smallLetters, einvoice_format });
  await emit(`${n + 2}-${einvoice_format}-vat-id-as-typed`, await invoice(typed, reverseCharge));
}

// Many small lines: VAT rounded on every line would be 1.00 off here, and an
// e-invoice with that is rejected (BR-S-09).
const smallLines = (count: number, unit_price: number, tax: { tax_id: string; tax_rate: number }) =>
  Array.from({ length: count }, (_, i) => ({
    description: `Einzelbild ${i + 1}`,
    quantity: 1,
    unit_price,
    unit: "piece",
    ...tax,
  }));
const vat19 = { tax_id: T19, tax_rate: 19 };
const vat7 = { tax_id: T7, tax_rate: 7 };
const twoHundred = await invoice(zugferd, smallLines(200, 2.5, vat19));
await emit("49-zugferd-200-lines", twoHundred);
await emit("50-zugferd-200-lines-credit-note", await creditFor(twoHundred));
await emit(
  "51-xrechnung-200-lines-discount",
  await invoice(xrechnung, [...smallLines(120, 2.5, vat19), ...smallLines(80, 3.49, vat7)], discount),
);
await emit(
  "52-zugferd-tax-inclusive",
  await invoice(zugferd, smallLines(200, 2.5, vat19), inclusive),
);

// Paid after the invoice date: the amount due stays what it was.
const paidLater = await invoice(zugferd, standard);
await api("POST", `/api/v1/invoices/${paidLater}/payments`, {
  amount: 500,
  payment_date: "2026-11-10",
});
await emit("53-zugferd-paid-later", paidLater);

// A "#" in a free text: the validators read a line of the payment terms that
// starts with one as an early payment discount (BR-DE-18), and three characters
// between two of them in a note as its subject code (BR-CL-08).
const hashTerms = {
  payment_terms: "#1: 50 % bei Auftrag\n#2: Rest innerhalb von 14 Tagen",
};
const hashNote = { notes: "Bestellung #1, #2" };
const hashLines = [{ ...standard[0], description: "#1, #2: Konzeption und Beratung" }, standard[1]];
await emit("54-xrechnung-hash-terms", await invoice(xrechnung, standard, hashTerms));
await emit("55-xrechnung-hash-note", await invoice(xrechnung, standard, hashNote));
await emit("56-xrechnung-hash-line", await invoice(xrechnung, hashLines));
const hashEverywhere = { ...hashTerms, ...hashNote };
await emit("57-zugferd-hash", await invoice(zugferd, hashLines, hashEverywhere));

// The formats that the XRechnung configuration and Mustang don't know, each in a
// folder of its own, for its own validator.
async function other(profile: string, name: string, invoiceId: string) {
  mkdirSync(join(outDir, profile), { recursive: true });
  const xml = await api("GET", `/api/v1/invoices/${invoiceId}/xml/${profile}`);
  writeFileSync(join(outDir, profile, `${name}.xml`), await xml.text());
}
const peppolBuyer = await customer({
  ...buyer,
  einvoice_receiver_id: "DE987654321",
  einvoice_receiver_scheme: "9930",
});
await api("PUT", "/api/v1/settings", {
  company_peppol_id: "DE123456789",
  company_peppol_scheme: "9930",
});
await other("ubl-peppol", "58-hash", await invoice(peppolBuyer, hashLines, hashEverywhere));

// Italy's SdI takes Latin-1 only, and every field has a length.
const italian = { ...buyer, tax_id: "IT01234567897", city: "Roma", country: "IT" };
await other(
  "fatturapa",
  "59-plain",
  await invoice(
    await customer({ ...italian, address_line1: "Via Roma 1", postal_code: "00185" }),
    standard,
  ),
);
await other(
  "fatturapa",
  "60-texts",
  await invoice(
    await customer({
      ...buyer,
      name: "Spółka „Żółć“ i Wspólnicy – Projektowanie, Doradztwo i Oprogramowanie dla Przemysłu",
      address_line1: "Aleja Świętego Krzysztofa Budowniczego Mostów 128 / 45, klatka III",
      postal_code: "00-950",
      city: "Łódź",
      country: "PL",
    }),
    [
      { ...standard[0], description: "Beratung – 3 Stunden à 95 €\n• „Website“ • Şablon ≤ 5 …" },
      { ...standard[1], description: "Щедрый объём работ. ".repeat(24) },
    ],
  ),
);

// The discount an invoice offers for paying early: the sentence of the paper in
// the payment terms, between two German parties also the line of XRechnung
// (BR-DE-18). An offer has to run when the invoice is issued, so these are
// dated today.
const early = {
  issue_date: day(0),
  due_date: day(30),
  payment_terms: "Net 30",
  cash_discount_type: "percentage",
  cash_discount_value: 2,
  cash_discount_days: 10,
};
const fixedEarly = { ...early, cash_discount_type: "amount", cash_discount_value: 20 };
for (const [n, format, to] of [[61, "xrechnung", xrechnung], [70, "zugferd", zugferd]] as const) {
  const send = (i: number, name: string, id: string) => emit(`${n + i}-${format}-early-${name}`, id);
  const offered = await invoice(to, standard, early);
  await send(0, "payment", offered);
  await send(1, "payment-no-terms", await invoice(to, standard, { ...early, payment_terms: "" }));
  await send(2, "payment-19-and-7", await invoice(to, mixed, { ...early, cash_discount_value: 2.25 }));
  await send(3, "payment-fixed-amount", await invoice(to, standard, fixedEarly));
  await send(4, "payment-hash-terms", await invoice(to, standard, { ...early, ...hashTerms }));
  await send(5, "payment-credit-note", await creditFor(offered));
  // Paid in part on the day of the invoice: the discount is still one of the whole amount.
  const prepaid = await invoice(to, standard, early);
  await api("POST", `/api/v1/invoices/${prepaid}/payments`, {
    amount: 500,
    payment_date: day(0),
  });
  await send(6, "payment-prepaid", prepaid);
  const abroad = { einvoice_format: format };
  const austrian = await customer({ ...euBuyer, ...abroad });
  await send(7, "payment-austrian-buyer", await invoice(austrian, reverseCharge, early));
  const french = {
    ...euBuyer,
    name: "Client Lyon SARL",
    country: "FR",
    tax_id: "FR61954506077",
    city: "Lyon",
    postal_code: "69001",
  };
  await send(
    8,
    "payment-french-buyer",
    await invoice(await customer({ ...french, ...abroad }), reverseCharge, { ...early, locale: "fr" }),
  );
}
await other("ubl-peppol", "79-early-payment", await invoice(peppolBuyer, standard, early));
const italianBuyer = await customer({
  ...italian,
  address_line1: "Via Roma 1",
  postal_code: "00185",
});
await other("fatturapa", "80-early-payment", await invoice(italianBuyer, standard, early));
await other(
  "fatturapa",
  "81-early-payment-fixed-amount",
  await invoice(italianBuyer, standard, fixedEarly),
);

// Headings, texts and subtotals between the items: the first two are a note of
// a line or of the document, and none of them is a line.
const between = (kind: string, description: string) => ({
  kind,
  description,
  quantity: 0,
  unit_price: 0,
});
const sections = [
  between("text", "Umbau der Praxis, Auftrag vom 3. Oktober"),
  between("heading", "Phase 1: Entwurf & Planung"),
  between("text", "Ausgeführt vom 3. bis 5. November"),
  mixed[0],
  between("text", "Zwei Korrekturrunden <inklusive>\nBesprechungen vor Ort"),
  between("text", "Übergabe #1, #2"),
  { ...mixed[1], quantity: 3, unit_price: 99.99 },
  between("subtotal", "Zwischensumme"),
  between("heading", "Phase 2"),
  standard[1],
  between("subtotal", "Summe Phase 2"),
  between("heading", "Hinweise"),
  between("text", "Die Entwürfe bleiben bis zur Zahlung unser Eigentum."),
].map((item, sort_order) => ({ ...item, sort_order }));
const sectionTexts = { notes: "Vielen Dank für den Auftrag #1, #2", ...discount };
for (const [n, format, to] of [[82, "xrechnung", xrechnung], [85, "zugferd", zugferd]] as const) {
  const send = (i: number, name: string, id: string) => emit(`${n + i}-${format}-${name}`, id);
  const sent = await invoice(to, sections, sectionTexts);
  await send(0, "sections", sent);
  await send(1, "sections-credit-note", await creditFor(sent));
  const gross = { ...sectionTexts, prices_include_tax: true };
  await send(2, "sections-gross-prices", await invoice(to, sections, gross));
}
await other("ubl-peppol", "88-sections", await invoice(peppolBuyer, sections, sectionTexts));
await other("fatturapa", "89-sections", await invoice(italianBuyer, sections, sectionTexts));

// Mileage: a distance in km (KMT) and one in miles (SMI).
const mileage = [
  { description: "Fahrt nach Potsdam und zurück", quantity: 62.5, unit_price: 0.3, unit: "distance_km", tax_id: T19, tax_rate: 19 },
  { description: "Mietwagen in den USA", quantity: 212, unit_price: 0.7255, unit: "distance_mi", tax_id: T19, tax_rate: 19 },
];
await emit("106-xrechnung-mileage", await invoice(xrechnung, mileage));
await emit("107-zugferd-mileage", await invoice(zugferd, mileage));
await other("ubl-peppol", "108-mileage", await invoice(peppolBuyer, mileage));

// An account outside the SEPA area is an ordinary transfer (30), no SEPA one (58).
const outsideSepa = { company_iban: "TR330006100519786457841326", company_bic: "" };
await api("PUT", "/api/v1/settings", outsideSepa);
await emit("121-zugferd-iban-outside-sepa", await invoice(zugferd, standard));
await emit("122-xrechnung-iban-outside-sepa", await invoice(xrechnung, standard));
await api("PUT", "/api/v1/settings", {
  company_iban: germanSeller.company_iban,
  company_bic: germanSeller.company_bic,
});

// Each built-in template printed, with a logo that has transparent parts.
if (rendererUrl) {
  const logo = Bun.file(join(import.meta.dir, "../docs/branding/inkvoice-lockup.png"));
  const upload = new FormData();
  upload.append("logo", new File([await logo.arrayBuffer()], "logo.png", { type: "image/png" }));
  const res = await app.request("/api/v1/settings/logo", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: upload,
  });
  if (!res.ok) throw new Error(`logo: ${res.status} ${await res.text()}`);
  const templates = (await json("GET", "/api/v1/templates")) as {
    id: string;
    name: string;
    type: string;
  }[];
  for (const { id, name } of templates.filter((t) => t.type === "builtin")) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const texts = { ...hashEverywhere, ...serviceDate, template_id: id };
    await emit(`template-${slug}`, await invoice(zugferd, mixed, texts));
    await emit(`template-${slug}-sections`, await invoice(zugferd, sections, { template_id: id }));
    await emit(`template-${slug}-two-pages`, await invoice(zugferd, manyLines, { template_id: id }));
  }
}

// PEPPOL BIS Billing 3.0: first what a German business sends, then an invoice
// inside each country that has rules of its own.
async function peppol(name: string, invoiceId: string) {
  const { issues } = await json("GET", `/api/v1/invoices/${invoiceId}/einvoice/check`);
  // Free of the PEPPOL warnings too, so that a new one is seen in the log of CI.
  const wrong = (issues as { severity: string; code: string }[]).filter(
    (i) => i.severity === "error" || i.code.startsWith("peppol_"),
  );
  if (wrong.length) throw new Error(`${name}: ${wrong.map((i) => i.code).join(", ")}`);
  await other("ubl-peppol", name, invoiceId);
}
const peppolGerman = {
  ...buyer,
  einvoice_format: "peppol",
  einvoice_receiver_scheme: "9930",
  einvoice_receiver_id: "DE987654321",
};
const peppolAustrian = {
  ...euBuyer,
  einvoice_format: "peppol",
  einvoice_receiver_scheme: "9914",
  einvoice_receiver_id: "ATU12345678",
};
const toGerman = await customer(peppolGerman);
const toAustrian = await customer(peppolAustrian);
const toAmerican = await customer({
  name: "Example Prints Inc.",
  email: "ap@example.com",
  country: "US",
  tax_id: "12-3456789",
  address_line1: "1 Main Street",
  city: "Springfield",
  postal_code: "62701",
  einvoice_format: "peppol",
  einvoice_receiver_scheme: "0088",
  einvoice_receiver_id: "1234567890128",
});
await api("PUT", "/api/v1/settings", {
  einvoice_format: "peppol",
  peppol_enabled: "true",
  peppol_sender_scheme: "9930",
  peppol_sender_id: "DE123456789",
});
await peppol("90-19-and-7", await invoice(toGerman, mixed, { payment_terms: "" }));
const discounted = await invoice(toGerman, mixed, { ...discount, notes: "Vielen Dank #1, #2" });
await peppol("91-discount", discounted);
await peppol("92-discount-credit-note", await creditFor(discounted));
await peppol("93-tax-inclusive", await invoice(toGerman, grossPrices, inclusive));
await peppol("94-partly-prepaid", await prepaid(toGerman, 500));
await peppol("95-sections", await invoice(toGerman, sections, sectionTexts));
await peppol("96-small-prices", await invoice(toGerman, smallPrices));
await peppol("97-zero-rated", await invoice(toGerman, zeroRated));
await peppol("98-exempt", await invoice(toGerman, exempt));
const reversed = await invoice(toAustrian, reverseCharge, { ...discount, notes: "Projekt Wien" });
await peppol("99-reverse-charge", reversed);
await peppol("100-reverse-charge-credit-note", await creditFor(reversed));
await peppol("101-intra-eu-supply", await invoice(toAustrian, intraEuSupply, serviceDate));
await peppol("102-export", await invoice(toAmerican, exportGoods));
await peppol("103-not-subject", await invoice(toAmerican, notSubject));
await peppol(
  "104-service-period-early-payment",
  await invoice(toGerman, standard, { ...servicePeriod, ...early }),
);
// § 19 UStG: a tax number, no VAT ID.
await api("PUT", "/api/v1/settings", {
  einvoice_kleinunternehmer: "true",
  company_tax_id: "",
  peppol_sender_scheme: "0088",
  peppol_sender_id: "1234567890128",
});
await peppol("105-kleinunternehmer", await invoice(toGerman, smallBusiness));
await api("PUT", "/api/v1/settings", { einvoice_kleinunternehmer: "false" });

const domestic = {
  nl: { rates: [21, 9], vat: ["NL123456789B01", "NL987654321B01"], scheme: "0106", ids: ["12345678", "87654321"], place: ["Keizersgracht 1", "1015 CJ", "Amsterdam"], iban: "NL91ABNA0417164300", currency: "EUR" },
  be: { rates: [21, 6], vat: ["BE0123456749", "BE0202239951"], scheme: "0208", ids: ["0123456749", "0202239951"], place: ["Wetstraat 1", "1000", "Brussel"], iban: "BE68539007547034", currency: "EUR" },
  se: { rates: [25, 12], vat: ["SE123456789701", "SE556000016701"], scheme: "0007", ids: ["1234567897", "5560000167"], place: ["Storgatan 1", "111 22", "Stockholm"], iban: "SE4550000000058398257466", currency: "SEK" },
  dk: { rates: [25], vat: ["DK12345674", "DK87654321"], scheme: "0184", ids: ["12345674", "87654321"], place: ["Strøget 1", "1160", "København"], iban: "DK5000400440116243", currency: "DKK" },
  no: { rates: [25, 15], vat: ["NO123456785MVA", "NO974760673MVA"], scheme: "0192", ids: ["123456785", "974760673"], place: ["Karl Johans gate 1", "0154", "Oslo"], iban: "NO9386011117947", currency: "NOK" },
  it: { rates: [22, 10], vat: ["IT01234567897", "IT09876543217"], scheme: "0211", ids: ["IT01234567897", "IT09876543217"], place: ["Via Roma 1", "00185", "Roma"], iban: "IT60X0542811101000000123456", currency: "EUR" },
  fr: { rates: [20, 5.5], vat: ["FR40552100554", "FR83404833048"], scheme: "0002", ids: ["552100554", "404833048"], place: ["12 rue de la Paix", "75002", "Paris"], iban: "FR7630006000011234567890189", currency: "EUR" },
};
let next = 106;
for (const [key, { rates, vat, scheme, ids, place, iban, currency }] of Object.entries(domestic)) {
  const country = key.toUpperCase();
  const [street, postal_code, city] = place;
  await api("PUT", "/api/v1/settings", {
    company_name: "Example Studio",
    company_street: street,
    company_city: city,
    company_postal_code: postal_code,
    company_country: country,
    company_tax_id: vat[0],
    // Norway wants the company to say that it is in the business register.
    company_tax_number: country === "NO" ? "Foretaksregisteret" : "",
    company_iban: iban,
    company_bic: "",
    company_account_holder: "Example Studio",
    peppol_sender_scheme: scheme,
    peppol_sender_id: ids[0],
  });
  const to = await customer({
    name: "Example Customer",
    email: "accounts@example.org",
    country,
    tax_id: vat[1],
    address_line1: street,
    city,
    postal_code,
    einvoice_format: "peppol",
    einvoice_receiver_scheme: scheme,
    einvoice_receiver_id: ids[1],
  });
  const lines = [];
  for (const rate of rates) {
    const body = { name: `VAT ${country} ${rate}`, rate, category_code: "S" };
    const tax_id = (await json("POST", "/api/v1/tax-definitions", body)).id as string;
    const line = { description: `Work at ${rate} %`, quantity: 3, unit_price: 99.99, unit: "hour" };
    lines.push({ ...line, tax_id, tax_rate: rate });
  }
  const texts = { locale: "en", currency, payment_terms: "Net 14", notes: "Thank you", ...discount };
  const sent = await invoice(to, lines, texts);
  await peppol(`${next++}-${key}`, sent);
  await peppol(`${next++}-${key}-credit-note`, await creditFor(sent));
  // The rules of a country can refuse a code for the transfer.
  await api("PUT", "/api/v1/settings", outsideSepa);
  await peppol(`${next++}-${key}-iban-outside-sepa`, await invoice(to, lines, texts));
}

closeDatabase();
for (const f of readdirSync(outDir)) if (f.startsWith("samples.db")) rmSync(join(outDir, f));
console.log(`Wrote ${readdirSync(outDir).length} files to ${outDir}`);
process.exit(0);
