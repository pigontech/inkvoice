import { afterEach, expect, test } from "bun:test";
import { ApiError, api } from "../api/client";
import de from "../i18n/locales/de.json";
import en from "../i18n/locales/en.json";
import es from "../i18n/locales/es.json";
import fr from "../i18n/locales/fr.json";
import tr from "../i18n/locales/tr.json";
import { formatApiError } from "../lib/format-api-error";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const words = (key: string, params?: Record<string, string | number>) =>
  params?.digits ? `${key} ${params.digits}` : key;

test("a refused DATEV download keeps what the server says is wrong", async () => {
  globalThis.fetch = (async () =>
    Response.json(
      {
        success: false,
        error: "The debtor account needs 5 digits",
        code: "DATEV_OPTIONS",
        data: { problem: "debtor", digits: 5 },
      },
      { status: 400 },
    )) as unknown as typeof fetch;
  const refused = await api.downloadDatevExport({}).catch((err: unknown) => err);
  expect(refused).toBeInstanceOf(ApiError);
  expect(refused).toMatchObject({ status: 400, message: "The debtor account needs 5 digits" });
  expect(formatApiError(refused, words)).toBe("reports.datev_problem.debtor 5");
});

test("each problem has a text in every language, with the digits where they count", () => {
  for (const { reports } of [en, de, fr, es, tr]) {
    const texts = Object.entries(reports.datev_problem);
    expect(texts).toHaveLength(9);
    for (const [problem, text] of texts) {
      expect(text.includes("{{digits}}")).toBe(["debtor", "bank"].includes(problem));
    }
  }
});
