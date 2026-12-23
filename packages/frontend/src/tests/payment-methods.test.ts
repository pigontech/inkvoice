import { expect, test } from "bun:test";
import { ApiError } from "../api/client";
import { formatApiError } from "../lib/format-api-error";
import { cashNote, paymentMethods } from "../lib/payment-methods";

const methods = (settings: Record<string, string>) => paymentMethods(settings).map(([m]) => m);

test("a business in Germany can't choose cash and reads why", () => {
  const settings = { company_country: "DE", locale: "en-US" };
  expect(methods(settings)).toEqual(["bank_transfer", "card", "check", "credit", "other"]);
  expect(cashNote(settings, "bank_transfer")).toBe("record_payment.no_cash");
});

test("a refund has the same methods, may leave them open and has its own words", () => {
  for (const settings of [{ company_country: "DE" }, { company_country: "AT" }]) {
    const refunds = paymentMethods(settings, true).map(([method]) => method);
    expect(refunds).toEqual([...methods(settings), ""]);
  }
  expect(cashNote({ company_country: "DE" }, "", true)).toBe("refund.no_cash");
  expect(cashNote({ company_country: "AT" }, "cash", true)).toBeNull();
});

test("without a country, neither can one with a German region or VAT ID", () => {
  const german: Record<string, string>[] = [
    { locale: "de-DE" },
    { company_country: "", company_tax_id: "DE123456789" },
  ];
  for (const settings of german) {
    expect(methods(settings)).not.toContain("cash");
    expect(cashNote(settings, "bank_transfer")).toBe("record_payment.cash_needs_country");
  }
});

test("without a country, choosing cash says who must not", () => {
  const settings = { company_country: "", locale: "de-AT", company_tax_id: "ATU12345678" };
  expect(methods(settings)).toContain("cash");
  expect(cashNote(settings, "bank_transfer")).toBeNull();
  expect(cashNote(settings, "cash")).toBe("record_payment.cash_without_country");
});

test("a business elsewhere can choose it", () => {
  const settings = { company_country: "AT", locale: "de-DE", company_tax_id: "DE123456789" };
  expect(methods(settings)).toEqual(["bank_transfer", "cash", "card", "check", "credit", "other"]);
  expect(cashNote(settings, "cash")).toBeNull();
});

test("the server's refusals are said in the app's language", () => {
  const said = (code: string) =>
    formatApiError(new ApiError("The server's words", 400, undefined, code), (key) => key);
  expect(said("NO_CASH")).toBe("record_payment.no_cash");
  expect(said("NO_CASH_REFUND")).toBe("refund.no_cash");
  expect(said("CASH_NEEDS_COUNTRY")).toBe("record_payment.cash_needs_country");
});
