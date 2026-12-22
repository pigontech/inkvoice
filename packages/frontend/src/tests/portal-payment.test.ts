import { expect, test } from "bun:test";
import { portalBalance } from "../lib/portal-payment";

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
