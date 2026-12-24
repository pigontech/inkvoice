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

/** The methods to choose from, each with its text key. */
export function paymentMethods(): [PaymentMethod, string][] {
  return Object.entries(PAYMENT_METHODS) as [PaymentMethod, string][];
}

/** The text key of a stored method, null for one that is not on the list. */
export function paymentMethodName(method: string | null | undefined): string | null {
  return PAYMENT_METHODS[method as PaymentMethod] ?? null;
}
