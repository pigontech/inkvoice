// Short-lived snapshot of an in-progress *new* invoice, quote or pro forma, used to
// survive a detour to the customer-create page ("Add customer" from the form)
// without losing the line items the user already typed. Saved drafts
// autosave, so only unsaved ones need this. Mirrors lib/highlight-row.ts:
// sessionStorage, one-shot consume, TTL guard.
const STORAGE_KEYS = {
  invoice: "inkvoice-invoice-draft",
  quote: "inkvoice-quote-draft",
  proforma: "inkvoice-proforma-draft",
} as const;

export type DraftKind = keyof typeof STORAGE_KEYS;

interface InvoiceDraft {
  form: unknown;
  items: unknown;
  /** The form as it was before anybody typed, to tell on the way back that something was. */
  start: unknown;
  expiresAt: number;
}

export function saveInvoiceDraft(
  form: unknown,
  items: unknown,
  start: unknown,
  ttlMs = 10 * 60 * 1000,
  kind: DraftKind = "invoice",
): void {
  try {
    const payload: InvoiceDraft = { form, items, start, expiresAt: Date.now() + ttlMs };
    sessionStorage.setItem(STORAGE_KEYS[kind], JSON.stringify(payload));
  } catch {
    // storage unavailable (private mode / quota) — drafting is best-effort
  }
}

export function consumeInvoiceDraft(
  kind: DraftKind = "invoice",
): { form: unknown; items: unknown; start: unknown } | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEYS[kind]);
    if (!raw) return null;
    sessionStorage.removeItem(STORAGE_KEYS[kind]);
    const parsed = JSON.parse(raw) as InvoiceDraft;
    if (Date.now() > parsed.expiresAt) return null;
    return { form: parsed.form, items: parsed.items, start: parsed.start };
  } catch {
    return null;
  }
}
