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
