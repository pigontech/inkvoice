import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";

const calls: { kind: string; title: string; description: unknown }[] = [];
const record = (kind: string) => (title: string, options?: { description?: unknown }) => {
  calls.push({ kind, title, description: options?.description });
};
mock.module("sonner", () => ({
  toast: { success: record("success"), warning: record("warning"), error: record("error") },
}));

let toastPayment: typeof import("../lib/payment-confirmation").toastPayment;
beforeAll(async () => {
  ({ toastPayment } = await import("../lib/payment-confirmation"));
});
afterEach(() => {
  calls.length = 0;
});

const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key} ${Object.values(params).join(" ")}` : key;
const confirmation = { sent_to: "ada@example.com", error: null, sent_at: null };

describe("toastPayment", () => {
  test("a payment nobody asked to confirm is just recorded", () => {
    toastPayment("Recorded", null, t);
    toastPayment("Recorded", undefined, t);
    expect(calls.map((c) => [c.kind, c.title, c.description ?? null])).toEqual([
      ["success", "Recorded", null],
      ["success", "Recorded", null],
    ]);
  });

  test("a confirmation that went out names the address", () => {
    toastPayment("Recorded", { ...confirmation, status: "sent" }, t);
    expect(calls).toEqual([
      {
        kind: "success",
        title: "Recorded",
        description: "payment_confirmation.toast_sent ada@example.com",
      },
    ]);
  });

  test("a confirmation still on its way is no failure", () => {
    toastPayment("Recorded", { ...confirmation, status: "sending" }, t);
    expect(calls[0].kind).toBe("success");
    expect(calls[0].description).toContain("payment_confirmation.toast_sending");
  });

  test("a failed confirmation says why, and that the payment is recorded", () => {
    toastPayment("Recorded", { ...confirmation, status: "failed", error: "Mailbox full" }, t);
    expect(calls).toEqual([
      {
        kind: "warning",
        title: "Recorded",
        description: "payment_confirmation.toast_failed Mailbox full",
      },
    ]);
  });

  test("one of our own reasons is in the user's language", () => {
    const error = "No recipient email address";
    toastPayment("Recorded", { ...confirmation, status: "failed", error }, t);
    expect(calls[0].description).toBe("payment_confirmation.toast_failed send_error.no_recipient");
  });

  test("an interrupted one has its own words instead of the code", () => {
    toastPayment("Recorded", { ...confirmation, status: "failed", error: "interrupted" }, t);
    expect(calls[0].description).toBe("payment_confirmation.log_interrupted");
  });
});
