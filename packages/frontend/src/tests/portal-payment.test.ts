import { expect, test } from "bun:test";
import en from "../i18n/locales/en.json";
import { payProblem, portalBalance } from "../lib/portal-payment";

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
