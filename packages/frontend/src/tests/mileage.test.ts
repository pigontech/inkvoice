// A mileage expense in the form: the amount the server will work out, and its short text.

import { afterEach, describe, expect, test } from "bun:test";
import { formatMileage, mileageAmount } from "@/lib/mileage";
import { setDisplayFormats } from "@/lib/utils";

afterEach(() => setDisplayFormats(null));

const trip = (distance: number, distance_rate: number, distance_unit = "km") => ({
  distance,
  distance_unit,
  distance_rate,
});

describe("mileage", () => {
  test("the amount is rounded like a line of an invoice", () => {
    expect(mileageAmount(trip(120, 0.3))).toBe(36);
    expect(mileageAmount(trip(12.5, 0.3004))).toBe(3.76);
    expect(mileageAmount(trip(1.5, 0.67))).toBe(1.01);
    expect(mileageAmount(trip(0, 0.3))).toBe(0);
  });

  test("the text shows the decimals of the rate", () => {
    expect(formatMileage(trip(120, 0.3), "EUR")).toBe("120 km × €0.30");
    expect(formatMileage(trip(12.5, 0.3004), "EUR")).toBe("12.5 km × €0.3004");
    expect(formatMileage(trip(1200, 0.725, "mi"), "USD")).toBe("1,200 mi × $0.725");
  });
});
