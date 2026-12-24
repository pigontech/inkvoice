import { describe, expect, test } from "bun:test";
import type { PayableInvoice } from "../api/client";
import { shareOut } from "../lib/group-payment";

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
