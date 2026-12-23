import type { InvoiceWithItems } from "../types/invoice";
import { moveWithIssueDate } from "../utils/date";

// A merged draft takes the place of the drafts it is made of: it keeps what
// they agree on.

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
    notes: [...new Set(notes)].join("\n\n") || null,
    tags: drafts.flatMap((d) => d.tags),
  };
}
