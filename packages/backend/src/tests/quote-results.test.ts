import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  acceptQuote,
  convertQuoteToInvoices,
  convertToInvoice,
  countQuotes,
  createProformaFromQuote,
  createQuote,
  deleteQuote,
  getQuote,
  publishQuote,
  rejectQuote,
} from "../services/quote.service";
import { getQuoteResults, type QuoteResultsRow } from "../services/report.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

// Every expected number is worked out by hand from the quotes in the test.

const TEST_DB = "./data/test-quote-results.db";
let token: string;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "quoteresultstestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();

  initDatabase();
  runMigrations();
  await seed();
  const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  token = await signToken({ sub: admin.id, username: "admin", is_admin: true });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

beforeEach(() => {
  getDb().run("DELETE FROM quotes");
  // Without an email address, sending marks a quote as sent and emails nobody.
  customerId = createCustomer({ name: "Acme" }).id;
});

const api = (path: string, method = "GET") =>
  createApp().request(`/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });

interface QuoteOptions {
  currency?: string;
  issued?: string;
  until?: string | null;
}

function draft(
  total: number,
  { currency = "USD", issued = "2026-10-05", until = null }: QuoteOptions = {},
): string {
  return createQuote({
    customer_id: customerId,
    issue_date: issued,
    valid_until: until,
    currency,
    items: [{ description: "Work", quantity: 1, unit_price: total }],
  }).id;
}

/** Sent as the send dialog does it. */
async function sent(total: number, options?: QuoteOptions): Promise<string> {
  const id = draft(total, options);
  expect((await api(`/quotes/${id}/send`, "POST")).status).toBe(200);
  return id;
}

const OVER = { until: "2026-10-20" };

const row = (numbers: Partial<QuoteResultsRow>): QuoteResultsRow => ({
  currency: "USD",
  open_count: 0,
  open_total: 0,
  won_count: 0,
  won_total: 0,
  rejected_count: 0,
  rejected_total: 0,
  expired_count: 0,
  expired_total: 0,
  win_rate: null,
  win_rate_by_value: null,
  expired_unsent_count: 0,
  ...numbers,
});

/** Won 1,000 and 3,000, rejected 4,000, expired 2,000, open 500. */
async function workedExample() {
  convertToInvoice(await sent(1000));
  acceptQuote(await sent(3000));
  rejectQuote(await sent(4000));
  await sent(2000, OVER);
  await sent(500);
}

const EXAMPLE = row({
  open_count: 1,
  open_total: 500,
  won_count: 2,
  won_total: 4000,
  rejected_count: 1,
  rejected_total: 4000,
  expired_count: 1,
  expired_total: 2000,
  win_rate: 50,
  win_rate_by_value: 40,
});

describe("the numbers", () => {
  test("2 of 4 won is 50%, 4,000 of 10,000 is 40%, and the open quote is in neither", async () => {
    await workedExample();
    expect(getQuoteResults({})).toEqual([EXAMPLE]);
  });

  test("each currency has a row of its own, the one with the most quotes first", async () => {
    acceptQuote(await sent(700, { currency: "USD" }));
    acceptQuote(await sent(100, { currency: "EUR" }));
    rejectQuote(await sent(300, { currency: "EUR" }));
    expect(getQuoteResults({})).toEqual([
      row({
        currency: "EUR",
        won_count: 1,
        won_total: 100,
        rejected_count: 1,
        rejected_total: 300,
        win_rate: 50,
        win_rate_by_value: 25,
      }),
      row({
        currency: "USD",
        won_count: 1,
        won_total: 700,
        win_rate: 100,
        win_rate_by_value: 100,
      }),
    ]);
  });

  test("rates have one decimal: 1 of 3 is 33.3%, and 200 of 300 is 66.7%", async () => {
    acceptQuote(await sent(200));
    rejectQuote(await sent(50));
    rejectQuote(await sent(50));
    expect(getQuoteResults({})[0]).toMatchObject({ win_rate: 33.3, win_rate_by_value: 66.7 });
  });

  test("with only open quotes there is no rate, not one of 0%", async () => {
    await sent(500);
    expect(getQuoteResults({})).toEqual([row({ open_count: 1, open_total: 500 })]);
  });

  test("with only lost quotes the rate is 0%", async () => {
    rejectQuote(await sent(500));
    expect(getQuoteResults({})[0]).toMatchObject({ win_rate: 0, win_rate_by_value: 0 });
  });

  test("a quote of 0 counts, but gives no rate by value", async () => {
    acceptQuote(await sent(0));
    expect(getQuoteResults({})).toEqual([row({ won_count: 1, win_rate: 100 })]);
  });

  test("cents add up without a remainder", async () => {
    acceptQuote(await sent(0.1));
    acceptQuote(await sent(0.2));
    expect(getQuoteResults({})[0].won_total).toBe(0.3);
  });

  test("the total has the tax in it, and the options once the customer took them", async () => {
    const { id, items } = createQuote({
      customer_id: customerId,
      issue_date: "2026-10-05",
      currency: "USD",
      items: [
        { description: "Site", quantity: 1, unit_price: 100, tax_rate: 20 },
        { description: "Hosting", quantity: 1, unit_price: 50, tax_rate: 20, is_optional: true },
      ],
    });
    publishQuote(id);
    expect(getQuoteResults({})[0].open_total).toBe(120);
    acceptQuote(id, { option_ids: [items[1].id] });
    expect(getQuoteResults({})[0].won_total).toBe(180);
  });

  test("without a quote there is no row", () => {
    expect(getQuoteResults({})).toEqual([]);
  });
});

describe("which quotes count", () => {
  test("an open quote past its last day is expired, as in the list of quotes", async () => {
    const id = await sent(2000, { until: "2026-10-20" });
    // Its last day ends everywhere at noon UTC of the next one.
    expect(getQuoteResults({}, new Date("2026-10-21T11:59:00Z"))).toEqual([
      row({ open_count: 1, open_total: 2000 }),
    ]);
    expect(getQuoteResults({}, new Date("2026-10-21T12:00:00Z"))).toEqual([
      row({ expired_count: 1, expired_total: 2000, win_rate: 0, win_rate_by_value: 0 }),
    ]);
    expect(getQuote(id)?.status).toBe("expired");
    expect(countQuotes({}).by_status).toMatchObject({ sent: 0, expired: 1 });
  });

  test("a draft is left out, and one that expired unsent is only counted apart", async () => {
    acceptQuote(await sent(1000));
    draft(5000);
    draft(7000, OVER);
    expect(getQuoteResults({})).toEqual([
      row({
        won_count: 1,
        won_total: 1000,
        win_rate: 100,
        win_rate_by_value: 100,
        expired_unsent_count: 1,
      }),
    ]);
  });

  test("a currency with nothing but unsent expired drafts still says so", () => {
    draft(7000, OVER);
    expect(getQuoteResults({})).toEqual([row({ expired_unsent_count: 1 })]);
  });

  test("a draft shared by its link is open, and lost when it expires", () => {
    publishQuote(draft(500));
    publishQuote(draft(800, OVER));
    expect(getQuoteResults({})).toEqual([
      row({
        open_count: 1,
        open_total: 500,
        expired_count: 1,
        expired_total: 800,
        win_rate: 0,
        win_rate_by_value: 0,
      }),
    ]);
  });

  test("a quote that expired before the time of sending was kept counts as sent", async () => {
    const id = await sent(2000, OVER);
    getQuoteResults({});
    getDb().run("UPDATE quotes SET sent_at = NULL WHERE id = ?", [id]);
    expect(getQuoteResults({})[0]).toMatchObject({ expired_count: 1, expired_unsent_count: 0 });
  });

  test("a draft that was answered or invoiced counts without being sent", () => {
    acceptQuote(draft(100));
    convertToInvoice(draft(200));
    rejectQuote(draft(700));
    expect(getQuoteResults({})).toEqual([
      row({
        won_count: 2,
        won_total: 300,
        rejected_count: 1,
        rejected_total: 700,
        win_rate: 66.7,
        win_rate_by_value: 30,
      }),
    ]);
  });

  test("a quote in instalments is won once, with its whole total", async () => {
    const split = convertQuoteToInvoices(await sent(1000), [
      { value: 30, unit: "percent", due_offset_days: 14 },
      { value: 70, unit: "percent", due_offset_days: 30 },
    ]);
    expect(split.success).toBe(true);
    expect(getQuoteResults({})[0]).toMatchObject({ won_count: 1, won_total: 1000 });
  });

  test("a pro forma invoice is none, before and after it is invoiced", async () => {
    const proforma = createProformaFromQuote(await sent(1000));
    if (!proforma.success) throw new Error(proforma.error);
    expect((await api(`/quotes/${proforma.data.id}/send`, "POST")).status).toBe(200);
    expect(getQuoteResults({})).toEqual([row({ open_count: 1, open_total: 1000 })]);
    // The invoice makes the quote behind it won too: one deal, counted once.
    convertToInvoice(proforma.data.id);
    expect(getQuoteResults({})).toEqual([
      row({ won_count: 1, won_total: 1000, win_rate: 100, win_rate_by_value: 100 }),
    ]);
  });

  test("a quote in the trash is left out", async () => {
    await workedExample();
    const lost = await sent(9000);
    rejectQuote(lost);
    deleteQuote(lost);
    expect(getQuoteResults({})).toEqual([EXAMPLE]);
  });

  test("the period goes by the issue date, with its first and last day", async () => {
    await sent(1, { issued: "2026-09-30" });
    await sent(10, { issued: "2026-10-01" });
    await sent(100, { issued: "2026-10-31" });
    await sent(1000, { issued: "2026-11-01" });
    const open = (from?: string, to?: string) =>
      getQuoteResults({ date_from: from, date_to: to })[0].open_total;
    expect(open("2026-10-01", "2026-10-31")).toBe(110);
    expect(open("2026-10-01")).toBe(1110);
    expect(open(undefined, "2026-10-31")).toBe(111);
  });
});

describe("the API", () => {
  test("gives the rows of the period, and the CSV has the same numbers", async () => {
    await workedExample();
    await sent(70, { issued: "2026-11-01", currency: "EUR" });
    draft(7000, OVER);
    const period = "?date_from=2026-10-01&date_to=2026-10-31";
    const json = await api(`/reports/quote-results${period}`);
    expect(await json.json()).toEqual({
      success: true,
      data: [{ ...EXAMPLE, expired_unsent_count: 1 }],
    });

    const csv = await api(`/reports/quote-results/csv${period}`);
    expect(csv.headers.get("Content-Disposition")).toMatch(/quote-results-\d{4}-\d\d-\d\d\.csv/);
    expect((await csv.text()).split("\r\n")).toEqual([
      "Currency,Open,Open Total,Won,Won Total,Rejected,Rejected Total,Expired,Expired Total,Win Rate (%),Win Rate by Value (%),Expired Unsent",
      "USD,1,500,2,4000,1,4000,1,2000,50,40,1",
    ]);
  });
});
