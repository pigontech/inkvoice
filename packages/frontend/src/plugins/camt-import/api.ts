// Typed client for the bank statements plugin API (/api/v1/plugins/camt-import).

import { pluginFetch } from "../api";

const BASE = "/plugins/camt-import";

// Best first: also the order in which they are offered.
export const COLUMN_ROLES = [
  "date",
  "amount",
  "in",
  "out",
  "sign",
  "text",
  "name",
  "name_out",
  "account",
  "currency",
] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];

export const ENCODINGS = ["utf-8", "windows-1252", "windows-1254", "utf-16le"] as const;
export const SEPARATORS = [";", ",", "\t", "|"] as const;

/** How a CSV is read. */
export interface CsvLayout {
  encoding: (typeof ENCODINGS)[number];
  separator: string;
  header: boolean;
  columns: Record<string, ColumnRole>;
  decimal: "." | "," | null;
  date_order: "dmy" | "mdy" | null;
  currency: string | null;
}

export interface FileLook {
  format: "camt" | "ofx" | "csv";
  csv: {
    layout: CsvLayout;
    /** What the file doesn't tell, so that somebody has to. */
    questions: ("columns" | "date_order" | "decimal" | "currency")[];
    columns: { index: number; name: string | null; samples: string[] }[];
    /** Whether a file with the same header row was read like this before. */
    remembered: boolean;
    sample: {
      lines: {
        date: string;
        amount: number;
        currency: string;
        name: string | null;
        refs: string[];
      }[];
      total: number;
      unreadable: { position: number; problem: string }[];
    };
  } | null;
}

export interface ImportRow {
  status:
    | "paid"
    | "duplicate"
    | "no_invoice"
    | "ambiguous"
    | "amount_mismatch"
    | "currency_mismatch"
    | "invalid";
  position: number;
}

export interface ImportResult {
  rows: ImportRow[];
  paid: number;
  added: number;
  pending: number;
  outgoing: number;
  known_outgoing: number;
}

export type TransactionState = "open" | "booked" | "ignored";

export interface InvoiceChoice {
  id: string;
  invoice_number: string;
  customer_id: string;
  customer_name: string | null;
  due_date: string | null;
  currency: string;
  balance: number;
}

export interface BankTransaction {
  id: string;
  date: string;
  /** Above 0 for money that came in. */
  amount: number;
  currency: string;
  name: string | null;
  account: string | null;
  texts: string[];
  state: TransactionState;
  invoices: { id: string; invoice_number: string; amount: number }[];
  expense: { id: string; label: string | null } | null;
  suggestion: {
    reason: "number" | "customer" | "amount";
    invoices: (InvoiceChoice & { amount: number })[];
  } | null;
  /** What may be the same money, entered by hand around the same day. */
  entered: { kind: "payment" | "expense"; id: string; label: string | null; date: string } | null;
}

export interface TransactionList {
  items: BankTransaction[];
  total: number;
  totalPages: number;
  open: { in: number; out: number };
}

export interface BankFile {
  id: string;
  name: string;
  account: string | null;
  created_at: string;
  bookings: number;
  from: string;
  to: string;
}

const get = <T>(path: string, params: Record<string, string | undefined> = {}) => {
  const given = Object.entries(params).filter((entry): entry is [string, string] => !!entry[1]);
  return pluginFetch<{ data: T }>(`${BASE}${path}?${new URLSearchParams(given)}`).then(
    (r) => r.data,
  );
};

const post = (path: string, body: unknown = {}) =>
  pluginFetch(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body) });

function upload<T>(path: string, file: File, fields: Record<string, string | undefined>) {
  const form = new FormData();
  form.append("file", file);
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) form.append(name, value);
  }
  return pluginFetch<{ data: T }>(`${BASE}${path}`, { method: "POST", body: form }).then(
    (r) => r.data,
  );
}

/** A layout for the server, without what is still a question. */
const layoutField = (layout: Partial<CsvLayout> | undefined) =>
  layout && JSON.stringify(layout, (_key, value) => value ?? undefined);

export const bankApi = {
  preview: (file: File, layout?: Partial<CsvLayout>) =>
    upload<FileLook>("/preview", file, { layout: layoutField(layout) }),
  importFile: (
    file: File,
    options: { layout?: CsvLayout; outgoing: boolean; sendConfirmation?: boolean },
  ) =>
    upload<ImportResult>("/import", file, {
      layout: layoutField(options.layout),
      outgoing: String(options.outgoing),
      send_confirmation: options.sendConfirmation?.toString(),
    }),
  files: () => get<BankFile[]>("/files"),
  deleteFile: (id: string) => pluginFetch(`${BASE}/files/${id}`, { method: "DELETE" }),
  transactions: (filter: {
    state: TransactionState;
    direction?: "in" | "out";
    file_id?: string;
    page: number;
  }) => get<TransactionList>("/transactions", { ...filter, page: String(filter.page) }),
  searchInvoices: (currency: string, search: string) =>
    get<InvoiceChoice[]>("/invoices", { currency, search }),
  book: (
    id: string,
    allocations: { invoice_id: string; amount: number }[],
    send_confirmation?: boolean,
  ) => post(`/transactions/${id}/book`, { allocations, send_confirmation }),
  link: (id: string, to: { payment_id: string } | { expense_id: string }) =>
    post(`/transactions/${id}/link`, to),
  ignore: (id: string) => post(`/transactions/${id}/ignore`),
  reopen: (id: string) => post(`/transactions/${id}/reopen`),
};
