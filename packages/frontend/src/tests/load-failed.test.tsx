// A page says when its record could not be read, and a form is not there before
// its record is: saved empty, it would write the empty fields over the record.

import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ApiError } from "@/api/client";
import { LoadFailed, RecordPending } from "@/components/shared/LoadFailed";
import CustomerForm from "@/pages/CustomerForm";
import CustomerView from "@/pages/CustomerView";
import ExpenseForm from "@/pages/ExpenseForm";
import InvoiceForm from "@/pages/InvoiceForm";
import InvoiceView from "@/pages/InvoiceView";
import ProductForm from "@/pages/ProductForm";
import QuoteForm from "@/pages/QuoteForm";
import QuoteView from "@/pages/QuoteView";

const RETRY = "Could not load this page. Check your connection and try again.";
const nothing = () => {};

/** The page as it is before any answer has come. */
const first = (path: string, url: string, page: ReactNode) =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path={path} element={page} />
      </Routes>
    </MemoryRouter>,
  );

describe("a record that does not come", () => {
  test("is not there: the page of a wrong address", () => {
    const page = renderToStaticMarkup(<LoadFailed error={new ApiError("Not found", 404)} />);
    expect(page).toContain("404");
    expect(page).not.toContain(RETRY);
  });

  test("could not be read: a way to try again", () => {
    for (const error of [
      new TypeError("Failed to fetch"),
      new ApiError("Request failed", 502),
      new ApiError("Request failed", 404),
      new ApiError("Forbidden", 403),
      undefined,
    ]) {
      const page = renderToStaticMarkup(<LoadFailed error={error} />);
      expect(page).toContain(RETRY);
      expect(page).toContain("Retry</button>");
    }
  });

  test("is waited for until then", () => {
    expect(renderToStaticMarkup(<RecordPending error={null} />)).toContain('role="status"');
    expect(renderToStaticMarkup(<RecordPending error={new TypeError()} />)).toContain(RETRY);
  });
});

describe("before the record is there", () => {
  const pages: [string, string, string, () => ReactNode][] = [
    [
      "customer",
      "/customers/:id/edit",
      "/customers/a1/edit",
      () => <CustomerForm onSave={nothing} />,
    ],
    ["product", "/products/:id", "/products/a1", () => <ProductForm onSave={nothing} />],
    ["expense", "/expenses/:id", "/expenses/a1", () => <ExpenseForm onSave={nothing} />],
    [
      "repeating expense",
      "/expenses/recurring/:id",
      "/expenses/recurring/a1",
      () => <ExpenseForm onSave={nothing} schedule />,
    ],
    ["invoice", "/invoices/:id/edit", "/invoices/a1/edit", () => <InvoiceForm onSave={nothing} />],
    ["quote", "/quotes/:id/edit", "/quotes/a1/edit", () => <QuoteForm />],
    ["new invoice", "/invoices/new", "/invoices/new", () => <InvoiceForm onSave={nothing} />],
    ["new quote", "/quotes/new", "/quotes/new", () => <QuoteForm />],
    ["new pro forma", "/quotes/new", "/quotes/new?kind=proforma", () => <QuoteForm />],
    ["invoice page", "/invoices/:id", "/invoices/a1", () => <InvoiceView onBack={nothing} />],
    ["quote page", "/quotes/:id", "/quotes/a1", () => <QuoteView />],
    ["customer page", "/customers/:id", "/customers/a1", () => <CustomerView />],
  ];
  for (const [name, path, url, page] of pages) {
    test(`${name}: nothing to fill in or to click`, () => {
      const html = first(path, url, page());
      expect(html).toContain('role="status"');
      expect(html).not.toMatch(/<(form|input|button)/);
    });
  }

  test("a new customer, product or expense waits for nothing", () => {
    expect(first("/customers/new", "/customers/new", <CustomerForm onSave={nothing} />)).toContain(
      "<form",
    );
    expect(first("/products/new", "/products/new", <ProductForm onSave={nothing} />)).toContain(
      "<form",
    );
    expect(first("/expenses/new", "/expenses/new", <ExpenseForm onSave={nothing} />)).toContain(
      "<form",
    );
  });
});
