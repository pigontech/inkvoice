import { getDb } from "../database/connection";
import type { CustomFieldValues, FieldValue } from "../types/custom-field";
import type { Customer } from "../types/customer";
import { countryCode } from "../utils/country";
import { normHeader, suggestMapping } from "../utils/csv-mapping";
import { cellAt } from "../utils/csv-parser";
import {
  isAddressList,
  isEmailAddress,
  MAX_EXTRA_EMAILS,
  parseAddressList,
} from "../utils/email-address";
import { nameKey } from "../utils/search-text";
import { type FieldColumn, fieldReader, suggestFieldColumns } from "./custom-field-csv";
import { withCustomFields } from "./custom-fields.service";
import { createCustomer, updateCustomer } from "./customer.service";

// Import of customers from a CSV. Rows of the same company become one customer:
// Harvest and FreshBooks write one row for each contact, and Harvest keeps the
// addresses in a second file. A customer that is in Inkvoice already is
// completed, never overwritten, so a file can be imported twice.

export const CUSTOMER_IMPORT_FIELDS = [
  "name",
  "contact_person",
  "first_name",
  "last_name",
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
] as const;
export type CustomerImportField = (typeof CUSTOMER_IMPORT_FIELDS)[number];

const HEADER_ALIASES: Record<CustomerImportField, string[]> = {
  name: [
    "name",
    "client name",
    "organization",
    "company",
    "company name",
    "client",
    "customer",
    "firma",
    "unternehmen",
    "kunde",
    "societe",
    "raison sociale",
    "entreprise",
    "empresa",
    "razon social",
    "cliente",
    "musteri",
    "sirket",
  ],
  contact_person: [
    "contact person",
    "contactperson",
    "contact",
    "contact name",
    "attention",
    "ansprechpartner",
    "kontakt",
    "personne de contact",
    "contacto",
    "persona de contacto",
    "yetkili",
    "ilgili kisi",
  ],
  first_name: ["first name", "vorname", "prenom", "nombre", "ad"],
  last_name: ["last name", "nachname", "nom", "apellido", "apellidos", "soyad"],
  email: [
    "email",
    "e mail",
    "email address",
    "e mail adresse",
    "adresse e mail",
    "courriel",
    "correo electronico",
    "correo",
    "e posta",
    "eposta",
  ],
  extra_emails: ["extra emails", "extraemails"],
  phone: [
    "phone",
    "office phone",
    "phone number",
    "telephone",
    "mobile phone",
    "telefon",
    "telefonnummer",
    "tel",
    "numero de telephone",
    "telefono",
  ],
  address_line1: [
    "address line1",
    "address line 1",
    "addressline1",
    "address",
    "street",
    "strasse",
    "adresse",
    "adresse 1",
    "rue",
    "direccion",
    "calle",
    "adres",
  ],
  address_line2: ["address line2", "address line 2", "addressline2", "adresszusatz", "adresse 2"],
  city: ["city", "ort", "stadt", "ville", "ciudad", "poblacion", "sehir", "il"],
  state: [
    "state",
    "province state",
    "state province",
    "province",
    "bundesland",
    "region",
    "provincia",
    "ilce",
  ],
  postal_code: [
    "postal code",
    "postalcode",
    "zip",
    "zipcode",
    "zip code",
    "postcode",
    "plz",
    "postleitzahl",
    "code postal",
    "codigo postal",
    "cp",
    "posta kodu",
  ],
  country: ["country", "land", "pays", "pais", "ulke"],
  tax_id: [
    "tax id",
    "taxid",
    "vat",
    "vat number",
    "tax number",
    "ust idnr",
    "ust id",
    "steuernummer",
    "n tva",
    "numero tva",
    "numero de tva",
    "tva",
    "siret",
    "nif",
    "cif",
    "vergi no",
    "vergi numarasi",
    "vkn",
  ],
  notes: ["notes", "notizen", "bemerkungen", "remarques", "notas", "notlar"],
};

export function suggestCustomerImportMapping(
  headers: string[],
): Record<string, CustomerImportField | FieldColumn> {
  const mapping = suggestMapping(headers, HEADER_ALIASES);
  // Harvest has an office and a mobile phone for each contact. The first one with a number is taken.
  headers.forEach((header, i) => {
    if (normHeader(header) === "mobile phone") mapping[String(i)] ??= "phone";
  });
  return suggestFieldColumns("customer", headers, mapping);
}

/** What belongs to the company. Two rows that differ in it are two customers. */
const COMPANY_FIELDS = [
  "address_line1",
  "address_line2",
  "city",
  "state",
  "postal_code",
  "country",
  "tax_id",
] as const;
/** What belongs to a person there. */
const CONTACT_FIELDS = ["contact_person", "email", "phone"] as const;

type Texts = Partial<
  Record<Exclude<CustomerImportField, "first_name" | "last_name">, string | null>
>;
type Fields = Texts & { custom_fields?: Record<string, FieldValue> };

export interface CustomerImportPlan {
  create: Fields[];
  update: { id: string; row: number; name: string; data: Customer & CustomFieldValues }[];
  /** Customers in Inkvoice the file has nothing to add to. */
  skipped_existing: number;
  errors: { row: number; reason: string }[];
}

const same = (a: string, b: string) => nameKey(a.trim()) === nameKey(b.trim());

/** Whether two records can be one customer: nothing they both say differs. */
function agree(a: Fields, b: Fields, fields: readonly (keyof Texts)[]): boolean {
  return fields.every((f) => !a[f] || !b[f] || same(a[f], b[f]));
}

/** One more contact of a company, or the same customer once more. */
function isSameCustomer(a: Fields, b: Fields): boolean {
  if (!agree(a, b, COMPANY_FIELDS)) return false;
  // Without the name of a contact, another email address is another customer.
  return (!!a.contact_person && !!b.contact_person) || agree(a, b, CONTACT_FIELDS);
}

/** What `more` adds to a customer. Another contact's address becomes an extra one. */
function additions(to: Fields, more: Fields): Fields {
  const out: Fields = {};
  const sameContact = agree(to, more, CONTACT_FIELDS);
  for (const f of [...COMPANY_FIELDS, "notes"] as const) if (!to[f] && more[f]) out[f] = more[f];
  if (sameContact) {
    for (const f of CONTACT_FIELDS) if (!to[f] && more[f]) out[f] = more[f];
  }
  const extras = parseAddressList(to.extra_emails ?? "") ?? [];
  const known = new Set([to.email ?? out.email ?? "", ...extras].map((a) => a.toLowerCase()));
  const others = [
    ...(sameContact || !more.email ? [] : [more.email]),
    ...(parseAddressList(more.extra_emails ?? "") ?? []),
  ].filter((a) => !known.has(a.toLowerCase()));
  if (others.length > 0 && extras.length < MAX_EXTRA_EMAILS) {
    out.extra_emails = [...extras, ...others].slice(0, MAX_EXTRA_EMAILS).join(", ");
  }
  const custom = { ...more.custom_fields, ...to.custom_fields };
  if (Object.keys(custom).length > Object.keys(to.custom_fields ?? {}).length) {
    out.custom_fields = custom;
  }
  return out;
}

function readRow(data: Partial<Record<CustomerImportField, string>>): Fields {
  const { first_name, last_name, ...rest } = data;
  const out: Fields = rest;
  const person = [first_name, last_name].filter(Boolean).join(" ");
  if (!out.name) out.name = person;
  else if (person && !out.contact_person) out.contact_person = person;
  // An address in one cell, over several lines.
  const lines = (out.address_line1 ?? "").split(/\s*\n\s*/).filter(Boolean);
  if (lines.length > 1 && !out.address_line2) {
    out.address_line1 = lines[0];
    out.address_line2 = lines.slice(1).join(", ");
  }
  if (out.country) out.country = countryCode(out.country) ?? out.country;
  return out;
}

const isTextField = (field: string): field is CustomerImportField =>
  (CUSTOMER_IMPORT_FIELDS as readonly string[]).includes(field);

export function planCustomerImport(
  headers: string[],
  rows: string[][],
  mapping: Record<string, CustomerImportField | FieldColumn>,
): CustomerImportPlan {
  const readFields = fieldReader("customer", rows, mapping);
  const plan: CustomerImportPlan = { create: [], update: [], skipped_existing: 0, errors: [] };
  const byName = new Map<string, { row: number; data: Fields }[]>();
  for (const [i, cells] of rows.entries()) {
    const data: Partial<Record<CustomerImportField, string>> = {};
    headers.forEach((_, col) => {
      const field = mapping[String(col)];
      const value = cellAt(cells, col);
      if (!field || !isTextField(field)) return;
      if (value && data[field] === undefined) data[field] = value;
    });
    // Row +2 because the header is row 1 and i starts at 0.
    const fail = (reason: string) => plan.errors.push({ row: i + 2, reason });
    const customer = readRow(data);
    if (!customer.name) {
      fail("Missing required field 'name'");
      continue;
    }
    if (customer.email && !isEmailAddress(customer.email)) {
      fail(`Invalid email: ${customer.email}`);
      continue;
    }
    if (!isAddressList(customer.extra_emails, MAX_EXTRA_EMAILS)) {
      fail(`Invalid extra emails: ${customer.extra_emails}`);
      continue;
    }
    const custom = readFields(cells);
    if ("error" in custom) {
      fail(custom.error);
      continue;
    }
    if (Object.keys(custom.values).length > 0) customer.custom_fields = custom.values;
    const key = nameKey(customer.name);
    const list = byName.get(key) ?? [];
    byName.set(key, list);
    const known = list.find((other) => isSameCustomer(other.data, customer));
    if (known) Object.assign(known.data, additions(known.data, customer));
    else list.push({ row: i + 2, data: customer });
  }

  const existing = new Map<string, (Customer & CustomFieldValues)[]>();
  for (const c of getDb().query("SELECT * FROM customers ORDER BY created_at, rowid").all()) {
    const customer = withCustomFields(c as Customer);
    const key = nameKey(customer.name);
    existing.set(key, [...(existing.get(key) ?? []), customer]);
  }
  for (const [key, list] of byName) {
    for (const { row, data } of list) {
      const found = existing.get(key)?.find((c) => isSameCustomer(c, data));
      if (!found) {
        plan.create.push(data);
        continue;
      }
      const added = additions(found, data);
      if (Object.keys(added).length === 0) plan.skipped_existing++;
      else {
        // The next row is compared with what this one adds, so that a second
        // company of the same name becomes a customer of its own.
        Object.assign(found, added);
        plan.update.push({ id: found.id, row, name: found.name, data: found });
      }
    }
  }
  return plan;
}

export function runCustomerImport(plan: CustomerImportPlan): { created: number; updated: number } {
  return getDb().transaction(() => {
    for (const data of plan.create) createCustomer(data as Partial<Customer>);
    for (const { id, data } of plan.update) updateCustomer(id, data);
    return { created: plan.create.length, updated: plan.update.length };
  })();
}
