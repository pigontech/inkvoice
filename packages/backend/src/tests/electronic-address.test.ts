import { describe, expect, test } from "bun:test";
import { electronicAddress, isEasCode, isPeppolCode } from "../utils/electronic-address";

const at = (scheme: string | null, id: string | null, country?: string) => {
  const address = electronicAddress(scheme, id, country);
  return address && `${address.scheme}:${address.id}`;
};

describe("electronicAddress", () => {
  test("turns the names of the Peppol list into codes, however they are typed", () => {
    for (const scheme of ["9930", " 9930 ", "DE:VAT", "de:vat", "De : Vat"]) {
      expect(at(scheme, "DE123456789")).toBe("9930:DE123456789");
    }
    expect(at("gln", "4006381333931")).toBe("0088:4006381333931");
    expect(at("BE:EN", "0123.456.749")).toBe("0208:0123456749");
  });

  test("leaves a scheme it doesn't know as it is", () => {
    expect(at("vat", "DE123456789")).toBe("VAT:DE123456789");
    expect(isEasCode("VAT")).toBe(false);
  });

  test("takes an identifier apart that was typed with its scheme", () => {
    expect(at("", "9930:DE123456789")).toBe("9930:DE123456789");
    expect(at("9930", "9930:DE123456789")).toBe("9930:DE123456789");
    expect(at(null, "de:vat:DE 123 456 789")).toBe("9930:DE123456789");
    expect(at(null, "iso6523-actorid-upis::0208:0123456749")).toBe("0208:0123456749");
  });

  test("but not when another scheme is chosen", () => {
    expect(at("0088", "9930:DE123456789")).toBe("0088:9930:DE123456789");
  });

  test("removes spaces everywhere, and separators where the scheme has none", () => {
    expect(at("9930", " DE 123 456 789 ")).toBe("9930:DE123456789");
    expect(at("0183", "CHE-123.456.789")).toBe("0183:CHE123456789");
    expect(at("0204", "04011000-1234512345-06")).toBe("0204:04011000-1234512345-06");
    expect(at("0246", "DE123456789.0-A")).toBe("0246:DE123456789.0-A");
    expect(at("EM", "max.mueller@shop-one.example")).toBe("EM:max.mueller@shop-one.example");
  });

  test("a Belgian enterprise number has no BE in front, the VAT number keeps it", () => {
    for (const typed of ["BE 0123.456.749", "be0123456749", "0123.456.749", "0208:BE0123456749"]) {
      expect(at("0208", typed)).toBe("0208:0123456749");
    }
    expect(at(null, "0208:BE0123456749")).toBe("0208:0123456749");
    expect(at("BE:VAT", "BE 0123.456.749")).toBe("9925:BE0123456749");
  });

  test("without a scheme only a GLN with the right check digit is known", () => {
    expect(at(null, "4006381333931")).toBe("0088:4006381333931");
    expect(at(null, "400 6381 333931")).toBe("0088:4006381333931");
    expect(at(null, "4006381333932")).toBe("null:4006381333932");
    expect(at(null, "DE123456789")).toBe("null:DE123456789");
    // Company numbers in Japan have 13 digits as well.
    expect(at(null, "4006381333931", "JP")).toBe("null:4006381333931");
  });

  test("nothing without an identifier", () => {
    expect(at("9930", null)).toBeNull();
    expect(at("9930", "  ")).toBeNull();
    expect(at(null, "9930:")).toBeNull();
  });
});

test("PEPPOL accepts fewer codes than EN 16931", () => {
  expect(["9930", "0088", "0204", "0216"].every(isPeppolCode)).toBe(true);
  for (const code of ["EM", "0037", "0205"]) {
    expect([isEasCode(code), isPeppolCode(code)]).toEqual([true, false]);
  }
});
