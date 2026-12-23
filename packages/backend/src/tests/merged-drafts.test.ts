// Several drafts merged into one: what the merged invoice prints and keeps,
// where the drafts go, and what happens to the work that was billed on them.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import "../plugins"; // registers time-tracker so its migrations run
import { runPluginMigrations } from "../plugins/runner";
import { createCustomer } from "../services/customer.service";
import {
  createConsolidated,
  createInvoice,
  deleteInvoice,
  getInvoice,
  permanentlyDeleteInvoice,
  updateInvoice,
} from "../services/invoice.service";
import { renderInvoiceHtml } from "../services/pdf.service";
import { updateSettings } from "../services/settings.service";
import { moveWithIssueDate, todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-merged-drafts.db";
let _app: Hono;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  updateSettings({ date_format: "DD.MM.YYYY" });
  _app = createApp();
  customerId = createCustomer({ name: "Merged Co" }).id;
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

type Draft = Partial<Parameters<typeof createInvoice>[0]>;

const line = (description: string, unit_price: number, quantity = 1, tax_rate = 0) => ({
  description,
  quantity,
  unit_price,
  tax_rate,
});

function draft(extra: Draft = {}) {
  return createInvoice({
    customer_id: customerId,
    issue_date: "2026-10-01",
    items: [line("Work", 100)],
    ...extra,
  }).id;
}

const merge = (...ids: string[]) =>
  createConsolidated({ customer_id: customerId, invoice_ids: ids });

const october = (extra: Draft = {}) =>
  draft({
    issue_date: "2026-10-05",
    items: [line("Design", 100, 2), line("Hosting", 9.99, 3)],
    ...extra,
  });
const november = (extra: Draft = {}) =>
  draft({ issue_date: "2026-11-05", items: [line("Support", 80)], ...extra });

/** The rows of an invoice's table as its page prints them, with the amount in the last cell. */
function printedRows(html: string) {
  const table = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
  return [...table.matchAll(/<tr(?: class="([^"]*)")?>([\s\S]*?)<\/tr>/g)].map(([, kind, row]) => {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) =>
      cell
        .replace(/<div class="meta-line">.*?<\/div>|<[^>]*>|&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    const amount = Number(cells.at(-1)?.replace(/[^\d.-]/g, ""));
    return { kind: kind ?? "line", text: cells[0], amount };
  });
}

/** Headings, lines and subtotals of the printed table, and a check that they add up. */
function printed(invoiceId: string) {
  const rows = printedRows(renderInvoiceHtml(invoiceId) ?? "").filter(
    (r) => r.kind !== "empty-row",
  );
  const sum = (kind: string) =>
    Math.round(100 * rows.reduce((s, r) => s + (r.kind === kind ? r.amount : 0), 0)) / 100;
  const { subtotal } = getInvoice(invoiceId)!;
  expect(sum("line")).toBe(subtotal);
  if (rows.some((r) => r.kind === "group-header")) expect(sum("group-subtotal")).toBe(subtotal);
  return rows.map((r) =>
    r.kind === "group-header" ? `# ${r.text}` : r.kind === "line" ? r.text : `= ${r.amount}`,
  );
}

const edit = (id: string, items: ReturnType<typeof line>[]) =>
  updateInvoice(id, { customer_id: customerId, issue_date: "2026-12-01", items });

const deleteForGood = (id: string) => {
  deleteInvoice(id);
  expect(permanentlyDeleteInvoice(id)).toEqual({ success: true });
};

describe("a merged invoice prints", () => {
  const templates = () =>
    getDb().query("SELECT id, name FROM templates WHERE type = 'builtin'").all() as {
      id: string;
      name: string;
    }[];

  test("its lines under the dates of the drafts, in every template", () => {
    expect(templates()).toHaveLength(5);
    for (const { id: template_id } of templates()) {
      const merged = merge(october({ template_id }), november({ template_id }));
      getDb().run("UPDATE invoices SET template_id = ? WHERE id = ?", [template_id, merged.id]);
      expect(printed(merged.id)).toEqual([
        "# 05.10.2026",
        "Design",
        "Hosting",
        "= 229.97",
        "# 05.11.2026",
        "Support",
        "= 80",
      ]);
    }
  });

  test("its own lines once somebody changed it, a draft, or deleted the drafts", () => {
    for (const { id: template_id } of templates()) {
      const merged = () => {
        const drafts = [october(), november()];
        const { id } = merge(...drafts);
        getDb().run("UPDATE invoices SET template_id = ? WHERE id = ?", [template_id, id]);
        return { id, drafts };
      };
      const edited = merged();
      edit(edited.id, [line("Design", 100, 2), line("Support", 90)]);
      expect(printed(edited.id)).toEqual(["Design", "Support"]);

      const kept = merged();
      getDb().run("UPDATE invoice_items SET description = 'Other' WHERE invoice_id = ?", [
        kept.drafts[1],
      ]);
      expect(printed(kept.id)).toEqual(["Design", "Hosting", "Support"]);

      const alone = merged();
      for (const id of alone.drafts) deleteForGood(id);
      expect(printed(alone.id)).toEqual(["Design", "Hosting", "Support"]);
    }
  });

  test("the service date or period of a draft, and the number somebody gave it", () => {
    const merged = merge(
      october({ service_date: "2026-09-30" }),
      november({ service_period_start: "2026-11-01", service_period_end: "2026-11-30" }),
      draft({ invoice_number: "A-17", issue_date: "2026-12-02" }),
    );
    expect(printed(merged.id).filter((row) => row.startsWith("#"))).toEqual([
      "# 30.09.2026",
      "# 01.11.2026 - 30.11.2026",
      "# A-17 · 02.12.2026",
    ]);
  });

  test("drafts of the same day in one group, and no heading for a single group", () => {
    const again = draft({ issue_date: "2026-10-05", items: [line("Training", 50)] });
    expect(printed(merge(october(), november(), again).id)).toEqual([
      "# 05.10.2026",
      "Design",
      "Hosting",
      "Training",
      "= 279.97",
      "# 05.11.2026",
      "Support",
      "= 80",
    ]);
    const sameDay = merge(october(), october());
    expect(printed(sameDay.id)).toEqual(["Design", "Hosting", "Design", "Hosting"]);
  });

  test("a price changed by a cent in its group, which adds up with it", () => {
    const merged = merge(october(), november());
    edit(merged.id, [line("Design", 100, 2), line("Hosting", 10, 3), line("Support", 80)]);
    expect(printed(merged.id)).toEqual([
      "# 05.10.2026",
      "Design",
      "Hosting",
      "= 230",
      "# 05.11.2026",
      "Support",
      "= 80",
    ]);
  });

  test("the drafts inside a merged draft that is merged again", () => {
    const inner = merge(october(), november());
    const merged = merge(inner.id, draft({ issue_date: "2026-12-02" }));
    expect(printed(merged.id).filter((row) => row.startsWith("#"))).toEqual([
      "# 05.10.2026",
      "# 05.11.2026",
      "# 02.12.2026",
    ]);
  });
});

describe("a merged draft keeps", () => {
  const terms: Draft = {
    due_date: "2026-10-15",
    service_date: "2026-09-30",
    cash_discount_type: "percentage",
    cash_discount_value: 2,
    cash_discount_days: 10,
    discount_type: "percentage",
    discount_value: 10,
    prices_include_tax: true,
    locale: "de-DE",
    payment_terms: "14 days",
    notes: "Thank you",
    tags: ["Retainer"],
    items: [line("Work", 119, 1, 19)],
  };
  const NOTHING = {
    due_date: null,
    service_date: null,
    service_period_start: null,
    service_period_end: null,
    cash_discount_type: null,
    cash_discount_value: 0,
    cash_discount_days: 0,
    discount_type: null,
    discount_value: 0,
    prices_include_tax: 0,
    template_id: null,
    locale: null,
    payment_terms: null,
    notes: null,
    tags: [],
  };

  test("what every draft has", () => {
    const { id: template_id } = getDb().query("SELECT id FROM templates LIMIT 1").get() as {
      id: string;
    };
    const merged = merge(
      draft({ ...terms, template_id }),
      // Other dates, but two weeks to pay as well.
      draft({ ...terms, template_id, issue_date: "2026-11-10", due_date: "2026-11-24" }),
    );
    expect(merged).toMatchObject({
      ...terms,
      items: [{ description: "Work" }, { description: "Work" }],
      issue_date: todayIso(),
      due_date: moveWithIssueDate("2026-01-15", "2026-01-01", todayIso()),
      prices_include_tax: 1,
      template_id,
      // 238.00 less 10%
      subtotal: 200,
      discount_amount: 20,
      tax_total: 34.2,
      total: 214.2,
    });
  });

  test("nothing the drafts differ in", () => {
    const other: Draft = {
      due_date: "2026-10-31",
      service_date: null,
      cash_discount_type: "percentage",
      cash_discount_value: 3,
      cash_discount_days: 10,
      discount_type: "percentage",
      discount_value: 5,
      prices_include_tax: false,
      locale: "fr-FR",
      payment_terms: "30 days",
    };
    const merged = merge(draft({ ...terms, notes: null, tags: [] }), draft(other));
    expect(merged).toMatchObject(NOTHING);
    expect(merge(draft(), draft())).toMatchObject(NOTHING);
    // The same number, but an amount off each draft, not a share.
    const fixed: Draft = { discount_type: "amount", discount_value: 10 };
    expect(merge(draft(fixed), draft(fixed))).toMatchObject({ discount_type: null, total: 200 });
  });

  test("the time the work took, from the earliest day to the latest", () => {
    const dates = (...drafts: Draft[]) => {
      const m = merge(...drafts.map((extra) => draft(extra)));
      return [m.service_date, m.service_period_start, m.service_period_end];
    };
    const period = { service_period_start: "2026-10-01", service_period_end: "2026-10-31" };
    expect(dates(period, { service_date: "2026-09-15" })).toEqual([
      null,
      "2026-09-15",
      "2026-10-31",
    ]);
    expect(dates(period, {})).toEqual([null, null, null]);
  });

  test("each note once and in order, and the tags of all drafts", () => {
    const merged = merge(
      draft({ notes: "Second floor", tags: ["Design"] }),
      draft({ notes: "Thank you", tags: ["design", "Retainer"] }),
      draft({ notes: "Second floor " }),
      // What merging wrote itself up to 0.7.1.
      draft({ notes: "Consolidated from DRAFT-1a2b3c, DRAFT-4d5e6f" }),
    );
    expect(merged.notes).toBe("Second floor\n\nThank you");
    expect(merged.tags).toEqual(["Design", "Retainer"]);
  });

  test("no discount when the request takes it off, and the tax that belongs to another", () => {
    const taxed = () =>
      draft({ ...terms, prices_include_tax: false, items: [line("A", 100, 1, 20)] });
    const merged = (discount: { discount_type: string | null; discount_value?: number }) => {
      const m = createConsolidated({
        customer_id: customerId,
        invoice_ids: [taxed(), taxed()],
        ...discount,
      });
      // The invoice prints these rows between its subtotal and its total.
      expect(m.tax_summary.reduce((sum, row) => sum + row.amount, 0)).toBe(m.tax_total);
      return [m.discount_amount, m.tax_total, m.total];
    };
    expect(merged({ discount_type: null })).toEqual([0, 40, 240]);
    expect(merged({ discount_type: "percentage", discount_value: 50 })).toEqual([100, 20, 120]);
    expect(merged({ discount_type: "amount", discount_value: 20 })).toEqual([20, 36, 216]);
  });
});
