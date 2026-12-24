import { expect, test } from "bun:test";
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
