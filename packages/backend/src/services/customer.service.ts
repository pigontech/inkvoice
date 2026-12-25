import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { PaginatedResponse } from "../types/common";
import type { CustomFieldValues, FieldValue } from "../types/custom-field";
import type { Customer } from "../types/customer";
import { round2 } from "../utils/currency";
import { todayIso } from "../utils/date";
import { parseAddressList, statementRecipients } from "../utils/email-address";
import {
  customerInvoiceStart,
  dropSharedInvoiceStarts,
  numberSequence,
  renamedInvoiceStart,
} from "../utils/invoice-number";
import { fieldMatches, replaceFields, withCustomFields } from "./custom-fields.service";
import { freeCredit } from "./customer-account";
import { MONEY_KEPT, OPEN_AMOUNT } from "./open-amount";
import { getTagsForItem, getTagsForItems, removeItemTags, setItemTags } from "./tag.service";

/** SQL for whether a document `i` is an invoice, not a credit note. */
const IS_INVOICE = "(COALESCE(i.type, 'invoice') = 'invoice')";

interface CustomerListParams {
  search?: string;
  page: number;
  limit: number;
  /** Comma-separated tag names; matches customers carrying ANY of them. */
  tags?: string;
  /** ISO timestamp; returns only rows changed at/after it (integration polling). */
  updated_since?: string;
}

export function listCustomers(
  params: CustomerListParams,
): PaginatedResponse<
  Customer &
    CustomFieldValues & { invoice_count: number; credit_note_count: number; tags: string[] }
> {
  const db = getDb();
  const { search, page, limit, tags, updated_since } = params;
  const offset = (page - 1) * limit;

  // Bare column names so the same clause works in both the items query and the
  // aliased count query below (both use alias c).
  const conditions: string[] = [];
  const queryParams: (string | number)[] = [];

  if (search) {
    conditions.push(
      `(name LIKE ? OR email LIKE ? OR extra_emails LIKE ? OR contact_person LIKE ?
        OR ${fieldMatches("c.custom_values")})`,
    );
    queryParams.push(...Array(5).fill(`%${search}%`));
  }
  if (updated_since) {
    conditions.push("updated_at >= ?");
    queryParams.push(updated_since);
  }
  if (tags) {
    const names = tags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length > 0) {
      conditions.push(
        `EXISTS (
           SELECT 1 FROM item_tags it
           JOIN tags tg ON tg.id = it.tag_id
           WHERE it.item_type = 'customer' AND it.item_id = c.id
             AND LOWER(tg.name) IN (${names.map(() => "?").join(",")})
         )`,
      );
      queryParams.push(...names.map((n) => n.toLowerCase()));
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRow = db
    .query(`SELECT COUNT(*) as count FROM customers c ${where}`)
    .get(...queryParams) as { count: number };
  const items = db
    .query(
      `SELECT c.*, COALESCE(ic.invoices, 0) AS invoice_count,
            COALESCE(ic.credit_notes, 0) AS credit_note_count
     FROM customers c
     LEFT JOIN (SELECT customer_id, SUM(${IS_INVOICE}) AS invoices, SUM(NOT ${IS_INVOICE}) AS credit_notes
                FROM invoices i WHERE deleted_at IS NULL GROUP BY customer_id) ic ON ic.customer_id = c.id
     ${where} ORDER BY c.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...queryParams, limit, offset) as (Customer & {
    invoice_count: number;
    credit_note_count: number;
  })[];

  const tagsMap = getTagsForItems(
    items.map((i) => i.id),
    "customer",
  );
  const taggedItems = items.map((item) => ({
    ...withCustomFields(item),
    tags: tagsMap.get(item.id) ?? [],
  }));

  return {
    items: taggedItems,
    total: countRow.count,
    page,
    limit,
    totalPages: Math.ceil(countRow.count / limit),
  };
}

/** How many customers there are, with no filter applied: the size of the whole list. */
export function countCustomers(): { total: number } {
  const db = getDb();
  const all = db.query("SELECT COUNT(*) as count FROM customers").get() as { count: number };
  return { total: all.count };
}

export function listCustomersForExport(params: {
  search?: string;
  tags?: string;
}): (Customer & CustomFieldValues)[] {
  const db = getDb();
  const conditions: string[] = [];
  const queryParams: (string | number)[] = [];

  if (params.search) {
    conditions.push(
      `(name LIKE ? OR email LIKE ? OR extra_emails LIKE ? OR contact_person LIKE ?
        OR ${fieldMatches("c.custom_values")})`,
    );
    const like = `%${params.search}%`;
    queryParams.push(like, like, like, like, like);
  }
  if (params.tags) {
    const names = params.tags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length > 0) {
      conditions.push(
        `EXISTS (
           SELECT 1 FROM item_tags it
           JOIN tags tg ON tg.id = it.tag_id
           WHERE it.item_type = 'customer' AND it.item_id = c.id
             AND LOWER(tg.name) IN (${names.map(() => "?").join(",")})
         )`,
      );
      queryParams.push(...names.map((n) => n.toLowerCase()));
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const rows = db
    .query(`SELECT * FROM customers c ${where} ORDER BY c.created_at DESC`)
    .all(...queryParams) as Customer[];
  return rows.map(withCustomFields);
}

export function getCustomer(id: string):
  | (Customer &
      CustomFieldValues & {
        invoice_count: number;
        credit_note_count: number;
        total_revenue: number;
        last_invoice_date: string | null;
        /** What is still open on the customer's invoices, in the base currency. */
        outstanding: number;
        /** What the customer has beyond what the invoices needed, in the base currency. */
        available_credit: number;
        portal_token: string | null;
        /** Where statements go: the picked addresses, or the main one. */
        statement_recipients: string[];
        tags: string[];
      })
  | null {
  const db = getDb();
  const customer = db.query("SELECT * FROM customers WHERE id = ?").get(id) as Customer | null;
  if (!customer) return null;

  // Trashed invoices don't count. Revenue is the money that came in less
  // what was paid back, in the base currency, as in the Revenue by customer report.
  const stats = db
    .query(`
    SELECT COALESCE(SUM(${IS_INVOICE}), 0) as invoice_count,
           COALESCE(SUM(NOT ${IS_INVOICE}), 0) as credit_note_count,
           COALESCE(SUM(${MONEY_KEPT} * COALESCE(exchange_rate, 1)), 0) as total_revenue,
           MAX(IIF(${IS_INVOICE}, issue_date, NULL)) as last_invoice_date,
           COALESCE(SUM(CASE WHEN status IN ('sent', 'partially_paid', 'overdue')
                             THEN ${OPEN_AMOUNT} * COALESCE(exchange_rate, 1) END), 0) as outstanding
    FROM invoices i WHERE customer_id = ? AND deleted_at IS NULL
  `)
    .get(id) as {
    invoice_count: number;
    credit_note_count: number;
    total_revenue: number;
    last_invoice_date: string | null;
    outstanding: number;
  };

  const portal = db.query("SELECT token FROM portal_tokens WHERE customer_id = ?").get(id) as {
    token: string;
  } | null;

  return {
    ...withCustomFields(customer),
    ...stats,
    tags: getTagsForItem(id, "customer"),
    available_credit: round2(freeCredit(id, todayIso())),
    portal_token: portal?.token ?? null,
    statement_recipients: statementRecipients(customer),
  };
}

type CustomerInput = Partial<Omit<Customer, "invoice_number_start">> & {
  tags?: string[];
  /** Values of custom fields by key, checked already. Left out on an update, they stay. */
  custom_fields?: Record<string, FieldValue>;
  /** The sequence their next invoice takes; null goes back to the usual one. */
  invoice_number_next?: number | null;
};

/** The extra addresses to store: no repeats, not the main one, null when none are left. */
function extraEmails(value: string | null | undefined, main: string | undefined | null) {
  const list = parseAddressList(value ?? "") ?? [];
  return list.filter((a) => a.toLowerCase() !== main?.toLowerCase()).join(", ") || null;
}

/** The invoice start to store: a new one, or the stored one under the customer's new name. */
function invoiceNumberStart(
  data: CustomerInput,
  existing?: Pick<Customer, "name" | "invoice_number_start">,
): string | null {
  const next = data.invoice_number_next;
  if (next === null) return null;
  const stored = existing?.invoice_number_start
    ? renamedInvoiceStart(existing.invoice_number_start, existing.name, data.name!)
    : null;
  // The sequence they are at anyway is no start of their own.
  if (
    next === undefined ||
    next === numberSequence("invoice", undefined, undefined, data.name).next
  )
    return stored;
  return customerInvoiceStart(data.name!, next);
}

export function createCustomer(
  data: CustomerInput,
): Customer & CustomFieldValues & { tags: string[] } {
  const db = getDb();
  const numberStart = invoiceNumberStart(data);
  const id = crypto.randomBytes(16).toString("hex");

  db.run(
    `INSERT INTO customers (id, name, contact_person, email, extra_emails, phone, address_line1, address_line2, city, state, postal_code, country, tax_id, tax_number, einvoice_format, leitweg_id, einvoice_receiver_id, einvoice_receiver_scheme, siren, siret, notes, language, default_template_id, currency, statement_auto, statement_to, invoice_number_start)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.name!,
      data.contact_person || null,
      data.email || null,
      extraEmails(data.extra_emails, data.email),
      data.phone || null,
      data.address_line1 || null,
      data.address_line2 || null,
      data.city || null,
      data.state || null,
      data.postal_code || null,
      data.country || null,
      data.tax_id || null,
      data.tax_number || null,
      data.einvoice_format || null,
      data.leitweg_id?.trim() || null,
      data.einvoice_receiver_id || null,
      data.einvoice_receiver_scheme || null,
      data.siren || null,
      data.siret || null,
      data.notes || null,
      data.language || null,
      data.default_template_id || null,
      data.currency || null,
      data.statement_auto ?? 1,
      data.statement_to || null,
      numberStart,
    ],
  );

  if (data.invoice_number_next && numberStart) dropSharedInvoiceStarts(data.name!, id);
  if (data.tags) setItemTags(id, "customer", data.tags);
  replaceFields("customers", id, data.custom_fields);

  return {
    ...withCustomFields(db.query("SELECT * FROM customers WHERE id = ?").get(id) as Customer),
    tags: getTagsForItem(id, "customer"),
  };
}

export function updateCustomer(
  id: string,
  data: CustomerInput,
): (Customer & CustomFieldValues & { tags: string[] }) | null {
  const db = getDb();
  const existing = db
    .query(
      "SELECT id, name, contact_person, extra_emails, statement_auto, statement_to, invoice_number_start FROM customers WHERE id = ?",
    )
    .get(id) as Pick<
    Customer,
    | "id"
    | "name"
    | "contact_person"
    | "extra_emails"
    | "statement_auto"
    | "statement_to"
    | "invoice_number_start"
  > | null;
  if (!existing) return null;

  // A client that does not send contact_person, extra_emails, statement_auto or
  // statement_to (a mobile app from before the fields) keeps the stored ones;
  // an empty string clears the texts.
  const contactPerson =
    data.contact_person === undefined ? existing.contact_person : data.contact_person || null;
  const extras = data.extra_emails === undefined ? existing.extra_emails : data.extra_emails;
  const numberStart = invoiceNumberStart(data, existing);
  const statementTo =
    data.statement_to === undefined ? existing.statement_to : data.statement_to || null;

  db.run(
    `UPDATE customers SET name = ?, contact_person = ?, email = ?, extra_emails = ?, phone = ?, address_line1 = ?, address_line2 = ?,
     city = ?, state = ?, postal_code = ?, country = ?, tax_id = ?, tax_number = ?,
     einvoice_format = ?, leitweg_id = ?, einvoice_receiver_id = ?, einvoice_receiver_scheme = ?,
     siren = ?, siret = ?, notes = ?, language = ?, default_template_id = ?, currency = ?,
     statement_auto = ?, statement_to = ?, invoice_number_start = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [
      data.name!,
      contactPerson,
      data.email || null,
      extraEmails(extras, data.email),
      data.phone || null,
      data.address_line1 || null,
      data.address_line2 || null,
      data.city || null,
      data.state || null,
      data.postal_code || null,
      data.country || null,
      data.tax_id || null,
      data.tax_number || null,
      data.einvoice_format || null,
      data.leitweg_id?.trim() || null,
      data.einvoice_receiver_id || null,
      data.einvoice_receiver_scheme || null,
      data.siren || null,
      data.siret || null,
      data.notes || null,
      data.language || null,
      data.default_template_id || null,
      data.currency || null,
      data.statement_auto ?? existing.statement_auto,
      statementTo,
      numberStart,
      id,
    ],
  );

  if (data.invoice_number_next && numberStart) dropSharedInvoiceStarts(data.name!, id);
  if (data.tags) setItemTags(id, "customer", data.tags);
  replaceFields("customers", id, data.custom_fields);

  return {
    ...withCustomFields(db.query("SELECT * FROM customers WHERE id = ?").get(id) as Customer),
    tags: getTagsForItem(id, "customer"),
  };
}

/** What still needs a customer, so that the app can say it in its own language. */
export type CustomerUse = "invoices" | "trash" | "quotes" | "recurring";

export function deleteCustomer(id: string): { success: boolean; error?: string; by?: CustomerUse } {
  const db = getDb();
  const has = (sql: string) => db.query(sql).get(id) != null;
  const usedBy = (by: CustomerUse, error: string) => ({ success: false, error, by });
  if (has("SELECT 1 FROM invoices WHERE customer_id = ? AND deleted_at IS NULL")) {
    return usedBy("invoices", "Cannot delete customer with existing invoices");
  }
  if (has("SELECT 1 FROM invoices WHERE customer_id = ?")) {
    return usedBy(
      "trash",
      "Cannot delete customer with invoices in the trash. Delete them permanently first.",
    );
  }
  if (has("SELECT 1 FROM quotes WHERE customer_id = ? AND deleted_at IS NULL")) {
    return usedBy("quotes", "Cannot delete customer with existing quotes");
  }
  if (has("SELECT 1 FROM recurring_invoices WHERE customer_id = ?")) {
    return usedBy("recurring", "Cannot delete customer with recurring invoices");
  }

  db.transaction(() => {
    // Deleted quotes have no way back, so they go with the customer.
    const deletedQuotes = db.query("SELECT id FROM quotes WHERE customer_id = ?").all(id) as {
      id: string;
    }[];
    for (const quote of deletedQuotes) removeItemTags(quote.id, "quote");
    db.run("DELETE FROM quotes WHERE customer_id = ?", [id]);
    // Expenses and received e-invoices only lose their link to the customer.
    db.run(
      "UPDATE expenses SET customer_id = NULL, updated_at = datetime('now') WHERE customer_id = ?",
      [id],
    );
    // So do the schedules of expenses, which can't bill nobody.
    db.run(
      `UPDATE recurring_expenses SET customer_id = NULL, is_billable = 0,
         updated_at = datetime('now') WHERE customer_id = ?`,
      [id],
    );
    db.run("UPDATE einvoice_inbox SET customer_id = NULL WHERE customer_id = ?", [id]);
    db.run("DELETE FROM customers WHERE id = ?", [id]);
    removeItemTags(id, "customer");
  })();
  return { success: true };
}

/**
 * Enable client portal access for a customer. Generates a fresh token if one
 * doesn't exist, sets `portal_enabled = 1`, and returns the token. Idempotent —
 * calling twice keeps the same token.
 */
export function enableCustomerPortal(id: string): { token: string } | null {
  const db = getDb();
  const existing = db.query("SELECT id FROM customers WHERE id = ?").get(id);
  if (!existing) return null;

  db.run("UPDATE customers SET portal_enabled = 1, updated_at = datetime('now') WHERE id = ?", [
    id,
  ]);

  const existingToken = db
    .query("SELECT token FROM portal_tokens WHERE customer_id = ?")
    .get(id) as { token: string } | null;
  if (existingToken) return { token: existingToken.token };

  const token = crypto.randomBytes(24).toString("hex");
  db.run("INSERT INTO portal_tokens (id, customer_id, token) VALUES (?, ?, ?)", [
    crypto.randomBytes(16).toString("hex"),
    id,
    token,
  ]);
  return { token };
}

/**
 * Disable portal access. Flips the flag and rotates the token by deleting it,
 * so re-enabling later issues a fresh URL (existing bookmarks become invalid).
 */
export function disableCustomerPortal(id: string): boolean {
  const db = getDb();
  const existing = db.query("SELECT id FROM customers WHERE id = ?").get(id);
  if (!existing) return false;
  db.run("UPDATE customers SET portal_enabled = 0, updated_at = datetime('now') WHERE id = ?", [
    id,
  ]);
  db.run("DELETE FROM portal_tokens WHERE customer_id = ?", [id]);
  return true;
}

/** The token of a customer's portal link, or null when the portal is off or the link has expired. */
export function customerPortalToken(id: string): string | null {
  const row = getDb()
    .query(
      `SELECT t.token FROM portal_tokens t JOIN customers c ON c.id = t.customer_id
       WHERE t.customer_id = ? AND c.portal_enabled = 1
         AND (t.expires_at IS NULL OR t.expires_at > datetime('now'))`,
    )
    .get(id) as { token: string } | null;
  return row?.token ?? null;
}
