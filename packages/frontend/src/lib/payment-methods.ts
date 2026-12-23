/** How a payment can have come in, each with its name in the app's texts. */
const PAYMENT_METHODS = {
  bank_transfer: "record_payment.method_bank",
  cash: "record_payment.method_cash",
  card: "record_payment.method_card",
  check: "record_payment.method_check",
  credit: "record_payment.method_credit",
  other: "record_payment.method_other",
} as const;

type PaymentMethod = keyof typeof PAYMENT_METHODS;

type Settings = Record<string, string>;

const hasCountry = (settings: Settings) => /^[A-Z]{2}$/i.test(settings.company_country ?? "");

/**
 * The text that says why a business can't record cash, or null when it can. In
 * Germany, software that records cash needs a certified security device (TSE),
 * and Inkvoice can't connect one. Without a country, a German region or VAT ID
 * counts. Mirrors the server's utils/payment-methods.ts.
 */
function whyNoCash(settings: Settings, refund?: boolean): string | null {
  if (settings.company_country?.toUpperCase() === "DE") {
    return refund ? "refund.no_cash" : "record_payment.no_cash";
  }
  const german = settings.locale === "de-DE" || /^DE\s*\d/i.test(settings.company_tax_id ?? "");
  return german && !hasCountry(settings) ? "record_payment.cash_needs_country" : null;
}

/** The methods a business can choose from, each with its text key. A refund may leave it open. */
export function paymentMethods(
  settings: Settings,
  refund?: boolean,
): [PaymentMethod | "", string][] {
  const methods = (Object.entries(PAYMENT_METHODS) as [PaymentMethod, string][]).filter(
    ([method]) => method !== "cash" || !whyNoCash(settings),
  );
  return refund ? [...methods, ["", "refund.method_none"]] : methods;
}

/** What to say below the chosen method: why cash is missing, or who must not use it. */
export function cashNote(settings: Settings, method: string, refund?: boolean): string | null {
  const refused = whyNoCash(settings, refund);
  if (refused || method !== "cash" || hasCountry(settings)) return refused;
  return "record_payment.cash_without_country";
}

/** The text key of a stored method, null for one that is not on the list. */
export function paymentMethodName(method: string | null | undefined): string | null {
  return PAYMENT_METHODS[method as PaymentMethod] ?? null;
}
