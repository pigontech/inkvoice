import { expect, test } from "bun:test";
import { ApiError } from "../api/client";
import { formatApiError } from "../lib/format-api-error";

const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key} ${Object.values(params).join(" ")}` : key;

const refused = (creditable_amount: number) =>
  formatApiError(
    new ApiError("The server's words", 409, undefined, "CREDIT_LIMIT", {
      creditable_amount,
      currency: "EUR",
    }),
    t,
  );

test("a refused credit note says what can still be credited", () => {
  expect(refused(40)).toMatch(/^credit_note_dialog\.limit .*40/);
  expect(refused(0)).toBe("credit_note_dialog.limit_none");
});

test("a reference that is taken names the invoice only for a payment that covers several", () => {
  const taken = (data?: unknown) =>
    formatApiError(
      new ApiError("...", 409, undefined, "PAYMENT_REFERENCE_TAKEN", data as never),
      t,
    );
  expect(taken()).toBe("record_payment.reference_taken");
  expect(taken({ invoice_number: "INV-7" })).toBe("INV-7: record_payment.reference_taken");
});

test("a reason without a code stays as the server gave it", () => {
  expect(formatApiError(new ApiError("Not a draft", 409), t)).toBe("Not a draft");
});
