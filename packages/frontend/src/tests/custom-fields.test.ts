// Custom fields in the forms: which ones are asked for, what is wrong with
// them, and what a new document takes over from its customer.

import { describe, expect, test } from "bun:test";
import { blankItem, fieldErrors, fromApiItem, isBlankItem } from "@/components/invoice-form/types";
import {
  type CustomField,
  fieldLink,
  formFields,
  invalidFields,
  missingFields,
  takeOver,
  valuesFromCustomer,
  withValue,
} from "@/lib/custom-fields";

const field = (place: CustomField["place"], key: string, more: Partial<CustomField> = {}) => ({
  id: `${place}-${key}`,
  place,
  key,
  label: key.toUpperCase(),
  type: "text" as const,
  options: [],
  required: false,
  show_on_documents: true,
  position: 0,
  archived_at: null,
  ...more,
});
const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key} ${Object.values(params).join(" ")}` : key;
const archived = { archived_at: "2026-12-01 10:00:00" };

test("a form asks for the fields in use, and for an archived one that has a value", () => {
  const fields = [
    field("document", "po"),
    field("document", "old", archived),
    field("customer", "segment"),
  ];
  const keys = (values: Record<string, string>) =>
    formFields(fields, "document", values).map((f) => f.key);
  expect(keys({})).toEqual(["po"]);
  expect(keys({ old: "x" })).toEqual(["po", "old"]);
});

test("an empty value is taken out, a zero stays", () => {
  expect(withValue({ a: 1, b: "x" }, "b", "")).toEqual({ a: 1 });
  expect(withValue({ a: true }, "a", false)).toEqual({});
  expect(withValue({}, "a", 0)).toEqual({ a: 0 });
});

test("only a web address becomes a link", () => {
  expect(fieldLink("https://a.example/x")).toBe("https://a.example/x");
  expect(fieldLink("javascript:alert(1)")).toBeNull();
  expect(fieldLink("a.example")).toBeNull();
  expect(fieldLink(5)).toBeNull();
});

describe("what is wrong", () => {
  const fields = [
    field("document", "po", { required: true }),
    field("document", "site", { type: "url" }),
    field("document", "gone", { required: true, ...archived }),
    field("line_item", "serial", { required: true }),
  ];

  test("a link without its protocol, whether it is required or not", () => {
    expect(invalidFields(fields, "document", { site: "a.example" }, t)).toEqual({
      site: "validation.invalid_url",
    });
    expect(invalidFields(fields, "document", { site: " https://a.example " }, t)).toEqual({});
  });

  test("a required field without a value, unless it is archived", () => {
    expect(missingFields(fields, "document", { po: "  " }, t)).toEqual({
      po: "validation.required PO",
    });
    expect(missingFields(fields, "document", { po: "1" }, t)).toEqual({});
  });

  test("by the names the document form gives its fields, headings left out", () => {
    const items = [
      { ...blankItem(0, null), kind: "heading" as const },
      { ...blankItem(1, null), custom_fields: { serial: "SN" } },
      blankItem(2, null),
    ];
    expect(Object.keys(fieldErrors(missingFields, fields, {}, items, t))).toEqual([
      "field_po",
      "item_2_field_serial",
    ]);
  });
});

test("a line with a custom field is not empty, and a saved one keeps its fields", () => {
  const item = blankItem(0, null);
  expect(isBlankItem(item)).toBe(true);
  expect(isBlankItem({ ...item, custom_fields: { serial: "SN" } })).toBe(false);
  expect(fromApiItem({ custom_fields: { serial: "SN" } }, 0).custom_fields).toEqual({
    serial: "SN",
  });
  expect(fromApiItem({}, 0).custom_fields).toEqual({});
});

describe("from the customer", () => {
  test("what both have a field for, of the same type", () => {
    const fields = [
      field("customer", "po"),
      field("customer", "team"),
      field("customer", "days"),
      field("customer", "old"),
      field("customer", "own"),
      field("document", "po"),
      field("document", "team", { type: "select", options: ["North"] }),
      field("document", "days", { type: "number" }),
      field("document", "old", archived),
    ];
    const customer = { po: "PO-1", team: "North", days: "3", old: "x", own: "y" };
    expect(valuesFromCustomer(fields, customer)).toEqual({ po: "PO-1" });
  });

  test("another customer brings its own, and what was typed stays", () => {
    const first = takeOver({ note: "typed" }, {}, { po: "A-1" });
    expect(first).toEqual({ note: "typed", po: "A-1" });
    expect(takeOver(first, { po: "A-1" }, { po: "B-1" })).toEqual({ note: "typed", po: "B-1" });
    expect(takeOver(first, { po: "A-1" }, {})).toEqual({ note: "typed" });
    expect(takeOver({ po: "mine" }, { po: "A-1" }, { po: "B-1" })).toEqual({ po: "mine" });
  });
});
