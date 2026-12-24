import { expect, test } from "bun:test";
import en from "../i18n/locales/en.json";
import { openTotals, payProblem, portalBalance } from "../lib/portal-payment";

test("what a customer still owes on an invoice in the portal", () => {
  const balance = (status: string, total: number, open_amount: number) =>
    portalBalance({ status, total, open_amount });
  for (const status of ["sent", "overdue", "partially_paid"]) {
    expect(balance(status, 1000, 400)).toBe(400);
  }
  // Credited in full: nothing to pay, and the page says so next to the total.
  expect(balance("sent", 1000, 0)).toBe(0);
  for (const status of ["paid", "complete", "voided"]) expect(balance(status, 1000, 0)).toBeNull();
  // A voided invoice still has a rest, but nobody owes it.
  expect(balance("voided", 1000, 600)).toBeNull();
  expect(balance("sent", -600, 0)).toBeNull();
});

test("what is open in total is the sum of what the list shows, for each currency", () => {
  const invoice = (currency: string, status: string, total: number, open_amount: number) => ({
    currency,
    status,
    total,
    open_amount,
  });
  expect(
    openTotals([
      invoice("USD", "sent", 100, 100),
      // Paid in part and past its due date; with a late fee; credited in part.
      invoice("EUR", "overdue", 100.1, 70.1),
      invoice("EUR", "overdue", 105.2, 105.2),
      invoice("EUR", "partially_paid", 100, 40),
      // Nothing is open on these, and a credit note is already off its invoice.
      invoice("EUR", "sent", 100, 0),
      invoice("EUR", "paid", 100, 0),
      invoice("EUR", "voided", 100, 100),
      invoice("EUR", "sent", -60, 0),
      invoice("CHF", "paid", 10, 0),
    ]),
  ).toEqual([
    { currency: "EUR", open: 215.3, overdue: 175.3 },
    { currency: "USD", open: 100, overdue: 0 },
  ]);
  expect(openTotals([])).toEqual([]);
});

test("the customer reads why a payment could not start", () => {
  const says = (code?: string) =>
    en.public[payProblem(code).split(".")[1] as keyof typeof en.public];
  expect(says("NOTHING_DUE")).toBe("There is nothing left to pay on this invoice.");
  expect(says("PAYMENT_PROCESSING")).toBe(en.public.payment_processing);
  expect(says("PAYMENT_UNAVAILABLE")).toBe("Online payment is not available right now.");
  // An answer without an address, a lost connection, a code of another version.
  for (const code of [undefined, "", "INTERNAL_ERROR"]) {
    expect(says(code)).toBe("Payment could not be started. Please try again.");
  }
});
