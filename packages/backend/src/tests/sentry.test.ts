import { expect, test } from "bun:test";
import { scrubEvent } from "../utils/sentry";

const token = "k3Jx_9aQ-tR7pLmW2vZc";

/** What is left of a request body. */
const body = (data: unknown): unknown =>
  scrubEvent({ type: undefined, request: { data } }).request?.data;

test("an error report holds the names of the fields that were sent, not what was in them", () => {
  const sent = {
    name: "Ayşe Yılmaz",
    iban: "TR330006100519786457841326",
    currency: "EUR",
    status: "sent",
    notes: null,
    extra_emails: ["ayse@example.com"],
    items: [{ description: "Therapy session", quantity: 2, type: "service, for Ayşe" }],
  };
  const names = {
    name: "[redacted]",
    iban: "[redacted]",
    currency: "EUR",
    status: "sent",
    notes: null,
    extra_emails: ["[redacted]"],
    items: [{ description: "[redacted]", quantity: "[redacted]", type: "[redacted]" }],
  };
  expect(body(sent)).toEqual(names);
  expect(body(JSON.stringify(sent))).toEqual(names);
  expect(body("a=1")).toBe("[redacted]");
});

test("no link that opens a document, no address and no session leaves the server", () => {
  const event = scrubEvent({
    type: undefined,
    transaction: `GET /api/v1/public/invoices/${token}`,
    request: {
      method: "GET",
      url: `https://bills.example.com/api/v1/public/invoices/${token}/pdf?email=a@example.com`,
      query_string: "email=a@example.com&lang=de",
      cookies: { token: "session" },
      headers: { cookie: "token=session", authorization: "Bearer x", "user-agent": "Safari" },
    },
    user: { id: "u1", email: "a@example.com", username: "ayse", ip_address: "192.0.2.1" },
  });
  expect(event.transaction).toBe("GET /api/v1/public/invoices/:id");
  expect(event.request).toEqual({
    method: "GET",
    url: "https://bills.example.com/api/v1/public/invoices/:id/pdf",
    query_string: "email&lang",
    headers: { "user-agent": "Safari" },
  });
  expect(event.user).toEqual({ id: "u1" });
  // A link from the customer portal: the document's id and a signature.
  const signed = `0123456789abcdef0123456789abcdef.${token}${token}abc`;
  for (const path of [`invoices/${signed}`, `quotes/${signed}/accept`]) {
    const { request, transaction } = scrubEvent({
      type: undefined,
      transaction: `POST /api/v1/public/${path}`,
      request: { url: `https://bills2.example-company.com/api/v1/public/${path}` },
    });
    const left = `/api/v1/public/${path.replace(signed, ":id")}`;
    expect(transaction).toBe(`POST ${left}`);
    expect(request?.url).toBe(`https://bills2.example-company.com${left}`);
  }
  const route = "https://bills.example.com/api/v1/outgoing-webhooks";
  expect(scrubEvent({ type: undefined, request: { url: route } }).request?.url).toBe(route);
});

test("the steps before an error keep what kind they were", () => {
  const { breadcrumbs } = scrubEvent({
    type: undefined,
    breadcrumbs: [
      {
        category: "console",
        level: "log",
        message: "sent to a@example.com",
        data: { logger: "a" },
      },
      {
        category: "http",
        type: "http",
        data: { method: "POST", status_code: 500, url: "https://hooks.slack.com/services/T0/B0/x" },
      },
    ],
  });
  expect(breadcrumbs).toEqual([
    { category: "console", level: "log", data: { logger: "[redacted]" } },
    {
      category: "http",
      type: "http",
      data: { method: "POST", status_code: 500, url: "https://hooks.slack.com" },
    },
  ]);
});
