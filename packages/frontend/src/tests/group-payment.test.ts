import { describe, expect, test } from "bun:test";
import type { PayableInvoice } from "../api/client";
import { changeShare, shareOut, staysOpen, sumOf } from "../lib/group-payment";

function invoice(id: string, balance: number, reduced: number | null = null): PayableInvoice {
  return {
    id,
    invoice_number: id,
    issue_date: "2026-12-01",
    due_date: null,
    status: "sent",
    currency: "EUR",
    total: balance,
    balance,
    reduced,
    reduced_until: reduced === null ? null : "2026-12-10",
  };
}

const share = (invoices: PayableInvoice[], received: number, day = "2026-12-10") =>
  shareOut(invoices, new Set(invoices.map((i) => i.id)), received, day);

describe("sharing out one payment", () => {
  test("goes to the oldest invoice first, for what each owes at most", () => {
    const list = [invoice("a", 100), invoice("b", 50.1), invoice("c", 30)];
    expect(share(list, 120.1)).toEqual({ a: 100, b: 20.1, c: 0 });
    expect(share(list, 500)).toEqual({ a: 100, b: 50.1, c: 30 });
  });

  test("leaves out what is not ticked", () => {
    const list = [invoice("a", 100), invoice("b", 50)];
    expect(shareOut(list, new Set(["b"]), 80, "2026-12-10")).toEqual({ b: 50 });
  });

  test("settles invoices with their discount while it runs", () => {
    const list = [invoice("a", 100, 98), invoice("b", 100, 97)];
    expect(share(list, 195)).toEqual({ a: 98, b: 97 });
    // The full amount came in all the same.
    expect(share(list, 200)).toEqual({ a: 100, b: 100 });
    expect(share(list, 195, "2026-12-11")).toEqual({ a: 100, b: 95 });
  });
});

describe("changing a share by hand", () => {
  const [a, b] = [invoice("a", 600), invoice("b", 400)];
  const shares = { a: 600, b: 400 };

  test("the amount received follows while nobody typed it", () => {
    const next = changeShare({ shares, received: 1000, typed: false }, b, 300);
    expect(next).toEqual({ shares: { a: 600, b: 300 }, received: 900 });
    expect(changeShare({ ...next, typed: false }, a, 0.1).received).toBe(300.1);
  });

  test("an amount received that was typed stays, whatever the shares come to", () => {
    const less = changeShare({ shares, received: 1000, typed: true }, b, 300);
    expect(less).toEqual({ shares: { a: 600, b: 300 }, received: 1000 });
    const more = changeShare({ shares: { a: 600, b: 0 }, received: 600, typed: true }, b, 50);
    expect(more.received).toBe(600);
    expect(sumOf(more.shares)).toBe(650);
  });

  test("a share is never below zero or above what is open", () => {
    const payment = { shares, received: 1000, typed: false };
    expect(changeShare(payment, b, 900).shares.b).toBe(400);
    expect(changeShare(payment, b, -5).shares.b).toBe(0);
  });
});

describe("what stays open on an invoice", () => {
  test("is what its share leaves", () => {
    expect(staysOpen(invoice("a", 100.1), 100.1, "2026-12-10")).toBe(0);
    expect(staysOpen(invoice("a", 100.1), 40, "2026-12-10")).toBe(60.1);
    expect(staysOpen(invoice("a", 100), 0, "2026-12-10")).toBe(100);
  });

  test("is nothing with the discount, on a day that still has it", () => {
    expect(staysOpen(invoice("a", 100, 98), 98, "2026-12-10")).toBe(0);
    expect(staysOpen(invoice("a", 100, 98), 97, "2026-12-10")).toBe(3);
    expect(staysOpen(invoice("a", 100, 98), 98, "2026-12-11")).toBe(2);
  });
});
