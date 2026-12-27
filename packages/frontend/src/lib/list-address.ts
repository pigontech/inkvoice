import { isQuoteKind, type QuoteKind } from "@/lib/quote-kind";

/** What the address of a list says about it: the page, the search and the filters. */
export interface ListAddress {
  page: number;
  search: string;
  tags: string[];
  /** Quotes only. */
  kind: QuoteKind | null;
  from?: string;
  to?: string;
  /** Invoices only. */
  customer: { id: string; name: string | null } | null;
  disputed: boolean;
  sort: { key: string; direction: "asc" | "desc" } | null;
}

// The invoice API rejects any other sort column.
const invoiceSorts = new Set([
  "invoice_number",
  "customer_name",
  "issue_date",
  "due_date",
  "total",
  "status",
]);

const readPage = (value: string | null) => (/^[1-9]\d{0,6}$/.test(value ?? "") ? Number(value) : 1);

function readDay(value: string | null): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const day = new Date(`${value}T00:00:00Z`);
  // A day that doesn't exist is no date, or another one.
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value) ? value : undefined;
}

/** Reads the address of a list. What makes no sense counts as left out. */
export function readListAddress(query: string): ListAddress {
  const params = new URLSearchParams(query);
  const kind = params.get("kind");
  const customerId = params.get("customer_id");
  const key = params.get("sort");
  const direction = params.get("order");
  return {
    page: readPage(params.get("page")),
    search: params.get("search") ?? "",
    tags: (params.get("tags") ?? "").split(",").filter(Boolean),
    kind: isQuoteKind(kind) ? kind : null,
    from: readDay(params.get("from")),
    to: readDay(params.get("to")),
    customer: customerId ? { id: customerId, name: params.get("customer_name") } : null,
    disputed: params.get("disputed") === "true",
    sort:
      key && invoiceSorts.has(key) && (direction === "asc" || direction === "desc")
        ? { key, direction }
        : null,
  };
}

/**
 * The address after a change, without the "?". Any change but one of the page
 * goes back to page 1. Only what differs from the plain list is written, and
 * parameters of others stay.
 */
export function changeListAddress(query: string, change: Partial<ListAddress>): string {
  const next = { ...readListAddress(query), page: 1, ...change };
  const params = new URLSearchParams(query);
  const write = (name: string, value: string | null | undefined) =>
    value ? params.set(name, value) : params.delete(name);
  write("page", next.page > 1 ? String(next.page) : null);
  write("search", next.search);
  write("tags", next.tags.join(","));
  write("kind", next.kind);
  write("from", next.from);
  write("to", next.to);
  write("customer_id", next.customer?.id);
  write("customer_name", next.customer?.name);
  write("disputed", next.disputed ? "true" : null);
  write("sort", next.sort?.key);
  write("order", next.sort?.direction);
  return params.toString();
}

const storageKey = (list: string) => `inkvoice-last-list:${list}`;

/**
 * Keeps how a list was left, for a Back button of a page opened from it. A list
 * whose path changes, say with a category, passes the path it was left on.
 */
export function rememberList(list: string, query: string, path = list): void {
  try {
    sessionStorage.setItem(storageKey(list), query ? `${path}?${query}` : path);
  } catch {
    // Without it, Back shows the plain list.
  }
}

/** The address of a list as it was left in this tab. */
export function listPath(list: string): string {
  try {
    return sessionStorage.getItem(storageKey(list)) ?? list;
  } catch {
    return list;
  }
}
