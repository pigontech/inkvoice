import { describe, expect, test } from "bun:test";
import {
  companyAddressText,
  companyBankText,
  customerPlaceLines,
  groupIban,
} from "../utils/company-details";

describe("companyAddressText", () => {
  test("prints typed text as it is", () => {
    const text = "Musterweg 5\nPostfach 12\n10115 Berlin";
    expect(companyAddressText({ company_address: text, company_street: "Other 1" }, "de-DE")).toBe(
      text,
    );
  });

  test("writes the postcode before the city by default", () => {
    expect(
      companyAddressText(
        {
          company_street: "Hauptstraße 1",
          company_postal_code: "10115",
          company_city: "Berlin",
          company_country: "de",
        },
        "de-DE",
      ),
    ).toBe("Hauptstraße 1\n10115 Berlin\nDeutschland");
  });

  test("writes the city, state and ZIP code in the US", () => {
    expect(
      companyAddressText(
        {
          company_address: "  ",
          company_street: "1200 Harbor View Drive, Suite 300",
          company_postal_code: "98101",
          company_city: "Seattle",
          company_state: "WA",
          company_country: "US",
        },
        "en-US",
      ),
    ).toBe("1200 Harbor View Drive, Suite 300\nSeattle, WA 98101\nUnited States");
  });

  test("puts a UK postcode on a line of its own", () => {
    expect(
      companyAddressText(
        {
          company_street: "10 Downing Street",
          company_postal_code: "SW1A 2AA",
          company_city: "London",
          company_country: "GB",
        },
        "en-GB",
      ),
    ).toBe("10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom");
  });

  test("prints nothing for a country alone", () => {
    expect(companyAddressText({ company_country: "DE" }, "en-US")).toBe("");
    expect(companyAddressText({}, "en-US")).toBe("");
  });
});

describe("customerPlaceLines", () => {
  test("writes the postcode after the city in India", () => {
    expect(
      customerPlaceLines(
        {
          city: "New Delhi",
          state: "",
          postal_code: "110001",
          country: "IN",
        },
        {},
        "en",
      ),
    ).toEqual(["New Delhi 110001", "India"]);
  });

  test("puts the postcode on a line of its own in South Africa", () => {
    expect(
      customerPlaceLines(
        {
          city: "Pretoria",
          state: "",
          postal_code: "0001",
          country: "ZA",
        },
        {},
        "en",
      ),
    ).toEqual(["Pretoria", "0001", "South Africa"]);
  });
});

describe("companyBankText", () => {
  test("prints typed text as it is", () => {
    const text = "Cascade Bank\nAccount: 0042 1188 0031";
    expect(companyBankText({ company_bank_details: text, company_iban: "DE89" }, "en-US")).toBe(
      text,
    );
  });

  test("builds the block from the bank fields", () => {
    expect(
      companyBankText(
        {
          company_name: "Acme GmbH",
          company_account_holder: "Max Mustermann",
          company_bank_name: "Commerzbank",
          company_iban: "DE89370400440532013000",
          company_bic: "cobadeffxxx",
        },
        "de-DE",
      ),
    ).toBe(
      "Kontoinhaber: Max Mustermann\nCommerzbank\nIBAN: DE89 3704 0044 0532 0130 00\nBIC: COBADEFFXXX",
    );
  });

  test("leaves out a holder that is the company itself", () => {
    expect(
      companyBankText(
        {
          company_name: "Acme GmbH",
          company_account_holder: "Acme GmbH",
          company_iban: "DE89370400440532013000",
        },
        "en-US",
      ),
    ).toBe("IBAN: DE89 3704 0044 0532 0130 00");
  });

  test("prints nothing without bank fields", () => {
    expect(companyBankText({ company_account_holder: "Max Mustermann" }, "en-US")).toBe("");
  });
});

test("groupIban groups in fours", () => {
  expect(groupIban("de89 3704 00440532013000")).toBe("DE89 3704 0044 0532 0130 00");
});
