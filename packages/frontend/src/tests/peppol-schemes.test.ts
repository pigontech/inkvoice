import { describe, expect, test } from "bun:test";
import { electronicAddress, isEasCode } from "../../../backend/src/utils/electronic-address";
import en from "../i18n/en";
import { COUNTRIES } from "../lib/countries";
import {
  fitsCountry,
  PEPPOL_SCHEMES,
  schemeOptions,
  takeApart,
  usualScheme,
} from "../lib/peppol-schemes";

const texts: Record<string, string> = en.peppol;
const t = (key: string) => texts[key.replace("peppol.", "")];

describe("the table of Peppol schemes", () => {
  test("has each code once, and the server knows its code and its name", () => {
    expect(new Set(PEPPOL_SCHEMES.map((s) => s.code)).size).toBe(PEPPOL_SCHEMES.length);
    for (const { code, name } of PEPPOL_SCHEMES) {
      expect({ code, known: isEasCode(code) }).toEqual({ code, known: true });
      expect({ name, code: electronicAddress(name, "1")?.scheme }).toEqual({ name, code });
    }
  });

  test("says what every scheme is, in words the app has", () => {
    const codes = new Set(COUNTRIES.map((c) => c.code));
    for (const s of PEPPOL_SCHEMES) {
      expect(s.country === null || codes.has(s.country)).toBe(true);
      expect(s.kind ? !!t(`peppol.scheme_${s.kind}`) : !!s.local).toBe(true);
    }
  });

  test("a country's usual scheme is its own, and a GLN where it has none", () => {
    const usual = { AT: "9914", CH: "9927", GB: "9932", IT: "0211", FI: "0216", DK: "0184" };
    for (const [country, code] of Object.entries(usual)) {
      expect(usualScheme(country).code).toBe(code);
    }
    expect(
      ["BE", "DE", "ES", "NL", "NO", "PL", "IE", "SE"].map((c) => usualScheme(c).code),
    ).toEqual(["0208", "9930", "9920", "0106", "0192", "9945", "9935", "0007"]);
    expect(usualScheme("BR").code).toBe("0088");
  });

  test("what the settings page used to choose for these countries doesn't fit them", () => {
    for (const [country, code] of [
      ["AT", "9913"],
      ["CH", "9957"],
      ["GB", "0216"],
      ["IT", "9915"],
      ["FI", "0037"],
    ]) {
      expect({ country, fits: fitsCountry(code, country) }).toEqual({ country, fits: false });
      expect(fitsCountry(usualScheme(country).code, country)).toBe(true);
    }
    expect(fitsCountry("0088", "AT")).toBe(true);
  });
});

describe("the options of a select", () => {
  test("start with the own country's, then the international ones", () => {
    const options = schemeOptions("de", "en", t);
    expect(options.slice(0, 3)).toEqual([
      { value: "9930", label: "9930 · Germany · VAT number (USt-IdNr.)" },
      { value: "0246", label: "0246 · Germany · E-invoicing address (GEBA)" },
      { value: "0088", label: "0088 · GLN" },
    ]);
  });

  test("have public authorities for customers only", () => {
    const values = (authorities: boolean) =>
      schemeOptions("DE", "en", t, { authorities }).map((o) => o.value);
    expect(values(false)).not.toContain("0204");
    expect(values(true)).toContain("0204");
    expect(values(true)).toHaveLength(PEPPOL_SCHEMES.length);
  });
});

test("an address typed with its scheme in front is taken apart", () => {
  expect(takeApart(" 9930:DE123456789 ")).toEqual({ scheme: "9930", id: "DE123456789" });
  expect(takeApart("de:vat:DE123456789")).toEqual({ scheme: "9930", id: "DE123456789" });
  expect(takeApart("iso6523-actorid-upis::0208:0123456749")).toEqual({
    scheme: "0208",
    id: "0123456749",
  });
  expect(takeApart("DE123456789")).toEqual({ scheme: "", id: "DE123456789" });
  expect(takeApart("x:1")).toEqual({ scheme: "", id: "x:1" });
});
