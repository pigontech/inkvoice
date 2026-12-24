// Going from one record to another, or to a new one, starts its page afresh.
// In the page of the one before, its details would be saved over the other.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nextForm } from "@/hooks/use-own-form";

describe("the form for an address", () => {
  const edited = { id: "a", key: 0 };
  const fresh = { id: undefined, key: 0 };

  test("another record, or a new one, gets a form of its own", () => {
    expect(nextForm(edited, "b", null).key).not.toBe(edited.key);
    expect(nextForm(edited, undefined, null).key).not.toBe(edited.key);
    expect(nextForm(fresh, "b", null).key).not.toBe(fresh.key);
  });

  test("and so does the way back", () => {
    const other = nextForm(edited, "b", null);
    expect([edited.key, other.key]).not.toContain(nextForm(other, "a", null).key);
  });

  test("the record a new form made stays in it, any other does not", () => {
    const made = nextForm(fresh, "a", "a");
    expect(made).toEqual({ id: "a", key: fresh.key });
    expect(nextForm(made, undefined, "a").key).not.toBe(made.key);
    expect(nextForm(fresh, "b", "a").key).not.toBe(fresh.key);
  });

  test("the same address keeps its form", () => {
    expect(nextForm(edited, "a", null)).toBe(edited);
    expect(nextForm(fresh, undefined, "a")).toBe(fresh);
  });
});

describe("the page of a record", () => {
  const pages = join(import.meta.dir, "../pages");
  const read = (file: string) => readFileSync(join(pages, file), "utf8");

  // Where each page that reads an id from the address is started, and its key.
  const started: Record<string, [file: string, start: RegExp]> = {
    "CustomerForm.tsx": ["Customers.tsx", /<CustomerForm\s[^>]*?key={id \?\? "new"}/],
    "CustomerView.tsx": ["CustomerView.tsx", /<CustomerView key={id} \/>/],
    "ExpenseForm.tsx": ["Expenses.tsx", /<ExpenseForm\s[^>]*?key={`[^`]*\${formKey}`}/],
    "InvoiceForm.tsx": ["InvoiceForm.tsx", /<InvoiceForm key={key}/],
    "InvoiceView.tsx": ["Invoices.tsx", /<InvoiceView key={id}/],
    "ProductForm.tsx": ["Products.tsx", /<ProductForm\s[^>]*?key={id \?\? "new"}/],
    "QuoteForm.tsx": ["QuoteForm.tsx", /<QuoteForm key={`[^`]*\${key}`}/],
    "QuoteView.tsx": ["QuoteRoute.tsx", /<QuoteView key={id} \/>/],
    "RecurringInvoiceForm.tsx": [
      "RecurringInvoiceForm.tsx",
      /<RecurringInvoiceForm key={id \?\? "new"} \/>/,
    ],
    "Templates.tsx": ["Templates.tsx", /<TemplateEditor\s[^>]*?key={editingTemplate\.id}/],
  };
  // They only pick what is shown for the address: a list, or one of the pages above.
  const lists = ["Customers", "Expenses", "Invoices", "Products", "QuoteRoute", "Quotes"];

  for (const [page, [file, start]] of Object.entries(started)) {
    test(`${page} starts afresh for another one`, () => {
      expect(read(file)).toMatch(start);
    });
  }

  test("no other page reads an id from the address", () => {
    const reading = readdirSync(pages).filter((file) =>
      /const { id } = useParams/.test(read(file)),
    );
    expect(reading.sort()).toEqual(
      [...Object.keys(started), ...lists.map((name) => `${name}.tsx`)].sort(),
    );
  });
});
