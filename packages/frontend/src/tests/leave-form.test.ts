import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  blankItem,
  formContent,
  fromApiItem,
  isUnchanged,
  type LineItem,
} from "../components/invoice-form/types";
import { consumeInvoiceDraft, saveInvoiceDraft } from "../lib/invoice-draft";

const form = { customer_id: "", notes: "Thank you", currency: "EUR" };
const vat = { id: "t1", name: "VAT 19%", rate: 19 };
const line = (more: Partial<LineItem> = {}): LineItem => ({
  ...blankItem(0, null),
  description: "Design",
  unit_price: 100,
  ...more,
});

describe("whether leaving an invoice or quote would lose something", () => {
  test("a new form that nobody touched has nothing in it, whatever the default tax is", () => {
    expect(formContent(form, [blankItem(0, null)])).toBe(formContent(form, []));
    expect(formContent(form, [blankItem(0, vat), blankItem(1, vat)])).toBe(formContent(form, []));
  });

  test("a line, its price or a text in the form counts", () => {
    const saved = formContent(form, [line()]);
    expect(saved).not.toBe(formContent(form, []));
    expect(formContent(form, [line({ unit_price: 250 })])).not.toBe(saved);
    expect(formContent({ ...form, notes: "" }, [line()])).not.toBe(saved);
  });

  test("lines in another order count, their keys and an empty line at the end don't", () => {
    const [first, second] = [line(), line({ description: "Hosting" })];
    const saved = formContent(form, [first, second]);
    expect(formContent(form, [second, first])).not.toBe(saved);
    expect(formContent(form, [{ ...first, _key: "other" }, second, blankItem(2, null)])).toBe(
      saved,
    );
  });

  test("a stored line reads the same each time", () => {
    const stored = { description: "Design", quantity: 1, unit_price: 100, tax_rate: 19 };
    const load = (): LineItem[] => [{ ...fromApiItem(stored, 0), _key: String(Math.random()) }];
    expect(formContent(form, load())).toBe(formContent(form, load()));
  });
});

describe("whether an open draft has something to save", () => {
  const saved = { form, items: [line()] };

  test("not when it is only opened, or was saved last", () => {
    expect(isUnchanged({ form, items: saved.items }, saved)).toBe(true);
  });

  test("every change counts, also one that brings the old content back", () => {
    expect(isUnchanged({ form: { ...form, notes: "" }, items: saved.items }, saved)).toBe(false);
    expect(isUnchanged({ form: { ...form }, items: saved.items }, saved)).toBe(false);
    expect(isUnchanged({ form, items: [...saved.items] }, saved)).toBe(false);
  });

  test("a rate that is filled in counts, though leaving would lose nothing", () => {
    const fill = (f: typeof form) => ({ ...f, exchange_rate: 1.17 });
    const [now, start] = [fill(form), fill(form)];
    expect(formContent(now, saved.items)).toBe(formContent(start, saved.items));
    expect(isUnchanged({ form: now, items: saved.items }, { ...saved, form: start })).toBe(false);
  });

  test("both forms ask before they save, and wait for no timer", async () => {
    for (const page of ["InvoiceForm", "QuoteForm"]) {
      const source = await Bun.file(`${import.meta.dir}/../pages/${page}.tsx`).text();
      expect(source).toContain("if (isUnchanged({ form, items }, savedRef.current)) return;");
      expect(source).not.toMatch(/setTimeout\([^)]*\) => \{[^}]*\}, 0\)/);
    }
  });
});

describe("the draft kept while a customer is added", () => {
  const before = globalThis.sessionStorage;
  beforeEach(() => {
    const kept = new Map<string, string>();
    globalThis.sessionStorage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    } as unknown as Storage;
  });
  afterEach(() => {
    globalThis.sessionStorage = before;
  });

  test("comes back once, with what the form started with", () => {
    const typed = { ...form, notes: "Typed" };
    saveInvoiceDraft(typed, [line()], form, undefined, "quote");
    expect(consumeInvoiceDraft("invoice")).toBeNull();
    const back = consumeInvoiceDraft("quote");
    expect(back?.form).toEqual(typed);
    expect(back?.start).toEqual(form);
    expect(consumeInvoiceDraft("quote")).toBeNull();
  });
});
