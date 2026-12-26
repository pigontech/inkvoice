// When several expenses can't be billed, the message says which one stops it.

import { describe, expect, test } from "bun:test";
import { ApiError } from "@/api/client";
import { createT, type Language } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";

const refused = (reason: string, language: Language) =>
  formatApiError(
    new ApiError("Expense refused", 409, undefined, "REBILL_REFUSED", {
      reason,
      name: "Host: Hosting",
      expense_date: "2026-03-01",
      total: 30,
      currency: "USD",
      customer_name: "Acme",
    }),
    createT(language),
  );

describe("a re-bill that is refused", () => {
  test("names the expense with its date, amount and customer", () => {
    const text = refused("already_billed", "en");
    expect(text).toStartWith(
      "No invoice was made, this expense is billed already: Host: Hosting, ",
    );
    expect(text).toContain("30.00");
    expect(text).toContain("2026");
    expect(text).toEndWith(", Acme");
  });

  test("has words for each reason in every language", () => {
    for (const language of ["en", "tr", "es", "de", "fr"] as const) {
      for (const reason of ["not_found", "not_billable", "no_customer", "already_billed"]) {
        const text = refused(reason, language);
        expect(text).not.toContain("rebill_refused");
        expect(text).not.toContain("{{");
        expect(text.includes("Host: Hosting")).toBe(reason !== "not_found");
      }
    }
  });
});
