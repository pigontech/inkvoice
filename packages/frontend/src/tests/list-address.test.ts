import { afterEach, beforeEach, expect, test } from "bun:test";
import { changeListAddress, listPath, readListAddress, rememberList } from "@/lib/list-address";

const PLAIN = {
  page: 1,
  search: "",
  tags: [],
  kind: null,
  from: undefined,
  to: undefined,
  disputed: false,
  sort: null,
  customer: null,
};

test("reads the page, the search and the filters", () => {
  expect(readListAddress("page=3&search=meyer")).toEqual({ ...PLAIN, page: 3, search: "meyer" });
  expect(readListAddress("?tags=vip,new&kind=proforma&from=2026-01-01&to=2026-01-31")).toEqual({
    ...PLAIN,
    tags: ["vip", "new"],
    kind: "proforma",
    from: "2026-01-01",
    to: "2026-01-31",
  });
  expect(readListAddress("")).toEqual(PLAIN);
});

test("what makes no sense counts as left out", () => {
  for (const page of ["abc", "0", "-1", "1.5", "1e3", "", "99999999999999999999"]) {
    expect(readListAddress(`page=${page}`).page).toBe(1);
  }
  const wrong = "kind=invoice&from=yesterday&to=2026-02-30&tags=,";
  expect(readListAddress(wrong)).toEqual(PLAIN);
});

test("a change of the search or a filter goes back to page 1", () => {
  expect(changeListAddress("page=3", { search: "meyer" })).toBe("search=meyer");
  expect(changeListAddress("page=3&search=meyer", { tags: ["vip", "new"] })).toBe(
    "search=meyer&tags=vip%2Cnew",
  );
  expect(changeListAddress("page=3&search=meyer", { page: 4 })).toBe("page=4&search=meyer");
  // As another tab of the quote list does.
  expect(changeListAddress("page=3&search=meyer&kind=quote", {})).toBe("search=meyer&kind=quote");
});

test("changing invoice tabs keeps the filters and order but drops the page", () => {
  const query = "page=3&search=a%26b&customer_id=7&customer_name=A+%2B+B&tags=vip&disputed=true";
  const sort = { key: "total", direction: "desc" } as const;
  const sorted = changeListAddress(query, { sort });
  const paged = changeListAddress(sorted, { page: 2 });
  expect(readListAddress(paged)).toEqual({
    ...PLAIN,
    page: 2,
    search: "a&b",
    tags: ["vip"],
    disputed: true,
    customer: { id: "7", name: "A + B" },
    sort,
  });
  expect(changeListAddress(paged, {})).toBe(sorted);
  expect(changeListAddress(paged, { customer: null, disputed: false, sort: null })).toBe(
    "search=a%26b&tags=vip",
  );
});

test("removing a customer keeps the date range and order", () => {
  const query = "customer_id=7&from=2026-02-01&to=2026-02-28&sort=status&order=asc&page=3";
  expect(readListAddress(query).customer).toEqual({ id: "7", name: null });
  expect(changeListAddress(query, { customer: null })).toBe(
    "from=2026-02-01&to=2026-02-28&sort=status&order=asc",
  );
});

test("invoice order needs both a known column and a direction", () => {
  expect(readListAddress("sort=due_date&order=asc").sort).toEqual({
    key: "due_date",
    direction: "asc",
  });
  for (const query of ["sort=total", "order=asc", "sort=other&order=desc", "sort=total&order=up"]) {
    expect(readListAddress(query).sort).toBeNull();
    expect(changeListAddress(query, {})).toBe("");
  }
  expect(readListAddress("disputed=false&customer_name=Bob")).toEqual(PLAIN);
});

test("the plain list has a plain address, and parameters of others stay", () => {
  expect(changeListAddress("page=2", { page: 1 })).toBe("");
  const all = "search=a&tags=b&kind=quote&from=2026-01-01&to=2026-01-31&other=1";
  const none = { search: "", tags: [], kind: null, from: undefined, to: undefined };
  expect(changeListAddress(all, none)).toBe("other=1");
});

test("a search reads back as it was typed", () => {
  for (const search of ["meyer ", "a&b=c", "50%", "Müller + Söhne"]) {
    expect(readListAddress(changeListAddress("", { search })).search).toBe(search);
  }
});

const realStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
beforeEach(() => {
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    },
  });
});
afterEach(() => {
  if (realStorage) Object.defineProperty(globalThis, "sessionStorage", realStorage);
  else Reflect.deleteProperty(globalThis, "sessionStorage");
});

test("Back finds the list as it was left", () => {
  expect(listPath("/customers")).toBe("/customers");
  rememberList("/customers", "page=3&search=meyer");
  expect(listPath("/customers")).toBe("/customers?page=3&search=meyer");
  expect(listPath("/quotes/all")).toBe("/quotes/all");
  rememberList("/customers", "");
  expect(listPath("/customers")).toBe("/customers");
});

test("Back finds a list whose path says more than its name", () => {
  rememberList("/products", "page=2&search=design", "/products/service");
  expect(listPath("/products")).toBe("/products/service?page=2&search=design");
  rememberList("/products", "", "/products/goods");
  expect(listPath("/products")).toBe("/products/goods");
});
