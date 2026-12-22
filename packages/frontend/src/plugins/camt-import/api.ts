// Typed client for the CAMT.053 import plugin API (/api/v1/plugins/camt-import).

import { pluginFetch } from "../api";

const BASE = "/plugins/camt-import";

export type ImportRowStatus =
  | "paid"
  | "duplicate"
  | "no_invoice"
  | "ambiguous"
  | "amount_mismatch"
  | "currency_mismatch"
  | "invalid";

export interface ImportRow {
  status: ImportRowStatus;
  reference: string | null;
  amount: number | null;
  currency: string | null;
  date: string | null;
  invoice_number: string | null;
  /** What the named invoice has left open, when the amount differs from it. */
  open_amount: number | null;
}

export interface ImportResult {
  rows: ImportRow[];
  paid: number;
}

export const camtApi = {
  importStatement: (file: File, sendConfirmation?: boolean) => {
    const form = new FormData();
    form.append("file", file);
    if (sendConfirmation !== undefined) form.append("send_confirmation", String(sendConfirmation));
    return pluginFetch<{ data: ImportResult }>(`${BASE}/import`, {
      method: "POST",
      body: form,
    }).then((r) => r.data);
  },
};
