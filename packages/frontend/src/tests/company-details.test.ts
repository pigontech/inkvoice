import { describe, expect, test } from "bun:test";
import { addressFromFields, addressLines } from "@/lib/company-details";

describe("addressLines", () => {
  test("formats a United States customer with city, state, ZIP and localized country", () => {
    const customer = {
      address_line1: "1200 Harbor View Drive",
      city: "Seattle",
      state: "WA",
      postal_code: "98101",
      country: "US",
    };

    expect(addressLines(customer, "en").join(", ")).toBe(
      "1200 Harbor View Drive, Seattle, WA 98101, United States",
    );
    expect(addressLines(customer, "de").join(", ")).toBe(
      "1200 Harbor View Drive, Seattle, WA 98101, Vereinigte Staaten",
    );
  });

  test("formats a United Kingdom customer with the postcode after the town", () => {
    const customer = {
      address_line1: "10 Downing Street",
      city: "London",
      postal_code: "SW1A 2AA",
      country: "gb",
    };

    expect(addressLines(customer, "en").join(", ")).toBe(
      "10 Downing Street, London, SW1A 2AA, United Kingdom",
    );
    expect(addressLines(customer, "de").join(", ")).toBe(
      "10 Downing Street, London, SW1A 2AA, Vereinigtes Königreich",
    );
  });

  test("formats a German customer with the postcode before the town", () => {
    const customer = {
      address_line1: "Friedrichstraße 10",
      address_line2: "2. OG",
      postal_code: "10117",
      city: "Berlin",
      country: "DE",
    };

    expect(addressLines(customer, "en").join(", ")).toBe(
      "Friedrichstraße 10, 2. OG, 10117 Berlin, Germany",
    );
    expect(addressLines(customer, "de").join(", ")).toBe(
      "Friedrichstraße 10, 2. OG, 10117 Berlin, Deutschland",
    );
  });

  test("keeps the postcode in front of the town when there is no country", () => {
    expect(
      addressLines(
        {
          address_line1: "Hauptstraße 1",
          postal_code: "10115",
          city: "Berlin",
          country: "",
        },
        "en",
      ).join(", "),
    ).toBe("Hauptstraße 1, 10115 Berlin");
  });

  test("returns the localized country name for a country alone", () => {
    expect(addressLines({ country: "US" }, "en")).toEqual(["United States"]);
    expect(addressLines({ country: "US" }, "de")).toEqual(["Vereinigte Staaten"]);
    expect(addressLines({ country: "  gb " }, "en")).toEqual(["United Kingdom"]);
    expect(addressLines({}, "en")).toEqual([]);
    expect(addressLines({ country: "   " }, "en")).toEqual([]);
  });
});

describe("addressFromFields", () => {
  test("shares the same country order and localized names with newline lines", () => {
    expect(
      addressFromFields(
        {
          company_street: "1200 Harbor View Drive",
          company_city: "Seattle",
          company_state: "WA",
          company_postal_code: "98101",
          company_country: "US",
        },
        "en",
      ),
    ).toBe("1200 Harbor View Drive\nSeattle, WA 98101\nUnited States");

    expect(
      addressFromFields(
        {
          company_street: "10 Downing Street",
          company_city: "London",
          company_postal_code: "SW1A 2AA",
          company_country: "GB",
        },
        "en",
      ),
    ).toBe("10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom");

    expect(
      addressFromFields(
        {
          company_street: "Hauptstraße 1",
          company_postal_code: "10115",
          company_city: "Berlin",
          company_country: "DE",
        },
        "de",
      ),
    ).toBe("Hauptstraße 1\n10115 Berlin\nDeutschland");

    expect(addressFromFields({ company_country: "DE" }, "en")).toBe("");
  });
});
