import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import { scrubReport } from "@/lib/error-report";

const id = "0123456789abcdef0123456789abcdef";
const link = `${id}.k3Jx_9aQ-tR7pLmW2vZck3Jx_9aQ-tR7pLmW2vZck3J`;
const site = "https://bills2.example-company.com";

test("no link that opens a document is in an error report of the browser", () => {
  const event = scrubReport({
    type: undefined,
    transaction: `/invoice/${link}`,
    request: {
      url: `${site}/invoice/${link}?email=a@example.com`,
      headers: { Referer: `${site}/portal/${id}` },
    },
    user: { id: "u1", email: "a@example.com", username: "ayse" },
    breadcrumbs: [
      { category: "fetch", data: { method: "GET", url: `/api/v1/public/quotes/${link}/accept` } },
      {
        category: "navigation",
        data: { from: `/portal/${id}`, to: "/reports/currency-breakdown" },
      },
      { category: "ui.click", message: "button" },
    ],
  });
  expect(event).toEqual({
    type: undefined,
    transaction: "/invoice/:id",
    request: { url: `${site}/invoice/:id`, headers: { Referer: `${site}/portal/:id` } },
    user: { id: "u1" },
    breadcrumbs: [
      { category: "fetch", data: { method: "GET", url: "/api/v1/public/quotes/:id/accept" } },
      { category: "navigation", data: { from: "/portal/:id", to: "/reports/currency-breakdown" } },
      { category: "ui.click", message: "button" },
    ],
  });
});

test("two ids in a row, and one right after the host, both go", () => {
  const scrub = (transaction: string) => scrubReport({ type: undefined, transaction }).transaction;
  expect(scrub(`/customers/${id}/${id}`)).toBe("/customers/:id/:id");
  expect(scrub(`/${id}/${id}/edit`)).toBe("/:id/:id/edit");
  expect(scrub(`${site}/${id}`)).toBe(`${site}/:id`);
  expect(scrub(`${site}/`)).toBe(`${site}/`);
});

// Safari reads a lookbehind only since 16.4. On an older iPhone one of them in the main file is a
// syntax error while the app loads, and every page stays white.
test("no lookbehind in what the browser gets", async () => {
  const src = join(import.meta.dir, "..");
  const found: string[] = [];
  for await (const file of new Glob("**/*.{ts,tsx}").scan(src)) {
    if (file.startsWith("tests/")) continue;
    if (/\(\?<[=!]/.test(await Bun.file(join(src, file)).text())) found.push(file);
  }
  expect(found).toEqual([]);
});
