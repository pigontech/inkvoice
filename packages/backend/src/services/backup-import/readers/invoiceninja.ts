// Invoice Ninja 5: its backup is a zip with one large backup.json, whose
// records name each other by a hash that is only unique within one kind of
// record. Money is in major units. Only the members in MEMBERS are ever
// parsed, so its users, API tokens and gateway logins never are.

import { createHash } from "node:crypto";
import type { FieldPlace, FieldType, FieldValue } from "../../../types/custom-field";
import { round2 } from "../../../utils/currency";
import { todayIso } from "../../../utils/date";
import type { ForeignField, ForeignValue } from "../../custom-fields.service";
import { parseMembers } from "../json-members";
import type {
  SourceCompany,
  SourceCompanyData,
  SourceCustomer,
  SourceDeposit,
  SourceExpense,
  SourceFrequency,
  SourceInfo,
  SourceInvoice,
  SourceLine,
  SourcePayment,
  SourceQuote,
  SourceTax,
  SourceWarning,
} from "../model";
import type { ZipEntryInfo } from "../zip-reader";
import { ninjaCountry, ninjaCurrency, ninjaPaymentType } from "./invoiceninja-ids";
import { bool, htmlToText, isoDate, morphName, num, type Row, str } from "./values";

export const NINJA_ENTRY = "backup.json";

/** A backup that was read, but holds something that must not be guessed. */
export class NinjaBackupError extends Error {}

/** The currency of a number, null for none. A currency is never guessed. */
function currencyFor(id: number): string | null {
  const code = ninjaCurrency(id);
  if (id && !code) throw new NinjaBackupError(`The backup uses an unknown currency (number ${id})`);
  return code;
}

const MEMBERS = new Set([
  "app_version",
  "client_contacts",
  "clients",
  "company",
  "credits",
  "documents",
  "expense_categories",
  "expenses",
  "group_settings",
  "invoices",
  "payments",
  "products",
  "projects",
  "purchase_orders",
  "quotes",
  "recurring_expenses",
  "recurring_invoices",
  "tasks",
  "vendors",
]);

const isRecord = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/** A nested object, empty when there is none. */
const object = (v: unknown): Row => (isRecord(v) ? v : {});

/** A nested list. PHP writes one with a gap in its numbers as an object. */
const list = (v: unknown): Row[] =>
  (Array.isArray(v) ? v : isRecord(v) ? Object.values(v) : []).filter(isRecord);

const hash = (row: Row) => str(row.hashed_id) ?? "";
const isDeleted = (row: Row) => bool(row.is_deleted);

/** Its texts are plain, Markdown or HTML. Only HTML is turned into plain text. */
function text(v: Row[string] | undefined): string | null {
  const raw = str(v);
  return raw && /<\/?[a-z][^<>]*>|&(#\d+|[a-z]+);/i.test(raw) ? htmlToText(raw) : raw;
}

const joined = (...parts: (string | null | undefined)[]) =>
  parts.filter(Boolean).join("\n\n") || null;

export class NinjaBackup {
  readonly info: SourceInfo;
  readonly company: SourceCompany;
  private readonly companyRow: Row;

  constructor(private readonly members: Map<string, unknown>) {
    this.companyRow = object(members.get("company"));
    const settings = object(this.companyRow.settings);
    this.info = {
      app: "invoiceninja",
      version: str(members.get("app_version") as Row[string]),
      paymentShape: "allocations",
      dialect: "json",
      migrationCount: 0,
    };
    // Its key is what their API knows the company by, so only a hash of it is used here.
    const key = createHash("sha256")
      .update(str(this.companyRow.company_key) ?? hash(this.companyRow))
      .digest("hex")
      .slice(0, 12);
    this.company = {
      id: key,
      name: str(settings.name) ?? "Company",
      currency: currencyFor(num(settings.currency_id)),
      key,
      counts: {
        customers: this.live("clients").length,
        invoices: this.live("invoices").length,
        quotes: this.live("quotes").length,
        expenses: this.live("expenses").length,
      },
    };
  }

  static is(members: Map<string, unknown>): boolean {
    return isRecord(members.get("company")) && Array.isArray(members.get("clients"));
  }

  /** All records of a kind, the oldest first. */
  private rows(member: string): Row[] {
    return list(this.members.get(member)).sort((a, b) => num(a.id) - num(b.id));
  }

  /** The records that are not deleted. An archived one is as good as any other. */
  private live(member: string): Row[] {
    return this.rows(member).filter((row) => !isDeleted(row));
  }

  read(zipEntries: ZipEntryInfo[]): SourceCompanyData {
    return readCompany(
      this.company,
      object(this.companyRow.custom_fields),
      (member) => this.rows(member),
      zipEntries,
    );
  }
}

/** The members of a backup.json the import needs. Throws a JsonError. */
export function parseNinjaBackup(bytes: Uint8Array): NinjaBackup | null {
  const members = parseMembers(bytes, MEMBERS);
  return NinjaBackup.is(members) ? new NinjaBackup(members) : null;
}

// ---- Custom fields ------------------------------------------------------------

type FieldKind =
  | "client"
  | "contact"
  | "invoice"
  | "product"
  | "expense"
  | "payment"
  | "surcharge"
  | "vendor";

/** A field is set up as "Label", "Label|type" or "Label|Choice,Choice". */
function readField(setup: Row, kind: FieldKind, n: number): ForeignField | null {
  const [label, type = ""] = (str(setup[`${kind}${n}`]) ?? "").split("|", 2);
  if (!label.trim()) return null;
  const types: Record<string, FieldType> = {
    "": "text",
    single_line_text: "text",
    multi_line_text: "text",
    switch: "checkbox",
    date: "date",
  };
  const known = types[type];
  return known
    ? { label: label.trim(), type: known }
    : {
        label: label.trim(),
        type: "select",
        options: type
          .split(",")
          .map((option) => option.trim())
          .filter(Boolean),
      };
}

function readValues(setup: Row, kind: FieldKind, row: Row): ForeignValue[] {
  return [1, 2, 3, 4].flatMap((n) => {
    const field = readField(setup, kind, n);
    const raw = str(row[`custom_value${n}`]);
    if (!field || !raw) return [];
    const value: FieldValue = field.type === "checkbox" ? bool(raw) : raw;
    return [{ ...field, value, text: raw }];
  });
}

const asLines = (values: ForeignValue[]) => values.map((v) => `${v.label}: ${v.text}`);

// ---- Taxes, lines and surcharges ----------------------------------------------

/** Their tax types that say why a tax of 0 % is one. */
const TAX_TYPES: Record<number, SourceTax["category"]> = { 5: "E", 9: "AE", 10: "K" };

/** The up to three taxes of a line, a document, a product or an expense. */
function readTaxes(row: Row): SourceTax[] {
  return [1, 2, 3].flatMap((n) => {
    const name = str(row[`tax_name${n}`]);
    if (!name) return [];
    const percent = num(row[`tax_rate${n}`]);
    const category =
      TAX_TYPES[num(row.tax_id)] ?? (/reverse.?charge/i.test(name) ? ("AE" as const) : undefined);
    return [
      {
        name,
        percent,
        compound: false,
        fixedAmount: null,
        amount: num(row[`tax_amount${n}`]),
        ...(percent === 0 && category && { category }),
      },
    ];
  });
}

const rateOf = (taxes: SourceTax[]) => taxes.reduce((sum, tax) => sum + tax.percent, 0) / 100;

/** The tax on an amount that is without it, or, if `included`, the tax in it. */
const taxOn = (amount: number, taxes: SourceTax[], included: boolean) =>
  included
    ? round2(amount - amount / (1 + rateOf(taxes)))
    : taxes.reduce((sum, tax) => sum + round2((amount * tax.percent) / 100), 0);

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Lines with the same taxes. */
function byTaxes(lines: SourceLine[]): { taxes: SourceTax[]; net: number }[] {
  const groups = new Map<string, { taxes: SourceTax[]; net: number }>();
  for (const line of lines) {
    const key = JSON.stringify(line.taxes.map((tax) => [tax.name, tax.percent]));
    const group = groups.get(key) ?? { taxes: line.taxes, net: 0 };
    group.net += line.total;
    groups.set(key, group);
  }
  return [...groups.values()];
}

const plainLine = (name: string, amount: number, taxes: SourceTax[]): SourceLine => ({
  name,
  description: null,
  quantity: 1,
  unitPrice: amount,
  unit: null,
  productId: null,
  discount: 0,
  taxes,
  total: amount,
  customFields: [],
});

/**
 * The surcharges as lines, each with the tax it was charged with. The backup
 * says which ones are taxed, but not every version went by that, and it never
 * says at what rate. So it is worked out: the tax that the lines don't
 * explain is the one on the surcharges.
 */
function surchargeLines(row: Row, setup: Row, lines: SourceLine[], discount: number): SourceLine[] {
  const surcharges = [1, 2, 3, 4].flatMap((n) => {
    const amount = num(row[`custom_surcharge${n}`]);
    const name = str(setup[`surcharge${n}`])?.split("|")[0] || "Surcharge";
    return amount ? [{ name, amount, flagged: bool(row[`custom_surcharge_tax${n}`]) }] : [];
  });
  if (surcharges.length === 0) return [];

  const included = bool(row.uses_inclusive_taxes);
  const groups = byTaxes(lines);
  const net = sum(groups.map((group) => group.net));
  const share = net ? 1 - discount / net : 1;
  const explained = sum(groups.map((group) => taxOn(group.net * share, group.taxes, included)));
  const charged = included
    ? num(row.total_taxes)
    : num(row.amount) - (net - discount) - sum(surcharges.map((s) => s.amount));
  const left = charged - explained;

  const ownTaxes = readTaxes(row);
  const candidates = [ownTaxes, ...groups.map((group) => group.taxes)].filter(
    (taxes) => rateOf(taxes) > 0,
  );
  // What the backup says comes first, and stays unless another way fits better.
  const flagged = sum(surcharges.map((s, i) => (s.flagged ? 1 << i : 0)));
  const ways = [flagged, ...Array.from({ length: 1 << surcharges.length }, (_, mask) => mask)];
  let best = { mask: 0, taxes: [] as SourceTax[], off: Math.abs(left) };
  for (const mask of ways) {
    const taxed = sum(surcharges.map((s, i) => (mask & (1 << i) ? s.amount : 0)));
    for (const taxes of candidates) {
      const off = Math.abs(left - taxOn(taxed, taxes, included));
      if (off < best.off - 0.011) best = { mask, taxes, off };
    }
  }
  return surcharges.map((s, i) =>
    plainLine(s.name, s.amount, best.mask & (1 << i) ? best.taxes : []),
  );
}

// ---- Company data --------------------------------------------------------------

const EVERY: Record<number, SourceFrequency> = {
  1: { frequency: "daily", interval: 1 },
  2: { frequency: "weekly", interval: 1 },
  3: { frequency: "weekly", interval: 2 },
  4: { frequency: "weekly", interval: 4 },
  5: { frequency: "monthly", interval: 1 },
  6: { frequency: "monthly", interval: 2 },
  7: { frequency: "monthly", interval: 3 },
  8: { frequency: "monthly", interval: 4 },
  9: { frequency: "monthly", interval: 6 },
  10: { frequency: "yearly", interval: 1 },
  11: { frequency: "yearly", interval: 2 },
  12: { frequency: "yearly", interval: 3 },
};

/** Words it fills in on each invoice of a schedule, such as ":MONTH" and "[MONTHYEAR|MONTHYEAR+1]". */
const PLACEHOLDER = /:(DAY|WEEK|MONTH|QUARTER|YEAR)|\[(DAY|WEEK|MONTH|QUARTER|YEAR)[A-Z]*\|/;

/** The types of the lines it adds itself: gateway fees and late fees. */
const FEES = new Set([3, 4, 5]);

/** The longest text the payment terms of an invoice take when it is edited. */
const MAX_TERMS = 500;

function readCompany(
  company: SourceCompany,
  setup: Row,
  rows: (member: string) => Row[],
  zipEntries: ZipEntryInfo[],
): SourceCompanyData {
  const live = (member: string) => rows(member).filter((row) => !isDeleted(row));
  const index = (records: Row[]) => new Map(records.map((row) => [hash(row), row]));
  const warnings: SourceWarning[] = [];
  /** One warning about all of `about`, with the first five of them. */
  const warn = (code: SourceWarning["code"], about: string[]) => {
    if (about.length === 0) return;
    const named = [...new Set(about)].filter(Boolean);
    const detail = [...named.slice(0, 5), ...(named.length > 5 ? ["…"] : [])].join(", ");
    warnings.push({ code, count: about.length, ...(detail && { detail }) });
  };
  const count = (code: SourceWarning["code"], n: number) => {
    if (n > 0) warnings.push({ code, count: n });
  };

  // ---- Documents that come over, and the customers they need
  const carts = live("invoices").filter((row) => bool(row.is_proforma));
  const invoiceRows = live("invoices").filter((row) => !bool(row.is_proforma));
  const quoteRows = live("quotes");
  const creditRows = live("credits");
  const scheduleRows = live("recurring_invoices");
  const needed = new Set(
    [...invoiceRows, ...quoteRows, ...creditRows, ...scheduleRows].map((row) => str(row.client_id)),
  );
  const clientRows = rows("clients").filter((row) => !isDeleted(row) || needed.has(hash(row)));
  count(
    "skipped_deleted",
    rows("clients").length -
      clientRows.length +
      sum(
        [
          "invoices",
          "quotes",
          "credits",
          "payments",
          "products",
          "expenses",
          "recurring_invoices",
          "recurring_expenses",
        ].map((member) => rows(member).filter(isDeleted).length),
      ),
  );
  count("skipped_carts", carts.length);

  // ---- Customers
  const groups = index(rows("group_settings"));
  const contacts = Map.groupBy(live("client_contacts"), (row) => str(row.client_id) ?? "");
  const personName = (row: Row | undefined) =>
    [str(row?.first_name), str(row?.last_name)].filter(Boolean).join(" ") || null;
  const currencies = new Map<string, string | null>();
  const customers: SourceCustomer[] = clientRows.map((row) => {
    const id = hash(row);
    const group = groups.get(str(row.group_settings_id) ?? "");
    const currency =
      currencyFor(num(object(row.settings).currency_id)) ??
      currencyFor(num(object(group?.settings).currency_id)) ??
      company.currency;
    currencies.set(id, currency);

    const people = [...(contacts.get(id) ?? [])].sort(
      (a, b) => Number(bool(b.is_primary)) - Number(bool(a.is_primary)),
    );
    const main = people.find((p) => str(p.email)) ?? people[0];
    const others = people.filter((p) => p !== main);
    const email = str(main?.email);
    const person = personName(main);
    const name = str(row.name) ?? person ?? email ?? `Customer ${str(row.number) ?? id}`;
    const phone = str(row.phone) ?? str(main?.phone);
    const address = (prefix: "" | "shipping_") => {
      const field = (n: string) => str(row[`${prefix}${n}`]);
      const country = ninjaCountry(num(row[`${prefix}country_id`]));
      const parts = {
        line1: field("address1"),
        line2: field("address2"),
        city: field("city"),
        state: field("state"),
        postalCode: field("postal_code"),
      };
      const used = Object.values(parts).some(Boolean) || (prefix === "" && country !== null);
      return used ? { name: null, ...parts, country, countryName: null, phone: null } : null;
    };
    const about = (p: Row, withEmail: boolean) =>
      [
        personName(p),
        withEmail ? str(p.email) : null,
        str(p.phone) === phone ? null : str(p.phone),
        ...asLines(readValues(setup, "contact", p)),
      ]
        .filter(Boolean)
        .join(", ");
    // The main contact has its place, unless there is more to say about it.
    const mainText = main ? about(main, false) : "";
    const contactLines = [
      mainText !== (person ?? "") ? mainText : "",
      ...others.map((p) => about(p, true)),
    ].filter(Boolean);
    const numbers = [
      str(row.number) && `Customer number: ${str(row.number)}`,
      str(row.id_number) && `ID number: ${str(row.id_number)}`,
    ].filter(Boolean);
    return {
      id,
      name,
      companyName: null,
      contactName: person === name ? null : person,
      email,
      extraEmails: others.flatMap((p) => (bool(p.send_email) ? (str(p.email) ?? []) : [])),
      phone,
      website: str(row.website),
      taxId: str(row.vat_number),
      currency,
      billing: address(""),
      shipping: address("shipping_"),
      customFields: readValues(setup, "client", row),
      notes: [
        numbers.join("\n"),
        contactLines.length > 0 ? ["Contacts:", ...contactLines].join("\n") : "",
        text(row.public_notes) ?? "",
        text(row.private_notes) ?? "",
      ].filter(Boolean),
    };
  });
  const currencyOf = (row: Row) => currencies.get(str(row.client_id) ?? "") ?? company.currency;

  // ---- Products
  const productRows = live("products");
  const productIds = new Map(productRows.map((row) => [str(row.product_key), hash(row)]));
  const products = productRows.map((row) => ({
    id: hash(row),
    name: str(row.product_key) ?? text(row.notes) ?? "Item",
    description: str(row.product_key) ? text(row.notes) : null,
    price: num(row.price),
    unit: null,
    taxes: readTaxes(row),
    archived: row.deleted_at !== null && row.deleted_at !== undefined,
  }));

  // ---- What invoices, quotes, credits and schedules share
  const readDocument = (row: Row, { sign = 1, isQuote = false } = {}) => {
    const own = readTaxes(row);
    const lines = list(row.line_items).map((line): SourceLine => {
      const notes = text(line.notes);
      // A fee of theirs has a word of their program where a product has its key.
      const key = FEES.has(num(line.type_id)) && notes ? null : str(line.product_key);
      const quantity = num(line.quantity);
      const price = num(line.cost);
      const full = quantity * price;
      const discount = num(line.discount);
      // Not in the total of a newer version. An older one takes no notice of
      // the mark and charges the line, so there it is a line like any other.
      const optional = bool(line.is_optional) && full !== 0 && num(line.line_total) === 0;
      const taken = bool(line.is_amount_discount) ? discount : (full * discount) / 100;
      const off = discount === 0 ? 0 : optional ? taken : full - num(line.line_total);
      return {
        name: key ?? notes ?? "Item",
        description: key ? notes : null,
        quantity,
        unitPrice: sign * price,
        unit: null,
        productId: key ? (productIds.get(key) ?? null) : null,
        discount: sign * off,
        taxes: [...readTaxes(line), ...own],
        total: sign * (full - off),
        customFields: readValues(setup, "product", line),
        // Only a quote has options here.
        ...((quantity === 0 || (optional && !isQuote)) && { textOnly: true }),
        ...(optional && isQuote && { optional }),
      };
    });
    const counted = lines.filter((line) => !line.optional && !line.textOnly);
    const net = sum(counted.map((line) => line.total));
    const isAmount = bool(row.is_amount_discount);
    const value = num(row.discount);
    const amount = round2(isAmount ? sign * value : (net * value) / 100);

    // Theirs lowers the lines only, ours the surcharges as well. And an amount
    // off prices with tax is with tax there, without it here. In both cases the
    // discount becomes a line for each kind of tax.
    const signed: Row = { ...row };
    for (const field of [
      "amount",
      "total_taxes",
      ...[1, 2, 3, 4].map((n) => `custom_surcharge${n}`),
    ])
      signed[field] = sign * num(row[field]);
    const surcharges = surchargeLines(signed, setup, counted, amount);
    const included = bool(row.uses_inclusive_taxes);
    const asLine = amount !== 0 && (surcharges.length > 0 || (included && isAmount));
    const discounts = asLine
      ? byTaxes(counted).map((group) =>
          plainLine("Discount", net ? round2((-amount * group.net) / net) : 0, group.taxes),
        )
      : [];
    return {
      id: hash(row),
      customerId: str(row.client_id),
      currency: currencyOf(row),
      exchangeRate: num(row.exchange_rate),
      rateUnsure: true,
      taxPerItem: true,
      discountBeforeTax: true,
      taxIncluded: included,
      discount:
        value !== 0 && !asLine
          ? {
              type: isAmount ? ("amount" as const) : ("percentage" as const),
              value,
              amount,
            }
          : null,
      lines: [...lines, ...discounts, ...surcharges],
      taxes: [],
      subtotal: net,
      tax: sign * num(row.total_taxes),
      total: sign * num(row.amount),
      customFields: [
        ...readValues(setup, "invoice", row),
        ...(str(row.po_number)
          ? [
              {
                label: "PO number",
                type: "text" as const,
                value: str(row.po_number)!,
                text: str(row.po_number)!,
              },
            ]
          : []),
      ],
    };
  };
  /** Terms that fit have their own place on an invoice. All others go into the notes. */
  const readTexts = (row: Row, hasTerms: boolean) => {
    const terms = text(row.terms);
    const own = hasTerms && terms !== null && terms.length <= MAX_TERMS;
    return {
      paymentTerms: own ? terms : null,
      notes: joined(text(row.public_notes), own ? null : terms, text(row.footer)),
    };
  };
  const dateOf = (row: Row) =>
    isoDate(row.date) ??
    (num(row.created_at)
      ? new Date(num(row.created_at) * 1000).toISOString().slice(0, 10)
      : "1970-01-01");

  // ---- Payments
  const invoicesByHash = index(invoiceRows);
  const paymentsOf = new Map<string, SourcePayment[]>();
  const onAccount: SourceDeposit[] = [];
  const CANCELLED = 2;
  const FAILED = 3;
  for (const row of live("payments")) {
    if ([CANCELLED, FAILED].includes(num(row.status_id))) continue;
    const links = list(row.paymentables)
      .filter((link) => str(link.deleted_at) === null)
      .map((link) => ({
        kind: morphName(link.paymentable_type),
        invoice: str(link.paymentable_id) ?? "",
        amount: num(link.amount) - num(link.refunded),
      }))
      .filter((link) => link.amount > 0);
    // A payment can use credit of the customer next to the money that came in.
    let credit = sum(links.filter((l) => l.kind.startsWith("credit")).map((l) => l.amount));
    let money = num(row.amount) - num(row.refunded);
    const type = ninjaPaymentType(num(row.type_id));
    const number = str(row.number);
    const add = (invoiceId: string, amount: number, method: string | null) => {
      const payments = paymentsOf.get(invoiceId) ?? [];
      // Here an invoice has each reference once, there "Bank transfer" may be all of them.
      const taken = new Set(payments.map((p) => p.number));
      const reference = str(row.transaction_reference);
      const choices = [
        reference ?? number,
        reference ? `${reference} (${number})` : `${number} (${method})`,
        `${reference} (${number}, ${method})`,
      ];
      payments.push({
        number: choices.find((choice) => !taken.has(choice)) ?? null,
        date: dateOf(row),
        amount: round2(amount),
        method,
        notes: joined(type.name, text(row.private_notes)),
        customFields: readValues(setup, "payment", row),
      });
      paymentsOf.set(invoiceId, payments);
    };
    for (const link of links) {
      if (!link.kind.startsWith("invoice") || !invoicesByHash.has(link.invoice)) continue;
      const byCredit = Math.min(credit, link.amount);
      const byMoney = round2(link.amount - byCredit);
      credit = round2(credit - byCredit);
      money -= byMoney;
      if (byCredit > 0) add(link.invoice, byCredit, "Credit");
      if (byMoney > 0) add(link.invoice, byMoney, type.method);
    }
    const customerId = str(row.client_id);
    if (round2(money) > 0 && customerId) {
      onAccount.push({
        customerId,
        amount: round2(money),
        currency: currencyFor(num(row.currency_id)) ?? currencyOf(row),
        payment: [number, dateOf(row)].filter(Boolean).join(", "),
      });
    }
  }

  // ---- Invoices and credits
  const DRAFT = 1;
  const VOID = 5;
  const REVERSED = 6;
  const creditsOf = Map.groupBy(
    creditRows.filter((row) => num(row.status_id) !== DRAFT),
    (row) => str(row.invoice_id) ?? "",
  );
  // An invoice that asks for less than nothing is a credit note here.
  const isCredit = (row: Row) => num(row.amount) < 0;
  // A credit settles its invoice when that leaves open what the backup says.
  // Any other credit of an invoice is the customer's to use.
  const settled = new Set<string>();
  const cancelledWithPayments: string[] = [];
  const invoices: SourceInvoice[] = invoiceRows.map((row) => {
    const id = hash(row);
    const status = num(row.status_id);
    const number = str(row.number) ?? `DRAFT-${id}`;
    const total = num(row.amount);
    const payments = (paymentsOf.get(id) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    const paid = sum(payments.map((p) => p.amount));
    const credited = sum((creditsOf.get(id) ?? []).map((credit) => num(credit.amount)));
    const fits = round2(Math.max(0, total - paid - credited)) === round2(num(row.balance));
    if (credited > 0 && fits) settled.add(id);
    const isVoid = status === VOID || (status === REVERSED && !settled.has(id));
    if (isCredit(row)) {
      return {
        ...readDocument(row),
        ...readTexts(row, false),
        number,
        date: dateOf(row),
        dueDate: null,
        status: isVoid ? "void" : status === DRAFT ? "draft" : "sent",
        creditFor: null,
        isCreditNote: true,
        dueAmount: 0,
        creditLeft: isVoid || status === DRAFT ? 0 : -num(row.balance),
        payments: [],
      };
    }
    if (isVoid && paid > 0) {
      cancelledWithPayments.push(`${number} (${paid.toFixed(2)} ${currencyOf(row) ?? ""})`);
    }
    return {
      ...readDocument(row),
      ...readTexts(row, true),
      number,
      date: dateOf(row),
      dueDate: isoDate(row.due_date),
      status: isVoid ? "void" : status === DRAFT ? "draft" : "sent",
      creditFor: null,
      isCreditNote: false,
      // Nothing is owed on a cancelled invoice there. Here it keeps what was open.
      // Less than nothing is owed when more was paid, which is credit here.
      dueAmount: Math.max(0, isVoid ? round2(total - paid) : num(row.balance)),
      payments,
    };
  });
  // There an invoice and a credit can both be 0001, here they are in one list.
  const invoiceNumbers = new Set(invoices.map((invoice) => invoice.number));
  const renumbered: string[] = [];
  const creditNumber = (row: Row) => {
    const own = str(row.number);
    if (!own) return `DRAFT-CREDIT-${hash(row)}`;
    let number = own;
    while (invoiceNumbers.has(number)) number = `CN-${number}`;
    if (number !== own) renumbered.push(number);
    return number;
  };
  for (const row of creditRows) {
    const invoiceId = str(row.invoice_id);
    const isDraft = num(row.status_id) === DRAFT;
    invoices.push({
      ...readDocument(row, { sign: -1 }),
      ...readTexts(row, false),
      number: creditNumber(row),
      date: dateOf(row),
      dueDate: null,
      status: isDraft ? "draft" : "sent",
      creditFor: invoiceId && settled.has(invoiceId) && !isDraft ? invoiceId : null,
      isCreditNote: true,
      dueAmount: 0,
      creditLeft: isDraft ? 0 : num(row.balance),
      payments: [],
    });
  }
  warn("credit_renumbered", renumbered);
  warn("void_with_payments", cancelledWithPayments);
  const numbered = (row: Row) => str(row.number) ?? "";
  warn(
    "deposit_requests",
    invoiceRows
      .filter((row) => num(row.partial) > 0 && num(row.balance) > 0 && num(row.status_id) !== DRAFT)
      .map(numbered),
  );
  warn(
    "internal_notes",
    [...invoiceRows, ...quoteRows, ...creditRows, ...scheduleRows]
      .filter((row) => str(row.private_notes))
      .map(numbered),
  );

  // ---- Quotes
  const quoteStatus = (row: Row): SourceQuote["status"] => {
    const status = num(row.status_id);
    const until = isoDate(row.due_date);
    if (status === 1) return "draft";
    if (status === 3) return "accepted";
    if (status === 4)
      return invoicesByHash.has(str(row.invoice_id) ?? "") ? "converted" : "accepted";
    if (status === 5) return "rejected";
    return status === -1 || (until !== null && until < todayIso()) ? "expired" : "sent";
  };
  const quotes: SourceQuote[] = quoteRows.map((row) => ({
    ...readDocument(row, { isQuote: true }),
    notes: readTexts(row, false).notes,
    number: str(row.number) ?? `DRAFT-QUOTE-${hash(row)}`,
    date: dateOf(row),
    validUntil: isoDate(row.due_date),
    status: quoteStatus(row),
    invoiceId: str(row.invoice_id),
  }));

  // ---- Schedules
  const nextRun = (row: Row) => isoDate(row.next_send_date_client) ?? isoDate(row.next_send_date);
  const runsLeft = (row: Row) => {
    const left = num(row.remaining_cycles);
    return left < 0 ? null : left;
  };
  const DONE = 4;
  const recurring = scheduleRows.map((row) => {
    const { paymentTerms, notes } = readTexts(row, true);
    return {
      ...readDocument(row),
      paymentTerms,
      notes,
      number: numbered(row) || hash(row),
      date: nextRun(row) ?? todayIso(),
      frequency: EVERY[num(row.frequency_id)] ?? null,
      nextRun: nextRun(row),
      endDate: null,
      runsLeft: runsLeft(row),
      status: num(row.status_id) === DONE ? ("completed" as const) : ("active" as const),
      sendAutomatically: false,
    };
  });
  warn(
    "recurring_placeholders",
    recurring
      .filter((s) =>
        [s.notes, ...s.lines.flatMap((l) => [l.name, l.description])].some(
          (t) => t && PLACEHOLDER.test(t),
        ),
      )
      .map((s) => s.number),
  );

  // ---- Expenses
  const categories = index(rows("expense_categories"));
  const vendors = index(rows("vendors"));
  const files = new Map(zipEntries.map((entry) => [entry.name.split("/").pop() ?? "", entry]));
  const receipts = new Map<string, { path: string; name: string | null }>();
  let missingReceipts = 0;
  let otherFiles = 0;
  for (const row of rows("documents")) {
    if (!/^expenses?$/.test(morphName(row.documentable_type))) {
      otherFiles++;
      continue;
    }
    const expenseId = str(row.documentable_id) ?? "";
    const entry = [str(row.hash), str(row.url)]
      .map((path) => files.get(path?.split("/").pop() ?? ""))
      .find((found) => found !== undefined);
    // An expense holds one receipt here.
    if (receipts.has(expenseId)) otherFiles++;
    else if (entry) receipts.set(expenseId, { path: entry.name, name: str(row.name) });
    else missingReceipts++;
  }

  const taxByAmount: string[] = [];
  /** An amount without its taxes, and what it comes to with them. */
  const expenseMoney = (row: Row) => {
    const amount = num(row.amount);
    const taxes = readTaxes(row);
    const included = bool(row.uses_inclusive_taxes);
    const named = [1, 2, 3].flatMap((n) => {
      const tax = num(row[`tax_amount${n}`]);
      return tax ? [`${str(row[`tax_name${n}`]) ?? "Tax"}: ${tax.toFixed(2)}`] : [];
    });
    if (bool(row.calculate_tax_by_amount) && named.length > 0) {
      // A tax typed in as an amount has no rate, and here every tax has one.
      const tax = sum([1, 2, 3].map((n) => num(row[`tax_amount${n}`])));
      const total = round2(included ? amount : amount + tax);
      return { amount: total, taxes: [], total, taxNotes: named };
    }
    const tax = taxOn(amount, taxes, included);
    return included
      ? { amount: round2(amount - tax), taxes, total: amount, taxNotes: [] }
      : { amount, taxes, total: round2(amount + tax), taxNotes: [] };
  };
  const readExpense = (row: Row) => {
    const { taxNotes, ...money } = expenseMoney(row);
    const type = ninjaPaymentType(num(row.payment_type_id));
    const paidOn = isoDate(row.payment_date);
    const customerId = str(row.client_id);
    return {
      id: hash(row),
      number: str(row.number),
      ...money,
      hasTaxNotes: taxNotes.length > 0,
      currency: currencyFor(num(row.currency_id)) ?? company.currency,
      vendor: str(vendors.get(str(row.vendor_id) ?? "")?.name),
      category: str(categories.get(str(row.category_id) ?? "")?.name),
      customerId,
      billable:
        customerId !== null && (bool(row.should_be_invoiced) || str(row.invoice_id) !== null),
      notes: text(row.public_notes),
      details: [
        text(row.private_notes),
        str(row.transaction_reference) && `Reference: ${str(row.transaction_reference)}`,
        paidOn && `Paid: ${[paidOn, type.name ?? type.method].filter(Boolean).join(", ")}`,
        ...taxNotes.map((note) => `Included ${note}`),
      ].filter((line): line is string => !!line),
    };
  };
  const expenses: SourceExpense[] = live("expenses").map((row) => {
    const { hasTaxNotes, ...expense } = readExpense(row);
    if (hasTaxNotes) taxByAmount.push(expense.number ?? expense.id);
    // Its rate is to the currency it is billed in, ours to the company's.
    const billedIn = ninjaCurrency(num(row.invoice_currency_id));
    const rate = num(row.exchange_rate);
    const receipt = receipts.get(expense.id);
    return {
      ...expense,
      date: dateOf(row),
      exchangeRate: billedIn === company.currency && rate !== 1 ? rate : 0,
      invoiceId: str(row.invoice_id),
      customFields: readValues(setup, "expense", row),
      receiptPath: receipt?.path ?? null,
      receiptName: receipt?.name ?? null,
    };
  });
  const recurringExpenses = live("recurring_expenses").map((row) => {
    const { hasTaxNotes, number: _number, total: _total, ...expense } = readExpense(row);
    if (hasTaxNotes) taxByAmount.push(str(row.number) ?? expense.id);
    return {
      ...expense,
      frequency: EVERY[num(row.frequency_id)] ?? null,
      nextRun: nextRun(row),
      runsLeft: runsLeft(row),
      completed: num(row.status_id) === DONE,
    };
  });
  warn("expense_tax_amount", taxByAmount);
  count("missing_receipt", missingReceipts);
  count("files_not_imported", otherFiles);
  count("time_not_imported", live("tasks").length + live("projects").length);
  count("purchase_orders_not_imported", live("purchase_orders").length);

  const places: [FieldKind, FieldPlace][] = [
    ["client", "customer"],
    ["invoice", "document"],
    ["product", "line_item"],
  ];
  return {
    company,
    customFields: places.flatMap(([kind, place]) =>
      [1, 2, 3, 4].flatMap((n) => {
        const field = readField(setup, kind, n);
        return field ? [{ ...field, place }] : [];
      }),
    ),
    customers,
    products,
    invoices,
    quotes,
    recurring,
    expenses,
    recurringExpenses,
    onAccount,
    warnings,
  };
}
