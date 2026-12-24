import { getDb } from "../database/connection";
import type { InvoiceWithItems } from "../types/invoice";
import { moveWithIssueDate } from "../utils/date";

// A merged draft takes the place of the drafts it is made of: it keeps what
// they agree on, and what was billed on them is billed on it. The records of
// that work (an expense, a quote) keep pointing at the draft they were billed
// on, so that restoring the draft puts everything back. Only when the draft is
// deleted for good do they move on. For tracked time, triggers do the same (see
// the time tracker's migrations).

/** The value every draft has, or null when they differ. */
function same<T>(values: T[]): T | null {
  return values.every((value) => value === values[0]) ? values[0] : null;
}

/** From the first day somebody worked to the last, when every draft says when that was. */
function serviceDates(drafts: InvoiceWithItems[]) {
  const days = drafts.map((d) =>
    [d.service_date, d.service_period_start, d.service_period_end].filter((day) => day !== null),
  );
  const none = { service_date: null, service_period_start: null, service_period_end: null };
  if (days.some((own) => own.length === 0)) return none;
  const sorted = days.flat().sort();
  const [first, last] = [sorted[0], sorted[sorted.length - 1]];
  return first === last
    ? { ...none, service_date: first }
    : { ...none, service_period_start: first, service_period_end: last };
}

/** What an invoice merged from these drafts and dated `today` starts with. */
export function keptFromDrafts(drafts: InvoiceWithItems[], today: string) {
  const cashDiscount = (d: InvoiceWithItems) => ({
    cash_discount_type: d.cash_discount_type,
    cash_discount_value: d.cash_discount_value,
    cash_discount_days: d.cash_discount_days,
  });
  const sameCashDiscount = same(drafts.map((d) => JSON.stringify(cashDiscount(d)))) !== null;
  const percent = same(
    drafts.map((d) => (d.discount_type === "percentage" ? d.discount_value : null)),
  );
  // Up to 0.7.1 merging wrote a note of its own, with the placeholder numbers.
  const notes = drafts
    .map((d) => d.notes?.replace(/^Consolidated from DRAFT-.*$/m, "").trim())
    .filter((text) => !!text);
  return {
    // Without a language of its own the merged draft speaks the customer's.
    locale: same(drafts.map((d) => d.locale)),
    payment_terms: same(drafts.map((d) => d.payment_terms)),
    template_id: same(drafts.map((d) => d.template_id)),
    // As many days to pay as before, counted from today.
    due_date: same(
      drafts.map((d) => d.due_date && moveWithIssueDate(d.due_date, d.issue_date, today)),
    ),
    ...serviceDates(drafts),
    ...(sameCashDiscount
      ? cashDiscount(drafts[0])
      : { cash_discount_type: null, cash_discount_value: 0, cash_discount_days: 0 }),
    discount_type: percent ? "percentage" : null,
    discount_value: percent ?? 0,
    prices_include_tax: drafts.every((d) => d.prices_include_tax) ? 1 : 0,
    operation_kind: same(drafts.map((d) => d.operation_kind)),
    notes: [...new Set(notes)].join("\n\n") || null,
    tags: drafts.flatMap((d) => d.tags),
    custom_fields: Object.fromEntries(
      Object.entries(drafts[0].custom_fields).filter(
        ([key, value]) => same([value, ...drafts.map((d) => d.custom_fields[key])]) !== null,
      ),
    ),
  };
}

export interface CurrentInvoice {
  id: string;
  invoice_number: string;
  status: string;
  deleted_at: string | null;
}

/**
 * Where the work billed on each of these invoices is billed now: on the invoice
 * itself, or on the one it was merged into, over every level. An invoice in the
 * trash only counts when there is no other.
 */
export function currentInvoices(ids: (string | null)[]): Map<string, CurrentInvoice> {
  const rows = getDb()
    .query(
      `WITH RECURSIVE merged(origin, id, depth) AS (
         SELECT value, value, 0 FROM json_each(?)
         UNION
         SELECT merged.origin, g.consolidated_invoice_id, merged.depth + 1 FROM merged
         JOIN invoice_group_members m ON m.invoice_id = merged.id
         JOIN invoice_groups g ON g.id = m.group_id
       )
       SELECT merged.origin, i.id, i.invoice_number, i.status, i.deleted_at
       FROM merged JOIN invoices i ON i.id = merged.id
       ORDER BY i.deleted_at IS NULL, merged.depth, i.rowid`,
    )
    .all(JSON.stringify([...new Set(ids)])) as (CurrentInvoice & { origin: string })[];
  // Of several rows for an invoice the last one stays: the best.
  return new Map(rows.map(({ origin, ...invoice }) => [origin, invoice]));
}

/** The rows with the invoice in `field` replaced by the one the work is billed on now. */
export function onCurrentInvoice<K extends string, T extends Record<K, string | null>>(
  rows: T[],
  field: K,
): T[] {
  const current = currentInvoices(rows.map((row) => row[field]));
  return rows.map((row) => ({ ...row, [field]: current.get(row[field] ?? "")?.id ?? row[field] }));
}

/** The invoice this one was merged into, unless that is in the trash. */
export function mergedInto(id: string): { id: string; invoice_number: string } | null {
  const current = currentInvoices([id]).get(id);
  if (!current || current.id === id || current.deleted_at) return null;
  return { id: current.id, invoice_number: current.invoice_number };
}

/**
 * Before an invoice is deleted for good: what was billed on it moves to the
 * invoice it was merged into, and the drafts it was made of take its place there.
 */
export function handOverToMerged(id: string): void {
  const db = getDb();
  const groups = db
    .query(
      `SELECT g.id, g.consolidated_invoice_id AS invoice_id FROM invoice_group_members m
       JOIN invoice_groups g ON g.id = m.group_id
       JOIN invoices i ON i.id = g.consolidated_invoice_id
       WHERE m.invoice_id = ? ORDER BY i.deleted_at IS NOT NULL, i.rowid DESC`,
    )
    .all(id) as { id: string; invoice_id: string }[];
  if (groups.length === 0) return;

  const target = groups[0].invoice_id;
  db.run(
    "UPDATE expenses SET billed_invoice_id = ?, updated_at = datetime('now') WHERE billed_invoice_id = ?",
    [target, id],
  );
  db.run(
    "UPDATE quotes SET converted_invoice_id = ?, updated_at = datetime('now') WHERE converted_invoice_id = ?",
    [target, id],
  );
  db.run("UPDATE quote_instalments SET invoice_id = ? WHERE invoice_id = ?", [target, id]);

  const members = (where: string, value: string) =>
    (
      db
        .query(
          `SELECT m.invoice_id FROM invoice_group_members m
           JOIN invoice_groups g ON g.id = m.group_id WHERE ${where} = ? ORDER BY m.rowid`,
        )
        .all(value) as { invoice_id: string }[]
    ).map((m) => m.invoice_id);
  const drafts = members("g.consolidated_invoice_id", id);
  if (drafts.length === 0) return;
  for (const group of groups) {
    // The rows keep the order of the merge. This invoice's own goes with it.
    const order = members("g.id", group.id).flatMap((m) => (m === id ? [id, ...drafts] : [m]));
    db.run("DELETE FROM invoice_group_members WHERE group_id = ?", [group.id]);
    for (const member of new Set(order)) {
      db.run("INSERT INTO invoice_group_members (group_id, invoice_id) VALUES (?, ?)", [
        group.id,
        member,
      ]);
    }
  }
}
