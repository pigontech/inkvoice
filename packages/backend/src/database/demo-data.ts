import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { importFile } from "../plugins/camt-import/service";
import { runPluginMigrations } from "../plugins/runner";
import { setPluginEnabled } from "../plugins/settings";
import { createCustomField, replaceFields } from "../services/custom-fields.service";
import { createCustomer, enableCustomerPortal } from "../services/customer.service";
import { storeDiscountOffer } from "../services/discount-offer";
import { createExpense, saveExpenseReceipt } from "../services/expense.service";
import { createInvoice, getInvoice } from "../services/invoice.service";
import { addAttachment } from "../services/invoice-attachment.service";
import { openAmount } from "../services/open-amount";
import { recordPayment } from "../services/payment.service";
import {
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  updateQuote,
} from "../services/quote.service";
import { createRecurring } from "../services/recurring.service";
import { repeatExpense } from "../services/recurring-expense.service";
import { createRule, removeUntouchedDefaultRule } from "../services/reminder.service";
import { createTaxDefinition } from "../services/tax.service";
import type { Invoice } from "../types/invoice";
import { round2 } from "../utils/currency";
import { getEnv } from "../utils/env";
import { logger } from "../utils/logger";
import { getDb } from "./connection";

/**
 * The sample workspace behind DEMO_MODE, `bun run db:reset` and "Load sample
 * data". It aims to put something on every screen: twelve months of invoices
 * in several currencies and every status, payments in full, in part and with
 * an early-payment discount, a credit note, a file for a customer, quotes in
 * every status (one converted into deposit and balance invoices), recurring
 * invoices, reminder rules that follow read receipts, expenses with receipts,
 * tags, time tracking, customer e-invoice profiles, GST and QST as one combined
 * tax, a portal, comments, extra users and an activity trail. The public demo
 * gets a little more, see `seedDemoExtras`.
 *
 * Every date is relative to today, so the dashboard always shows a live
 * business. Everything is deterministic except ids and tokens. Customer
 * addresses use the reserved `.example` domain so that no reminder or
 * delivery email can ever reach a real inbox.
 */

const DAY_MS = 86_400_000;

/** ISO date `offset` days from today (UTC, like the rest of the app). */
function day(offset: number): string {
  return new Date(Date.now() + offset * DAY_MS).toISOString().split("T")[0];
}

/** SQLite datetime `offset` days from today at `hour`:`minute` UTC. */
function stamp(offset: number, hour = 10, minute = 0): string {
  const d = new Date(Date.now() + offset * DAY_MS);
  d.setUTCHours(hour, minute, 0, 0);
  return d.toISOString().replace("T", " ").slice(0, 19);
}

function hex(bytes = 16): string {
  return crypto.randomBytes(bytes).toString("hex");
}

/** Small deterministic PRNG so the dataset is the same on every reset. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** USD per unit of each currency the demo bills in (base currency is USD). */
const RATES: Record<string, number> = { USD: 1, EUR: 1.08, GBP: 1.27, CAD: 0.73 };

/** A USD list price in `currency`: whole units, or cents for small prices. */
function localPrice(usd: number, currency: string): number {
  if (currency === "USD") return usd;
  const local = usd / RATES[currency];
  return local >= 10 ? Math.round(local) : round2(local);
}

interface DemoCustomer {
  key: string;
  name: string;
  contact_person?: string;
  email: string;
  phone: string;
  address_line1: string;
  city: string;
  state?: string;
  postal_code: string;
  country: string;
  currency: string;
  tax_id?: string;
  language?: string;
  einvoice_format?: string;
  leitweg_id?: string;
  einvoice_receiver_scheme?: string;
  einvoice_receiver_id?: string;
  siren?: string;
  notes?: string;
  tags: string[];
}

const CUSTOMERS: DemoCustomer[] = [
  {
    key: "acme",
    name: "Acme Corp",
    contact_person: "Dana Whitfield",
    email: "billing@acmecorp.example",
    phone: "+1-555-0100",
    address_line1: "350 Hudson Street, Floor 9",
    city: "New York",
    state: "NY",
    postal_code: "10014",
    country: "US",
    currency: "USD",
    notes: "Retainer client since 2024. Accounts payable pays on the 15th and the 30th.",
    tags: ["key-account", "retainer"],
  },
  {
    key: "techstart",
    name: "TechStart Inc",
    email: "finance@techstart.example",
    phone: "+1-555-0200",
    address_line1: "88 Townsend Street",
    city: "San Francisco",
    state: "CA",
    postal_code: "94107",
    country: "US",
    currency: "USD",
    notes: "Seed-stage startup. Send invoices to the finance inbox, CC the CTO.",
    tags: ["startup"],
  },
  {
    key: "nordic",
    name: "Nordic Design AB",
    email: "info@nordicdesign.example",
    phone: "+46-8-555-1234",
    address_line1: "Götgatan 22",
    city: "Stockholm",
    postal_code: "118 46",
    country: "SE",
    currency: "EUR",
    tax_id: "SE556677889901",
    einvoice_format: "peppol",
    einvoice_receiver_scheme: "0007",
    einvoice_receiver_id: "5566778899",
    tags: ["eu", "e-invoice"],
  },
  {
    key: "berlin",
    name: "Berlin Consulting GmbH",
    contact_person: "Katrin Vogel",
    email: "rechnungen@berlinconsulting.example",
    phone: "+49-30-555-5678",
    address_line1: "Friedrichstraße 68",
    city: "Berlin",
    postal_code: "10117",
    country: "DE",
    currency: "EUR",
    tax_id: "DE123456789",
    language: "de",
    einvoice_format: "zugferd",
    einvoice_receiver_scheme: "9930",
    einvoice_receiver_id: "DE123456789",
    tags: ["eu", "e-invoice"],
  },
  {
    key: "lindental",
    name: "Stadtwerke Lindental",
    email: "eingangsrechnungen@stadtwerke-lindental.example",
    phone: "+49-221-555-9000",
    address_line1: "Am Rathaus 1",
    city: "Lindental",
    postal_code: "50667",
    country: "DE",
    currency: "EUR",
    tax_id: "DE987654321",
    language: "de",
    einvoice_format: "xrechnung",
    leitweg_id: "05315000-LINDENTAL-42",
    notes: "Public utility: invoices must arrive as XRechnung with the Leitweg-ID.",
    tags: ["eu", "e-invoice", "public-sector"],
  },
  {
    key: "lumiere",
    name: "Maison Lumière SARL",
    contact_person: "Camille Durand",
    email: "comptabilite@maisonlumiere.example",
    phone: "+33-4-55-55-12-34",
    address_line1: "14 Rue de la République",
    city: "Lyon",
    postal_code: "69002",
    country: "FR",
    currency: "EUR",
    tax_id: "FR40552100554",
    siren: "552100554",
    language: "fr",
    einvoice_format: "zugferd",
    tags: ["eu", "e-invoice"],
  },
  {
    key: "brightwater",
    name: "Brightwater Media Ltd",
    contact_person: "Oliver Grant",
    email: "accounts@brightwatermedia.example",
    phone: "+44-20-5555-0199",
    address_line1: "21 Shoreditch High Street",
    city: "London",
    postal_code: "E1 6PJ",
    country: "GB",
    currency: "GBP",
    tax_id: "GB123456789",
    tags: [],
  },
  {
    key: "tokyo",
    name: "Tokyo Digital Co",
    email: "accounts@tokyodigital.example",
    phone: "+81-3-5555-9876",
    address_line1: "1-2-3 Shibuya",
    city: "Tokyo",
    postal_code: "150-0002",
    country: "JP",
    currency: "USD",
    tags: [],
  },
  {
    key: "bakery",
    name: "Harbor & Pine Bakery",
    email: "hello@harborandpine.example",
    phone: "+1-555-0177",
    address_line1: "412 Pike Street",
    city: "Seattle",
    state: "WA",
    postal_code: "98101",
    country: "US",
    currency: "USD",
    tags: ["local"],
  },
  {
    key: "montroyal",
    name: "Atelier Mont-Royal inc.",
    contact_person: "Élodie Tremblay",
    email: "comptes@ateliermontroyal.example",
    phone: "+1-514-555-0142",
    address_line1: "4200 Boulevard Saint-Laurent",
    city: "Montréal",
    state: "QC",
    postal_code: "H2W 1Z3",
    country: "CA",
    currency: "CAD",
    notes:
      "Montréal client. We are registered for GST and QST, so every line carries both, each worked out on the line amount.",
    tags: [],
  },
];

interface DemoProduct {
  key: string;
  name: string;
  description?: string;
  sku: string;
  unit_price: number;
  unit: string;
  category: string;
}

const PRODUCTS: DemoProduct[] = [
  {
    key: "dev",
    name: "Web Development",
    sku: "SVC-DEV",
    unit_price: 150,
    unit: "hour",
    category: "service",
  },
  {
    key: "design",
    name: "UI/UX Design",
    sku: "SVC-UX",
    unit_price: 120,
    unit: "hour",
    category: "service",
  },
  {
    key: "consulting",
    name: "Consulting",
    sku: "SVC-CONS",
    unit_price: 200,
    unit: "hour",
    category: "service",
  },
  {
    key: "content",
    name: "Content Writing",
    sku: "SVC-COPY",
    unit_price: 95,
    unit: "hour",
    category: "service",
  },
  {
    key: "photo",
    name: "Photography",
    description: "On-location shoot, edited selects included",
    sku: "SVC-PHOTO",
    unit_price: 900,
    unit: "day",
    category: "service",
  },
  {
    key: "logo",
    name: "Logo Design",
    description: "Three concepts, two revision rounds",
    sku: "PKG-LOGO",
    unit_price: 500,
    unit: "lump_sum",
    category: "service",
  },
  {
    key: "seo",
    name: "SEO Audit",
    sku: "PKG-SEO",
    unit_price: 350,
    unit: "lump_sum",
    category: "service",
  },
  {
    key: "maintenance",
    name: "Monthly Maintenance Plan",
    description: "Updates, backups, uptime monitoring and 4 support hours",
    sku: "SUB-MAINT",
    unit_price: 450,
    unit: "piece",
    category: "subscription",
  },
  {
    key: "hosting",
    name: "Server Hosting",
    sku: "SUB-HOST",
    unit_price: 49.99,
    unit: "piece",
    category: "subscription",
  },
  {
    key: "domain",
    name: "Domain Registration",
    sku: "SUB-DNS",
    unit_price: 14.99,
    unit: "piece",
    category: "subscription",
  },
  {
    key: "cards",
    name: "Printed Business Cards",
    sku: "GDS-CARDS",
    unit_price: 0.15,
    unit: "piece",
    category: "goods",
  },
];

type Line = [productKey: string, quantity: number, description?: string];

interface DemoInvoice {
  customer: string;
  /** Days from today; negative is in the past. */
  issued: number;
  terms?: number;
  lines: Line[];
  status: "draft" | "sent" | "paid" | "partially_paid" | "overdue" | "voided" | "complete";
  /** Payments as [days after issue, share of the total, method]. */
  payments?: [number, number, string][];
  /** Its payment is part of the one that covers all invoices with this mark. */
  paidTogether?: boolean;
  /** Days after issue the customer first opened the public link. */
  viewed?: number;
  discount?: { type: "percentage" | "fixed"; value: number };
  cashDiscount?: { value: number; days: number; taken?: boolean };
  notes?: string;
  tags?: string[];
}

const METHODS = ["bank_transfer", "bank_transfer", "bank_transfer", "card", "check"];

/** Rotating line-ups for the generated history, keyed by customer. */
const JOBS: [string, Line[]][] = [
  [
    "techstart",
    [
      ["dev", 24],
      ["design", 8],
    ],
  ],
  ["berlin", [["consulting", 10]]],
  [
    "nordic",
    [
      ["design", 14],
      ["logo", 1],
    ],
  ],
  [
    "bakery",
    [
      ["photo", 1],
      ["cards", 500],
    ],
  ],
  [
    "brightwater",
    [
      ["content", 12],
      ["seo", 1],
    ],
  ],
  [
    "tokyo",
    [
      ["dev", 18],
      ["hosting", 3],
    ],
  ],
  [
    "lumiere",
    [
      ["design", 10],
      ["content", 6],
    ],
  ],
  [
    "techstart",
    [
      ["dev", 16],
      ["hosting", 1],
      ["domain", 2],
    ],
  ],
  [
    "lindental",
    [
      ["consulting", 8],
      ["dev", 12],
    ],
  ],
];

/** Invoices older than ~7 weeks: generated, almost all paid. */
function historicInvoices(): DemoInvoice[] {
  const rand = prng(20261206);
  const out: DemoInvoice[] = [];
  let job = 0;
  for (let issued = -362; issued <= -50; issued += 8 + Math.floor(rand() * 6)) {
    const [customer, lines] = JOBS[job++ % JOBS.length];
    const paidAfter = 6 + Math.floor(rand() * 24);
    const method = METHODS[Math.floor(rand() * METHODS.length)];
    // Every fifth job is paid in two instalments.
    const payments: [number, number, string][] =
      job % 5 === 0
        ? [
            [paidAfter - 4, 0.5, method],
            [paidAfter + 9, 0.5, method],
          ]
        : [[paidAfter, 1, method]];
    out.push({
      customer,
      issued,
      lines: lines.map(([p, q]) => [p, Math.max(1, Math.round(q * (0.7 + rand() * 0.6)))]),
      status: "paid",
      payments,
      viewed: 1 + Math.floor(rand() * 3),
    });
  }
  // The Acme retainer: the maintenance plan every month, plus extra hours.
  for (let month = 11; month >= 2; month--) {
    const extra = Math.floor(rand() * 4);
    out.push({
      customer: "acme",
      issued: -30 * month - 2,
      terms: 15,
      lines:
        extra > 0
          ? [
              ["maintenance", 1],
              ["dev", extra * 2],
            ]
          : [["maintenance", 1]],
      status: "paid",
      payments: [[9 + Math.floor(rand() * 6), 1, "card"]],
      viewed: 0,
      notes: "Monthly maintenance plan. Thank you for your business.",
      tags: ["retainer"],
    });
  }
  // One bank transfer for the last two months of it.
  const [earlier, later] = out.slice(-2);
  const [[after]] = later.payments!;
  earlier.payments = [[after + later.issued - earlier.issued, 1, "bank_transfer"]];
  later.payments = [[after, 1, "bank_transfer"]];
  earlier.paidTogether = later.paidTogether = true;
  return out.sort((a, b) => a.issued - b.issued);
}

/** The recent weeks, written out so every status and feature shows up. */
const RECENT: DemoInvoice[] = [
  // Settled with the 2% / 10 days early-payment discount.
  {
    customer: "techstart",
    issued: -44,
    lines: [
      ["dev", 20],
      ["design", 6],
    ],
    status: "paid",
    cashDiscount: { value: 2, days: 10, taken: true },
    payments: [[8, 1, "bank_transfer"]],
    viewed: 0,
    notes: "2% early-payment discount if paid within 10 days.",
  },
  // Partially paid, the rest not due yet.
  {
    customer: "brightwater",
    issued: -17,
    lines: [
      ["content", 18],
      ["seo", 1],
    ],
    status: "partially_paid",
    payments: [[9, 0.4, "bank_transfer"]],
    viewed: 2,
  },
  // Overdue and opened: the "viewed" reminder rule applies.
  {
    customer: "tokyo",
    issued: -38,
    lines: [
      ["dev", 22],
      ["hosting", 3],
    ],
    status: "overdue",
    viewed: 1,
    tags: ["follow-up"],
  },
  // Overdue and never opened: the "not opened yet" rule applies.
  {
    customer: "bakery",
    issued: -34,
    terms: 14,
    lines: [
      ["photo", 1],
      ["cards", 1000],
    ],
    status: "overdue",
    tags: ["follow-up"],
  },
  // Paid in two parts, then closed off.
  {
    customer: "acme",
    issued: -32,
    terms: 15,
    lines: [
      ["maintenance", 1],
      ["dev", 10],
    ],
    status: "complete",
    payments: [
      [9, 0.5, "card"],
      [14, 0.5, "card"],
    ],
    viewed: 0,
    tags: ["retainer"],
  },
  // XRechnung to a public-sector customer.
  {
    customer: "lindental",
    issued: -27,
    lines: [
      ["consulting", 12, "Smart meter rollout: requirements workshop"],
      ["dev", 30, "Smart meter rollout: customer portal integration"],
    ],
    status: "paid",
    payments: [[21, 1, "bank_transfer"]],
    viewed: 3,
  },
  // Québec: GST and QST on every line, each on its own row in the totals.
  {
    customer: "montroyal",
    issued: -24,
    lines: [
      ["design", 18],
      ["logo", 1],
    ],
    status: "paid",
    payments: [[12, 1, "bank_transfer"]],
    viewed: 1,
  },
  // A document discount.
  {
    customer: "nordic",
    issued: -22,
    lines: [
      ["design", 24],
      ["logo", 1],
    ],
    status: "sent",
    discount: { type: "percentage", value: 10 },
    viewed: 1,
    notes: "10% partner discount as agreed in the framework contract.",
  },
  // Issued to the wrong entity and voided.
  {
    customer: "berlin",
    issued: -20,
    lines: [["consulting", 6]],
    status: "voided",
    notes: "Voided: billed to the wrong legal entity. Replaced by the next invoice.",
  },
  {
    customer: "berlin",
    issued: -19,
    lines: [
      ["consulting", 6],
      ["content", 4],
    ],
    status: "sent",
    viewed: 2,
  },
  // Open, discount window still running.
  {
    customer: "lumiere",
    issued: -6,
    lines: [
      ["design", 16],
      ["photo", 2],
    ],
    status: "sent",
    cashDiscount: { value: 3, days: 14 },
    viewed: 1,
    notes: "3% discount if paid within 14 days.",
  },
  {
    customer: "montroyal",
    issued: -5,
    lines: [
      ["photo", 1],
      ["content", 6],
    ],
    status: "sent",
    viewed: 0,
  },
  {
    customer: "techstart",
    issued: -4,
    lines: [
      ["dev", 32],
      ["hosting", 1],
      ["domain", 3],
    ],
    status: "sent",
    tags: ["sprint-12"],
  },
  {
    customer: "brightwater",
    issued: -2,
    lines: [["content", 8]],
    status: "draft",
  },
  {
    customer: "tokyo",
    issued: 0,
    lines: [
      ["dev", 12],
      ["design", 6],
    ],
    status: "draft",
    tags: ["rush"],
  },
];

const REMINDER_RULES = [
  {
    key: "before",
    name: "Friendly heads-up",
    days_offset: 3,
    type: "before_due",
    view_condition: "any" as const,
    email_subject: "Invoice {{invoice_number}} is due on {{due_date}}",
    email_body:
      "Hi {{customer_name}},\n\nA quick heads-up that invoice {{invoice_number}} ({{amount_due}}) is due on {{due_date}}.\n\nThank you!",
  },
  {
    key: "unopened",
    name: "Not opened yet",
    days_offset: 1,
    type: "after_due",
    view_condition: "not_viewed" as const,
    email_subject: "Did invoice {{invoice_number}} reach you?",
    email_body:
      "Hi {{customer_name}},\n\nIt looks like invoice {{invoice_number}} has not been opened yet. It was due on {{due_date}}. Could you check it reached the right inbox?",
  },
  {
    key: "opened",
    name: "Opened but unpaid",
    days_offset: 7,
    type: "after_due",
    view_condition: "viewed" as const,
    email_subject: "Invoice {{invoice_number}} is now overdue",
    email_body:
      "Hi {{customer_name}},\n\nYou opened invoice {{invoice_number}} on {{viewed_date}}, and {{amount_due}} is still open since {{due_date}}. Please let us know if anything is holding it up.",
  },
  {
    key: "final",
    name: "Final notice",
    days_offset: 21,
    type: "after_due",
    view_condition: "any" as const,
    email_subject: "Final notice: invoice {{invoice_number}}",
    email_body:
      "Hi {{customer_name}},\n\nInvoice {{invoice_number}} ({{amount_due}}) is three weeks overdue. Please arrange payment this week.",
  },
];

/** A one-page PDF with a title and lines of plain ASCII, small enough to store with an expense or an invoice. */
function smallPdf(title: string, ...lines: string[]): Uint8Array {
  const body = lines.map((line, i) => `0 -${i === 0 ? 24 : 18} Td (${line}) Tj`).join(" ");
  const text = `BT /F1 14 Tf 72 720 Td (${title}) Tj /F1 11 Tf ${body} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function tableExists(name: string): boolean {
  return !!getDb().query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/**
 * What only the public demo shows: a quote with headings and options, a field
 * of one's own, an expense that repeats, a trip by car and bookings from a bank
 * file. "Load sample data" leaves it out, as it switches settings on.
 */
function seedDemoExtras(
  customerIds: Record<string, string>,
  products: Record<string, DemoProduct & { id: string }>,
  lumiereOpen: string,
): void {
  const db = getDb();
  const find = <T>(sql: string, ...values: string[]) => db.query(sql).get(...values) as T;

  // Customers from before their first document, not ten new ones this month.
  db.run(
    `UPDATE customers SET created_at = COALESCE((
       SELECT datetime(MIN(issue_date), '-4 days', '+9 hours') FROM (
         SELECT customer_id, issue_date FROM invoices
         UNION ALL SELECT customer_id, issue_date FROM quotes)
       WHERE customer_id = customers.id), created_at)`,
  );

  // The number the customer asks for in the comment on this invoice.
  const { key } = createCustomField({ place: "document", label: "Purchase order", type: "text" });
  replaceFields("invoices", lumiereOpen, { [key]: "PO-2026-118" });

  const { id: quoteId } = find<{ id: string }>(
    "SELECT id FROM quotes WHERE customer_id = ? AND status = 'sent'",
    customerIds.acme,
  );
  const line = (kind: "heading" | "subtotal", description: string) => ({
    kind,
    description,
    quantity: 0,
    unit_price: 0,
  });
  const item = (product: string, quantity: number, description: string, is_optional = false) => {
    const { id, unit, unit_price } = products[product];
    return { product_id: id, description, quantity, unit, unit_price, is_optional };
  };
  // Only a draft can be edited.
  db.run("UPDATE quotes SET status = 'draft' WHERE id = ?", [quoteId]);
  updateQuote(quoteId, {
    customer_id: customerIds.acme,
    issue_date: day(-3),
    valid_until: day(27),
    currency: "USD",
    notes: [
      "**What is included**",
      "",
      "- Two rounds of changes for every page",
      "- A test site from the first week on",
      "- Training for your team, one hour online",
      "",
      "Prices valid for 30 days. Work starts within two weeks of acceptance.",
    ].join("\n"),
    items: [
      line("heading", "Design"),
      item("design", 12, "Page layouts and icons for the customer dashboard"),
      line("subtotal", "Subtotal"),
      line("heading", "Development"),
      item("dev", 40, "Customer dashboard with sign-in, orders and invoices"),
      line("subtotal", "Subtotal"),
      line("heading", "Optional"),
      item(
        "maintenance",
        12,
        "Care plan for the first year: updates, backups and small changes",
        true,
      ),
      item("seo", 1, "SEO audit before launch", true),
    ],
  });
  db.run("UPDATE quotes SET status = 'sent' WHERE id = ?", [quoteId]);

  const rent = find<{ id: string }>(
    "SELECT id FROM expenses WHERE description = 'Studio rent' ORDER BY expense_date DESC",
  );
  repeatExpense(rent.id, { frequency: "monthly" });

  const trip = createExpense({
    vendor: "Own car",
    category: "Travel",
    description: "Visit to the Acme warehouse in Tacoma and back",
    expense_date: day(-9),
    distance: 64,
    currency: "USD",
    customer_id: customerIds.acme,
    is_billable: 1,
  });
  db.run("UPDATE expenses SET created_at = ?, updated_at = ? WHERE id = ?", [
    stamp(-9, 17),
    stamp(-9, 17),
    trip.id,
  ]);

  if (!tableExists("bank_files")) return;
  setPluginEnabled("camt-import", true);
  const newest = (customer: string, status: string) =>
    find<Invoice>(
      "SELECT * FROM invoices WHERE customer_id = ? AND status = ? ORDER BY issue_date DESC",
      customerIds[customer],
      status,
    );
  const website = newest("techstart", "sent");
  const month = new Date(website.issue_date).toLocaleString("en-US", {
    month: "long",
    timeZone: "UTC",
  });
  const bookings: [number, string, string, number][] = [
    [-1, "TechStart Inc", `${month} website work`, openAmount(website)],
    [-1, "Cascade Coffee Supply", "Coffee for the studio", -64.2],
    [-2, "Tokyo Digital Co", `Part payment ${newest("tokyo", "overdue").invoice_number}`, 1500],
    [-3, "Seattle Parking Garage", "Parking, client visit", -18.5],
    [-4, "Acme Corp", "Reimbursement parking", 48],
    [-6, "Puget Print Shop", "Order 5512, brochures", -240],
  ];
  const csv = [
    "Date,Name,Description,Amount",
    ...bookings.map(([ago, name, text, amount]) =>
      [day(ago), name, `"${text}"`, amount.toFixed(2)].join(","),
    ),
  ].join("\n");
  importFile(new TextEncoder().encode(csv), {
    name: "cascade-bank.csv",
    layout: {
      encoding: "utf-8",
      separator: ",",
      header: true,
      columns: { "0": "date", "1": "name", "2": "text", "3": "amount" },
      decimal: ".",
      date_order: "mdy",
      currency: "USD",
    },
    outgoing: true,
    followUp: { confirm: false },
  });
}

export function seedDemoData(): void {
  const db = getDb();
  // Plugin tables (time tracking) are created by plugin migrations, which a
  // caller may not have run yet. Idempotent, and a no-op when no plugin is
  // registered in this process.
  runPluginMigrations();

  const counts = db.transaction(() => seedAll())();
  logger.info(counts, "Demo data seeded");
}

function seedAll(): Record<string, number> {
  const db = getDb();
  const admin = db
    .query("SELECT id, username FROM users WHERE is_admin = 1 ORDER BY created_at LIMIT 1")
    .get() as { id: string; username: string } | null;

  // ── Taxes ────────────────────────────────────────────────────────────────
  const taxByName = (name: string) =>
    (db.query("SELECT id FROM tax_definitions WHERE name = ?").get(name) as { id: string } | null)
      ?.id;
  const salesTax =
    taxByName("WA sales tax") ??
    createTaxDefinition({
      name: "WA sales tax",
      rate: 10.25,
      description: "Seattle combined sales tax on goods",
      category_code: "S",
    }).id;
  const reverseCharge =
    taxByName("Reverse charge (EU B2B)") ??
    createTaxDefinition({
      name: "Reverse charge (EU B2B)",
      rate: 0,
      description: "VAT reverse charge: the customer accounts for the VAT",
      category_code: "AE",
    }).id;
  // Québec bills GST and QST side by side on the line amount: one combined
  // tax made of the two. Matched by rate too, so a workspace's own GST at
  // another rate is never pulled in.
  const taxAt = (name: string, rate: number) =>
    (
      db.query("SELECT id FROM tax_definitions WHERE name = ? AND rate = ?").get(name, rate) as {
        id: string;
      } | null
    )?.id;
  const gst =
    taxAt("GST", 5) ??
    createTaxDefinition({
      name: "GST",
      rate: 5,
      description: "Canada: goods and services tax",
      category_code: "S",
    }).id;
  const qst =
    taxAt("QST", 9.975) ??
    createTaxDefinition({
      name: "QST",
      rate: 9.975,
      description: "Québec sales tax",
      category_code: "S",
    }).id;
  const gstQst =
    taxByName("GST + QST") ??
    createTaxDefinition({
      name: "GST + QST",
      description: "Québec: GST and QST, each worked out on the line amount",
      component_ids: [gst, qst],
    }).id;

  // ── Customers ────────────────────────────────────────────────────────────
  const customerIds: Record<string, string> = {};
  const customerCurrency: Record<string, string> = {};
  for (const c of CUSTOMERS) {
    const { key, ...input } = c;
    const created = createCustomer(input);
    customerIds[key] = created.id;
    customerCurrency[key] = c.currency;
  }
  enableCustomerPortal(customerIds.acme);
  enableCustomerPortal(customerIds.berlin);

  // ── Products ─────────────────────────────────────────────────────────────
  const products: Record<string, DemoProduct & { id: string }> = {};
  for (const p of PRODUCTS) {
    const id = hex();
    db.run(
      "INSERT INTO products (id, name, description, sku, unit_price, unit, category, tax_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        id,
        p.name,
        p.description ?? null,
        p.sku,
        p.unit_price,
        p.unit,
        p.category,
        p.category === "goods" ? salesTax : null,
      ],
    );
    products[p.key] = { ...p, id };
  }

  /**
   * Invoice lines for a customer: EU business customers get reverse charge,
   * the Québec customer GST and QST, goods sold locally get sales tax.
   */
  const toItems = (customer: string, lines: Line[]) => {
    const currency = customerCurrency[customer];
    const eu = ["nordic", "berlin", "lindental", "lumiere"].includes(customer);
    return lines.map(([key, quantity, description], i) => {
      const p = products[key];
      const taxId =
        customer === "montroyal"
          ? gstQst
          : eu
            ? reverseCharge
            : p.category === "goods"
              ? salesTax
              : null;
      return {
        product_id: p.id,
        description: description ?? p.name,
        quantity,
        // Prices are list prices in USD; other currencies get a round local price.
        unit_price: localPrice(p.unit_price, currency),
        unit: p.unit,
        tax_id: taxId,
        sort_order: i,
      };
    });
  };

  // ── Invoices ─────────────────────────────────────────────────────────────
  const invoiceIds: Record<string, string> = {};

  let checkNumber = 1;
  const groupId = hex();
  const issue = (spec: DemoInvoice, id?: string): string => {
    const currency = customerCurrency[spec.customer];
    const terms = spec.terms ?? 30;
    const invoiceId =
      id ??
      createInvoice({
        customer_id: customerIds[spec.customer],
        issue_date: day(spec.issued),
        due_date: day(spec.issued + terms),
        payment_terms: `Net ${terms}`,
        currency,
        exchange_rate: RATES[currency],
        discount_type: spec.discount?.type ?? null,
        discount_value: spec.discount?.value ?? 0,
        cash_discount_type: spec.cashDiscount ? "percentage" : null,
        cash_discount_value: spec.cashDiscount?.value ?? 0,
        cash_discount_days: spec.cashDiscount?.days ?? 0,
        notes: spec.notes ?? "Thank you for your business. Payment is due within 30 days.",
        tags: spec.tags,
        items: toItems(spec.customer, spec.lines),
      }).id;
    if (id) {
      db.run("UPDATE invoices SET issue_date = ?, due_date = ?, payment_terms = ? WHERE id = ?", [
        day(spec.issued),
        day(spec.issued + terms),
        `Net ${terms}`,
        id,
      ]);
    }

    db.run("UPDATE invoices SET created_at = ?, updated_at = ? WHERE id = ?", [
      stamp(spec.issued, 9, 30),
      stamp(Math.min(spec.issued + 1, 0), 11),
      invoiceId,
    ]);

    if (spec.status !== "draft") {
      db.run(
        "UPDATE invoices SET status = 'sent', is_published = 1, share_token = ? WHERE id = ?",
        [hex(), invoiceId],
      );
      storeDiscountOffer(invoiceId, day(spec.issued));
      if (spec.viewed !== undefined) {
        db.run("UPDATE invoices SET first_viewed_at = ?, last_viewed_at = ? WHERE id = ?", [
          stamp(spec.issued + spec.viewed, 14, 12),
          stamp(Math.min(spec.issued + spec.viewed + 4, 0), 8, 41),
          invoiceId,
        ]);
      }
      const total = getInvoice(invoiceId)!.total;
      const payments = spec.payments ?? [];
      const fullyPaid = payments.reduce((sum, [, share]) => sum + share, 0) >= 0.999;
      let paidSoFar = 0;
      for (const [index, [after, share, method]] of payments.entries()) {
        const paidOn = day(spec.issued + after);
        if (spec.cashDiscount?.taken) {
          const amount = round2(total - round2((total * spec.cashDiscount.value) / 100));
          recordPayment(invoiceId, {
            amount,
            payment_date: paidOn,
            method,
            apply_cash_discount: true,
            reference: `TRF-${hex(3).toUpperCase()}`,
          });
        } else {
          recordPayment(invoiceId, {
            // The last of a full set of payments takes the remainder, so the
            // shares never add up to a cent more or less than the total.
            amount:
              fullyPaid && index === payments.length - 1
                ? round2(total - paidSoFar)
                : round2(total * share),
            payment_date: paidOn,
            method,
            reference: method === "check" ? `CHK ${1000 + checkNumber++}` : undefined,
          });
          paidSoFar += round2(total * share);
        }
      }
      if (spec.paidTogether) {
        db.run("UPDATE payments SET payment_group_id = ?, reference = ? WHERE invoice_id = ?", [
          groupId,
          "Retainer, two months",
          invoiceId,
        ]);
      }
      if (spec.status === "overdue" || spec.status === "voided" || spec.status === "complete") {
        db.run("UPDATE invoices SET status = ?, is_published = ? WHERE id = ?", [
          spec.status,
          spec.status === "voided" ? 0 : 1,
          invoiceId,
        ]);
      }
      if (spec.status === "partially_paid" && spec.issued + terms < 0) {
        db.run("UPDATE invoices SET status = 'overdue' WHERE id = ?", [invoiceId]);
      }
    }
    return invoiceId;
  };

  for (const spec of historicInvoices()) issue(spec);
  for (const spec of RECENT) {
    const id = issue(spec);
    if (!invoiceIds[`${spec.customer}:${spec.status}`])
      invoiceIds[`${spec.customer}:${spec.status}`] = id;
  }

  // Credit note: two hours of the Berlin invoice credited after a dispute.
  const berlinOpen = invoiceIds["berlin:sent"];
  const creditNote = createInvoice({
    customer_id: customerIds.berlin,
    type: "credit_note",
    reference_invoice_id: berlinOpen,
    issue_date: day(-12),
    currency: "EUR",
    exchange_rate: RATES.EUR,
    notes: "Credit for two consulting hours booked twice on the previous invoice.",
    items: toItems("berlin", [["consulting", 2, "Consulting (booked twice, credited)"]]).map(
      (item) => ({ ...item, unit_price: -item.unit_price }),
    ),
  });
  db.run(
    "UPDATE invoices SET status = 'sent', is_published = 1, share_token = ?, created_at = ? WHERE id = ?",
    [hex(), stamp(-12, 15), creditNote.id],
  );

  // The hours behind the Berlin invoice, for the customer: in the email, on the
  // public page and in their portal.
  const timesheet = addAttachment(
    berlinOpen,
    {
      name: "Timesheet.pdf",
      bytes: smallPdf(
        "Timesheet  Berlin Consulting GmbH",
        `${day(-26)}  Consulting: requirements workshop  4 h`,
        `${day(-24)}  Consulting: roadmap  2 h`,
        `${day(-22)}  Content writing  4 h`,
        "Total  10 h",
      ),
    },
    { forCustomer: true, createdBy: admin?.username },
  );
  db.run("UPDATE document_attachments SET created_at = ? WHERE id = ?", [
    stamp(-19, 9, 40),
    timesheet.id,
  ]);

  // Customer question on the open Lumière invoice, with the reply.
  const lumiereOpen = invoiceIds["lumiere:sent"];
  db.run(
    "INSERT INTO invoice_comments (id, invoice_id, author_type, author_name, body, created_at) VALUES (?, ?, 'customer', ?, ?, ?), (?, ?, 'staff', ?, ?, ?)",
    [
      hex(),
      lumiereOpen,
      "Camille Durand",
      "Bonjour! Could you add our purchase order number PO-2026-118 to this invoice? Our accounting team needs it to approve payment.",
      stamp(-5, 9, 14),
      hex(),
      lumiereOpen,
      admin?.username ?? "Northwind Studio",
      "Of course, PO-2026-118 is now on the invoice. The link you have shows the updated version.",
      stamp(-5, 11, 2),
    ],
  );

  // ── Quotes ───────────────────────────────────────────────────────────────
  const quote = (customer: string, issued: number, lines: Line[], notes?: string) =>
    createQuote({
      customer_id: customerIds[customer],
      issue_date: day(issued),
      valid_until: day(issued + 30),
      currency: customerCurrency[customer],
      notes: notes ?? "Prices valid for 30 days. Work starts within two weeks of acceptance.",
      items: toItems(customer, lines),
    }).id;
  const setQuote = (id: string, status: string, issued: number) => {
    db.run(
      "UPDATE quotes SET status = ?, is_published = ?, share_token = ?, created_at = ?, sent_at = ?, updated_at = ? WHERE id = ?",
      [
        status,
        status === "draft" ? 0 : 1,
        status === "draft" ? null : hex(),
        stamp(issued, 10),
        status === "draft" ? null : stamp(issued, 10),
        stamp(Math.min(issued + 3, 0), 16),
        id,
      ],
    );
  };

  // Website rebuild: accepted, then billed as a 30% deposit and the balance.
  const rebuildIssued = -58;
  const rebuild = quote(
    "techstart",
    rebuildIssued,
    [
      ["design", 40, "Website rebuild: design system and page templates"],
      ["dev", 80, "Website rebuild: development and CMS setup"],
      ["seo", 1],
    ],
    "Billed as a 30% deposit on acceptance and the balance on launch.",
  );
  setQuote(rebuild, "accepted", rebuildIssued);
  const split = convertQuoteToInvoices(rebuild, [
    { value: 30, unit: "percent", due_offset_days: 14, label: "Deposit" },
    { value: 70, unit: "percent", due_offset_days: 30, label: "Balance on launch" },
  ]);
  if (split.success) {
    const [deposit, balance] = split.data.invoices;
    issue(
      {
        customer: "techstart",
        issued: -52,
        terms: 14,
        lines: [],
        status: "paid",
        payments: [[5, 1, "bank_transfer"]],
        viewed: 0,
      },
      deposit.id,
    );
    issue(
      { customer: "techstart", issued: -9, terms: 30, lines: [], status: "sent", viewed: 1 },
      balance.id,
    );
    db.run("UPDATE quotes SET updated_at = ? WHERE id = ?", [stamp(-52, 12), rebuild]);
  }

  // Brand refresh: accepted and converted into one invoice, already paid.
  const brand = quote("bakery", -70, [
    ["logo", 1],
    ["photo", 1],
    ["cards", 1000],
  ]);
  setQuote(brand, "accepted", -70);
  const converted = convertToInvoice(brand);
  if (converted.success) {
    issue(
      {
        customer: "bakery",
        issued: -63,
        terms: 14,
        lines: [],
        status: "paid",
        payments: [[10, 1, "card"]],
        viewed: 0,
      },
      converted.data.invoice_id,
    );
  }

  setQuote(
    quote(
      "lindental",
      -12,
      [
        ["consulting", 16],
        ["dev", 60],
      ],
      "Phase 2 of the smart meter rollout. Pricing per framework agreement LT-2026-07.",
    ),
    "sent",
    -12,
  );
  setQuote(
    quote("acme", -3, [
      ["dev", 40],
      ["design", 12],
    ]),
    "sent",
    -3,
  );
  setQuote(
    quote(
      "montroyal",
      -8,
      [
        ["design", 30, "Bilingual website: design"],
        ["dev", 45, "Bilingual website: development"],
      ],
      "GST and QST are charged on each line. Prices valid for 30 days.",
    ),
    "sent",
    -8,
  );
  setQuote(
    quote("brightwater", -1, [
      ["content", 20],
      ["photo", 1],
    ]),
    "draft",
    -1,
  );
  setQuote(
    quote("nordic", -25, [
      ["photo", 2],
      ["design", 8],
    ]),
    "accepted",
    -25,
  );
  setQuote(quote("tokyo", -40, [["dev", 120]], "Fixed-scope mobile app MVP."), "rejected", -40);
  setQuote(quote("berlin", -75, [["consulting", 24]]), "expired", -75);

  // ── Numbers: in issue-date order, like a real ledger ─────────────────────
  const renumber = (
    table: "invoices" | "quotes",
    numberCol: string,
    where: string,
    prefix: string,
  ) => {
    const rows = db
      .query(`SELECT id, issue_date FROM ${table} WHERE ${where} ORDER BY issue_date, created_at`)
      .all() as { id: string; issue_date: string }[];
    const seq: Record<string, number> = {};
    for (const row of rows) {
      const year = row.issue_date.slice(0, 4);
      seq[year] = (seq[year] ?? 0) + 1;
      db.run(`UPDATE ${table} SET ${numberCol} = ? WHERE id = ?`, [
        `${prefix}-${year}-${String(seq[year]).padStart(4, "0")}`,
        row.id,
      ]);
    }
  };
  // Placeholders first, so the final numbers never collide with them.
  db.run("UPDATE invoices SET invoice_number = 'TMP-' || id WHERE status != 'draft'");
  renumber("invoices", "invoice_number", "type = 'invoice' AND status != 'draft'", "INV");
  renumber("invoices", "invoice_number", "type = 'credit_note'", "CN");
  db.run("UPDATE quotes SET quote_number = 'TMP-' || id");
  renumber("quotes", "quote_number", "1 = 1", "QT");

  // ── Recurring invoices ───────────────────────────────────────────────────
  const latestFor = (customer: string, productKey: string) =>
    (
      db
        .query(
          `SELECT i.id FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
           WHERE i.customer_id = ? AND ii.product_id = ? AND i.type = 'invoice' AND i.status != 'draft'
           ORDER BY i.issue_date DESC LIMIT 1`,
        )
        .get(customerIds[customer], products[productKey].id) as { id: string } | null
    )?.id;

  const recurring = [
    {
      customer: "acme",
      template: latestFor("acme", "maintenance"),
      frequency: "monthly",
      next: 4,
      generated: 11,
      auto_send: true,
    },
    {
      customer: "techstart",
      template: latestFor("techstart", "hosting"),
      frequency: "monthly",
      next: 9,
      generated: 6,
      auto_send: true,
    },
    {
      customer: "nordic",
      template: latestFor("nordic", "design"),
      frequency: "monthly",
      interval: 3,
      next: 38,
      generated: 3,
      auto_send: false,
    },
    {
      customer: "brightwater",
      template: latestFor("brightwater", "content"),
      frequency: "monthly",
      next: 17,
      generated: 2,
      auto_send: false,
      paused: true,
    },
  ];
  for (const r of recurring) {
    if (!r.template) continue;
    const interval = r.interval ?? 1;
    const row = createRecurring({
      customer_id: customerIds[r.customer],
      template_invoice_id: r.template,
      frequency: r.frequency,
      interval_value: interval,
      next_run_date: day(r.next),
      auto_send: r.auto_send,
    });
    db.run(
      "UPDATE recurring_invoices SET total_generated = ?, last_generated_at = ?, status = ?, created_at = ? WHERE id = ?",
      [
        r.generated,
        stamp(r.next - 30 * interval, 6),
        r.paused ? "paused" : "active",
        stamp(-30 * interval * r.generated, 9),
        row.id,
      ],
    );
  }

  // ── Reminder rules and what they already sent ────────────────────────────
  // The sample schedule takes the place of the one rule a new workspace has.
  removeUntouchedDefaultRule();
  const ruleIds: Record<string, string> = {};
  for (const { key, ...rule } of REMINDER_RULES) {
    ruleIds[key] = createRule({ ...rule, is_active: true }).id;
  }
  const overdue = db
    .query(
      "SELECT id, due_date, first_viewed_at FROM invoices WHERE status = 'overdue' AND type = 'invoice'",
    )
    .all() as { id: string; due_date: string; first_viewed_at: string | null }[];
  const daysSince = (iso: string) => Math.round((Date.parse(day(0)) - Date.parse(iso)) / DAY_MS);
  for (const inv of overdue) {
    const late = daysSince(inv.due_date);
    const log = (rule: string, offset: number) =>
      db.run(
        "INSERT INTO reminder_log (id, invoice_id, rule_id, sent_at, status) VALUES (?, ?, ?, ?, 'sent')",
        [hex(), inv.id, ruleIds[rule], stamp(-late + offset, 8)],
      );
    log("before", -3);
    if (!inv.first_viewed_at && late >= 1) log("unopened", 1);
    if (inv.first_viewed_at && late >= 7) log("opened", 7);
  }

  // ── Expenses ─────────────────────────────────────────────────────────────
  const expenses: {
    vendor: string;
    category: string;
    description: string;
    ago: number;
    amount: number;
    currency?: string;
    tax?: string;
    customer?: string;
    billable?: boolean;
    receipt?: boolean;
  }[] = [
    {
      vendor: "Harbor View Offices",
      category: "Rent",
      description: "Studio rent",
      ago: 5,
      amount: 2400,
    },
    {
      vendor: "Harbor View Offices",
      category: "Rent",
      description: "Studio rent",
      ago: 35,
      amount: 2400,
    },
    {
      vendor: "Harbor View Offices",
      category: "Rent",
      description: "Studio rent",
      ago: 66,
      amount: 2400,
    },
    {
      vendor: "Harbor View Offices",
      category: "Rent",
      description: "Studio rent",
      ago: 96,
      amount: 2400,
    },
    {
      vendor: "Figma",
      category: "Software",
      description: "Figma Professional, 3 seats",
      ago: 3,
      amount: 45,
      receipt: true,
    },
    {
      vendor: "Figma",
      category: "Software",
      description: "Figma Professional, 3 seats",
      ago: 33,
      amount: 45,
    },
    {
      vendor: "Adobe",
      category: "Software",
      description: "Creative Cloud Teams",
      ago: 9,
      amount: 89.99,
    },
    {
      vendor: "Amazon Web Services",
      category: "Utilities",
      description: "Hosting for client sites",
      ago: 2,
      amount: 312.4,
    },
    {
      vendor: "Amazon Web Services",
      category: "Utilities",
      description: "Hosting for client sites",
      ago: 32,
      amount: 298.15,
    },
    {
      vendor: "Google Workspace",
      category: "Software",
      description: "Business Standard, 4 users",
      ago: 6,
      amount: 56,
    },
    {
      vendor: "Delta Air Lines",
      category: "Travel",
      description: "SEA to JFK, Acme quarterly review",
      ago: 48,
      amount: 486.2,
      customer: "acme",
      billable: true,
      receipt: true,
    },
    {
      vendor: "The Standard High Line",
      category: "Travel",
      description: "Hotel, 2 nights",
      ago: 47,
      amount: 612,
      customer: "acme",
      billable: true,
    },
    {
      vendor: "Lufthansa",
      category: "Travel",
      description: "Flight to Berlin, workshop",
      ago: 26,
      amount: 540,
      currency: "EUR",
      customer: "berlin",
      billable: true,
    },
    {
      vendor: "Café Einstein",
      category: "Meals",
      description: "Workshop lunch with the Berlin team",
      ago: 25,
      amount: 86.5,
      currency: "EUR",
    },
    {
      vendor: "Staples",
      category: "Office",
      description: "Printer paper and toner",
      ago: 14,
      amount: 78.32,
      tax: "sales",
    },
    {
      vendor: "B&H Photo",
      category: "Equipment",
      description: "50mm lens for client shoots",
      ago: 58,
      amount: 449,
      tax: "sales",
      receipt: true,
    },
    {
      vendor: "LinkedIn",
      category: "Marketing",
      description: "Sponsored post, case study",
      ago: 19,
      amount: 250,
    },
    {
      vendor: "Moo Print",
      category: "Professional Services",
      description: "Business cards printing for Harbor & Pine",
      ago: 61,
      amount: 64,
      customer: "bakery",
      billable: true,
    },
    {
      vendor: "Kensington & Ward CPA",
      category: "Professional Services",
      description: "Quarterly bookkeeping review",
      ago: 40,
      amount: 600,
    },
    {
      vendor: "Comcast Business",
      category: "Utilities",
      description: "Studio internet",
      ago: 11,
      amount: 129.99,
    },
  ];
  for (const e of expenses) {
    const created = createExpense({
      vendor: e.vendor,
      category: e.category,
      description: e.description,
      expense_date: day(-e.ago),
      amount: e.amount,
      tax_id: e.tax === "sales" ? salesTax : null,
      currency: e.currency ?? "USD",
      exchange_rate: RATES[e.currency ?? "USD"],
      customer_id: e.customer ? customerIds[e.customer] : null,
      is_billable: e.billable ? 1 : 0,
    });
    db.run("UPDATE expenses SET created_at = ?, updated_at = ? WHERE id = ?", [
      stamp(-e.ago, 17),
      stamp(-e.ago, 17),
      created.id,
    ]);
    if (e.receipt) {
      saveExpenseReceipt(created.id, {
        name: `${e.vendor.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-receipt.pdf`,
        bytes: smallPdf(
          e.vendor,
          `Receipt  ${day(-e.ago)}`,
          `Total  ${e.currency ?? "USD"} ${created.total.toFixed(2)}`,
        ),
      });
    }
    // The bakery's printing was passed on in their brand refresh invoice.
    if (e.customer === "bakery" && converted.success) {
      db.run("UPDATE expenses SET billed_invoice_id = ? WHERE id = ?", [
        converted.data.invoice_id,
        created.id,
      ]);
    }
  }

  // ── Team: a bookkeeper and an outside accountant ─────────────────────────
  // Random passwords: nobody signs in as them, they show the Users page.
  const users = [
    {
      username: "maria",
      display_name: "Maria Lopez",
      email: "maria@northwindstudio.example",
      role: "Accountant",
    },
    {
      username: "kensington.cpa",
      display_name: "Kensington & Ward CPA",
      email: "team@kensingtonward.example",
      role: "ExternalAccountant",
    },
  ];
  for (const u of users) {
    if (db.query("SELECT 1 FROM users WHERE username = ?").get(u.username)) continue;
    db.run(
      "INSERT INTO users (id, username, display_name, email, password_hash, is_admin, is_active, role, created_at) VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?)",
      [hex(), u.username, u.display_name, u.email, bcrypt.hashSync(hex(), 8), u.role, stamp(-120)],
    );
  }

  // ── Time tracking (plugin) ───────────────────────────────────────────────
  let entryCount = 0;
  if (tableExists("tt_projects") && admin) {
    const maria = (
      db.query("SELECT id FROM users WHERE username = 'maria'").get() as { id: string } | null
    )?.id;
    const projects = [
      {
        key: "acme",
        name: "Acme Corp Retainer",
        customer: "acme",
        rate: 150,
        billable: 1,
        color: "#2563eb",
      },
      {
        key: "rebuild",
        name: "TechStart Website Rebuild",
        customer: "techstart",
        rate: 150,
        billable: 1,
        color: "#16a34a",
      },
      {
        key: "lindental",
        name: "Lindental Smart Meter Phase 2",
        customer: "lindental",
        rate: null,
        billable: 1,
        color: "#d97706",
      },
      {
        key: "internal",
        name: "Internal R&D",
        customer: null,
        rate: null,
        billable: 0,
        color: "#7c3aed",
      },
      {
        key: "old",
        name: "Brightwater Podcast Launch",
        customer: "brightwater",
        rate: 95,
        billable: 1,
        color: "#64748b",
        archived: 1,
      },
    ];
    const projectIds: Record<string, string> = {};
    for (const p of projects) {
      projectIds[p.key] = hex();
      db.run(
        "INSERT INTO tt_projects (id, name, customer_id, default_rate, billable, color, is_archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
          projectIds[p.key],
          p.name,
          p.customer ? customerIds[p.customer] : null,
          p.rate,
          p.billable,
          p.color,
          p.archived ?? 0,
          stamp(-90),
        ],
      );
    }
    const tasks: Record<string, string[]> = {
      acme: [
        "Plugin updates and backups",
        "Checkout bug fix",
        "Support call with marketing",
        "Performance tuning",
      ],
      rebuild: [
        "Homepage build",
        "CMS content model",
        "Design QA",
        "Launch checklist",
        "Accessibility fixes",
      ],
      lindental: ["Requirements workshop prep", "API mapping for meter data", "Status call"],
      internal: ["Design system cleanup", "Portfolio case study", "Tooling and automation"],
    };
    const rand = prng(42);
    const acmeBilled = invoiceIds["acme:complete"];
    // Six weeks of weekdays, two or three entries a day.
    for (let ago = 42; ago >= 1; ago--) {
      const date = new Date(Date.now() - ago * DAY_MS);
      if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
      let hour = 8 + Math.floor(rand() * 2);
      const perDay = 2 + Math.floor(rand() * 2);
      for (let k = 0; k < perDay; k++) {
        const keys = Object.keys(tasks);
        const key = keys[Math.floor(rand() * keys.length)];
        const list = tasks[key];
        const minutes = 30 + Math.floor(rand() * 8) * 15;
        const start = new Date(date);
        start.setUTCHours(hour, Math.floor(rand() * 4) * 15, 0, 0);
        const end = new Date(start.getTime() + minutes * 60_000);
        hour = end.getUTCHours() + 1;
        const billable = key === "internal" ? 0 : 1;
        // Retainer time before the last Acme invoice went out on it.
        const billed = key === "acme" && ago > 32 && acmeBilled ? 1 : 0;
        db.run(
          `INSERT INTO tt_time_entries (id, project_id, description, started_at, ended_at, duration_seconds, rate, billable, is_billed, invoice_id, user_id)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
          [
            hex(),
            projectIds[key],
            list[Math.floor(rand() * list.length)],
            start.toISOString(),
            end.toISOString(),
            minutes * 60,
            billable,
            billed,
            billed ? acmeBilled : null,
            maria && key === "lindental" ? maria : admin.id,
          ],
        );
        entryCount++;
      }
    }
  }

  // ── Activity trail for the last two weeks ────────────────────────────────
  if (admin) {
    const recentInvoices = db
      .query(
        `SELECT i.id, i.invoice_number, i.status, i.created_at, i.type FROM invoices i
         WHERE i.created_at >= ? ORDER BY i.created_at`,
      )
      .all(stamp(-21, 0)) as {
      id: string;
      invoice_number: string;
      status: string;
      created_at: string;
      type: string;
    }[];
    const log = db.prepare(
      "INSERT INTO activity_log (id, user_id, user_name, action, resource_type, resource_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const inv of recentInvoices) {
      const meta = JSON.stringify({ invoice_number: inv.invoice_number });
      log.run(hex(), admin.id, admin.username, "created", "invoice", inv.id, meta, inv.created_at);
      if (inv.status !== "draft") {
        log.run(
          hex(),
          admin.id,
          admin.username,
          "sent",
          "invoice",
          inv.id,
          meta,
          inv.created_at.replace(/ 09:30/, " 10:05"),
        );
      }
      if (inv.status === "voided") {
        log.run(
          hex(),
          admin.id,
          admin.username,
          "voided",
          "invoice",
          inv.id,
          meta,
          inv.created_at.replace(/ 09:30/, " 16:40"),
        );
      }
    }
    const recentQuotes = db
      .query("SELECT id, quote_number, created_at FROM quotes WHERE created_at >= ?")
      .all(stamp(-21, 0)) as { id: string; quote_number: string; created_at: string }[];
    for (const q of recentQuotes) {
      log.run(
        hex(),
        admin.id,
        admin.username,
        "created",
        "quote",
        q.id,
        JSON.stringify({ quote_number: q.quote_number }),
        q.created_at,
      );
    }
  }

  if (getEnv().DEMO_MODE) seedDemoExtras(customerIds, products, lumiereOpen);

  const count = (table: string, where = "1 = 1") =>
    (db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;
  return {
    customers: count("customers"),
    products: count("products"),
    invoices: count("invoices", "type = 'invoice'"),
    creditNotes: count("invoices", "type = 'credit_note'"),
    payments: count("payments"),
    quotes: count("quotes"),
    recurring: count("recurring_invoices"),
    expenses: count("expenses"),
    timeEntries: entryCount,
  };
}
