// The preview of a CSV import says how it read a date like 05/12/2026.

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CsvImportReport } from "@/api/client";
import { ReportNotes } from "@/components/shared/CsvImportDialog";
import { createT, I18nContext, type Language } from "@/i18n";

const html = (
  resource: "expenses" | "invoices" | "time",
  report: Partial<CsvImportReport>,
  language: Language = "en",
) =>
  renderToStaticMarkup(
    <I18nContext.Provider value={{ language, setLanguage: () => {}, t: createT(language) }}>
      <ReportNotes resource={resource} report={{ errors: [], ...report }} />
    </I18nContext.Provider>,
  );

const date_read = { text: "05/12/2026", day: "2026-12-05" };

describe("a date that can be read both ways", () => {
  test("is there with the month in words, above the other notes", () => {
    for (const resource of ["expenses", "invoices", "time"] as const) {
      expect(html(resource, { date_read })).toContain("05/12/2026 is read as December 5, 2026.");
    }
    const notes = html("invoices", { date_read, new_customers: 2 });
    expect(notes.indexOf("December")).toBeLessThan(notes.indexOf("New customers"));
  });

  test("in the language of the app", () => {
    const days: Record<Language, string> = {
      en: "December 5, 2026",
      tr: "5 Aralık 2026",
      es: "5 de diciembre de 2026",
      de: "5. Dezember 2026",
      fr: "le 5 décembre 2026",
    };
    for (const [language, day] of Object.entries(days)) {
      expect(html("expenses", { date_read }, language as Language)).toContain(day);
    }
  });

  test("is not there without one", () => {
    expect(html("expenses", {})).toBe("");
    expect(html("expenses", { date_read: null })).toBe("");
  });
});
