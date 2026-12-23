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
import { timeTrackerMigrations } from "../plugins/time-tracker/migrations";
import {
  createEntry,
  createInvoiceFromUnbilled,
  createProject,
  listEntries,
} from "../plugins/time-tracker/service";
import { createToken } from "../services/api-token.service";
import { createCustomer } from "../services/customer.service";
import { createExpense, getExpense, listExpenses } from "../services/expense.service";
import {
  copyLines,
  createConsolidated,
  createCreditNote,
  createInvoice,
  deleteInvoice,
  getInvoice,
  markSent,
  permanentlyDeleteInvoice,
  publishInvoice,
  restoreInvoice,
  updateInvoice,
} from "../services/invoice.service";
import { applyLateFees } from "../services/late-fee.service";
import { renderInvoiceHtml } from "../services/pdf.service";
import {
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  getQuote,
  listQuoteInstalments,
  listQuotes,
} from "../services/quote.service";
import { createRecurring } from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition } from "../services/tax.service";
import { createTemplate } from "../services/template.service";
import { round2 } from "../utils/currency";
import { moveWithIssueDate, todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-merged-drafts.db";
const admin = { userId: "admin-user-1", isAdmin: true };
let app: Hono;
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
  app = createApp();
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
  const fees = getInvoice(invoiceId)!.items.filter((item) => item.is_late_fee);
  const fee = fees.reduce((total, item) => total + item.line_total, 0);
  if (rows.some((r) => r.kind === "group-header"))
    expect(sum("group-subtotal")).toBe(round2(subtotal - fee));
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

  describe("a late fee", () => {
    // The merged invoices of the other tests are drafts, which get no fee.
    const late = (template_id: string) => {
      const { id } = merge(october(), november());
      markSent(id);
      getDb().run(
        "UPDATE invoices SET template_id = ?, status = 'overdue', due_date = '2026-11-30' WHERE id = ?",
        [template_id, id],
      );
      updateSettings({
        late_fee_enabled: "true",
        late_fee_type: "fixed",
        late_fee_value: "25",
        late_fee_grace_days: "0",
        late_fee_frequency: "once",
      });
      expect(applyLateFees()).toBe(1);
      updateSettings({ late_fee_enabled: "false" });
      return id;
    };

    test("after the drafts and under none of them, in every template", () => {
      for (const { id, name } of templates()) {
        expect(printed(late(id))).toEqual([
          "# 05.10.2026",
          "Design",
          "Hosting",
          "= 229.97",
          "# 05.11.2026",
          "Support",
          "= 80",
          name === "DIN 5008" ? "Verzugsgebühr" : "Late payment fee",
        ]);
      }
    });

    test("in a template without a place for it, as one list", () => {
      const row = "<tr><td>{{description}}</td><td>{{formatted_line_total}}</td></tr>";
      const old = createTemplate({
        name: "Ours",
        html_content: `<table><tbody>{{#consolidated}}{{#sources}}
          <tr class="group-header"><td>{{invoice_number}}</td></tr>{{#items}}${row}{{/items}}
          <tr class="group-subtotal"><td>{{formatted_subtotal}}</td></tr>{{/sources}}{{/consolidated}}
          {{^consolidated}}{{#items}}${row}{{/items}}{{/consolidated}}</tbody></table>`,
      });
      expect(printed(late(old.id))).toEqual(["Design", "Hosting", "Support", "Late payment fee"]);
      const merged = merge(october(), november());
      getDb().run("UPDATE invoices SET template_id = ? WHERE id = ?", [old.id, merged.id]);
      expect(printed(merged.id).filter((row) => row.startsWith("#"))).toHaveLength(2);
    });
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

  test("net prices when only some were entered with tax, and a credit note takes back every cent", () => {
    const gst = createTaxDefinition({ name: "GST", rate: 5 }).id;
    const qst = createTaxDefinition({ name: "QST", rate: 9.975 }).id;
    const both = { ...line("Both", 1.03), taxes: [gst, qst].map((tax_id) => ({ tax_id })) };
    const gross = draft({ prices_include_tax: true, items: [line("Gross", 1.03, 1, 19), both] });
    const merged = merge(gross, draft({ items: [line("Net", 0.33, 1, 19)] }));
    // As if the lines had been typed in on an invoice without tax in its prices.
    const same = getInvoice(draft({ items: copyLines(merged) }))!;
    for (const [i, item] of merged.items.entries()) {
      const { line_total, tax_amount, taxes } = same.items[i];
      expect(item).toMatchObject({
        line_total,
        tax_amount,
        taxes: taxes.map((tax) => ({ tax_amount: tax.tax_amount })),
      });
    }
    expect(merged.total).toBe(same.total);
    markSent(merged.id);
    const note = createCreditNote(merged.id);
    expect(note.success && note.data.total).toBe(-merged.total);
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

  test("with the notes of all its drafts it can still be saved, and so can a quote made from it", async () => {
    const notes = ["a", "b", "c", "d"].map((letter) => letter.repeat(2000));
    const { id } = merge(...notes.map((text) => draft({ notes: text })));
    const owner = getDb().query("SELECT id FROM users WHERE is_admin = 1").get() as { id: string };
    const { token } = createToken(owner.id, "merged notes", []);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(`/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: ((await res.json()) as { data?: any }).data };
    };
    const quote = (await call("POST", `/invoices/${id}/duplicate-as-quote`)).data;
    for (const path of [`/invoices/${id}`, `/quotes/${quote.id}`]) {
      const { data } = await call("GET", path);
      expect(data.notes).toBe(notes.join("\n\n"));
      const saved = await call("PUT", path, data);
      expect(saved.status).toBe(200);
      expect(saved.data).toMatchObject({ notes: data.notes, total: data.total });
      expect((await call("PUT", path, { ...data, notes: "x".repeat(10_001) })).status).toBe(400);
    }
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

describe("the work billed on merged drafts", () => {
  /** A draft made from a quote, with tracked time and a re-billed expense on it. */
  function billedDraft() {
    const { id: quote } = createQuote({
      customer_id: customerId,
      issue_date: "2026-10-01",
      items: [line("Quoted", 40)],
    });
    const converted = convertToInvoice(quote);
    if (!converted.success) throw new Error(converted.error);
    const id = converted.data.invoice_id;
    const { id: expense } = createExpense({
      expense_date: "2026-10-01",
      amount: 5,
      customer_id: customerId,
      is_billable: 1,
    });
    getDb().run("UPDATE expenses SET billed_invoice_id = ? WHERE id = ?", [id, expense]);
    return { id, quote, expense, time: trackedTime(id) };
  }

  function trackedTime(invoiceId: string) {
    const project = createProject({ name: "Billed", customer_id: customerId, default_rate: 60 });
    const { id } = createEntry(admin.userId, {
      project_id: project.id,
      started_at: "2026-10-01T10:00:00.000Z",
      duration_seconds: 3600,
    });
    getDb().run("UPDATE tt_time_entries SET is_billed = 1, invoice_id = ? WHERE id = ?", [
      invoiceId,
      id,
    ]);
    return id;
  }

  /** On which invoice the app shows each piece of the work, or "open" when it can be billed. */
  function shown(work: ReturnType<typeof billedDraft>) {
    const time = listEntries(admin).find((entry) => entry.id === work.time)!;
    const quote = getQuote(work.quote)!;
    return {
      time: time.is_billed ? time.invoice_id : "open",
      expense: getExpense(work.expense)?.billed_invoice_id ?? "open",
      quote: quote.status === "converted" ? quote.converted_invoice_id : quote.status,
    };
  }
  const allOn = (id: string) => ({ time: id, expense: id, quote: id });
  const FREE = { time: "open", expense: "open", quote: "accepted" };

  const trash = (id: string) => expect(deleteInvoice(id)).toEqual({ success: true });
  const restore = (id: string) => expect(restoreInvoice(id)).toEqual({ success: true });
  const purge = (id: string) => expect(permanentlyDeleteInvoice(id)).toEqual({ success: true });

  test("goes along: the drafts are in the trash, the work is on the merged invoice", () => {
    const work = billedDraft();
    const other = november();
    const by = { id: null, name: "Ada" };
    const merged = createConsolidated(
      { customer_id: customerId, invoice_ids: [work.id, other] },
      by,
    );
    expect(shown(work)).toEqual(allOn(merged.id));
    for (const id of [work.id, other]) {
      expect(getInvoice(id)).toMatchObject({
        deleted_at: expect.any(String),
        merged_into: { id: merged.id, invoice_number: merged.invoice_number },
      });
      const log = getDb()
        .query("SELECT action, user_id, user_name FROM activity_log WHERE resource_id = ?")
        .all(id);
      expect(log).toContainEqual({ action: "trashed", user_id: null, user_name: "Ada" });
    }
    expect(merged.merged_into).toBeNull();
    // Listed there too, not only on the pages of the records.
    const listed = listExpenses({ page: 1, limit: 100 }).items.find((e) => e.id === work.expense);
    expect(listed?.billed_invoice_id).toBe(merged.id);
    const quotes = listQuotes({ page: 1, limit: 100 }).items.find((q) => q.id === work.quote);
    expect(quotes?.converted_invoice_id).toBe(merged.id);
  });

  test("stays there when a draft is deleted for good", () => {
    const work = billedDraft();
    const merged = merge(work.id, november());
    purge(work.id);
    expect(shown(work)).toEqual(allOn(merged.id));
    // And is open again when the merged invoice is gone as well.
    trash(merged.id);
    expect(shown(work)).toEqual({ ...allOn(merged.id), time: "open" });
    purge(merged.id);
    expect(shown(work)).toEqual(FREE);
  });

  test("follows the merged invoice into the trash and back", () => {
    const work = billedDraft();
    const merged = merge(work.id, november());
    trash(merged.id);
    expect(shown(work)).toEqual({ ...allOn(merged.id), time: "open" });
    expect(getInvoice(work.id)?.merged_into).toBeNull();
    restore(merged.id);
    expect(shown(work)).toEqual(allOn(merged.id));
  });

  test("time billed elsewhere meanwhile stays where it is", () => {
    const work = billedDraft();
    const merged = merge(work.id, november());
    trash(merged.id);
    const again = createInvoiceFromUnbilled({ customer_id: customerId }, admin)!.invoice.id;
    expect(shown(work).time).toBe(again);
    restore(merged.id);
    expect(shown(work)).toEqual({ ...allOn(merged.id), time: again });
  });

  test("is back on a restored draft once the merged invoice is gone, in either order", () => {
    const first = billedDraft();
    const mergedFirst = merge(first.id, november());
    trash(mergedFirst.id);
    purge(mergedFirst.id);
    expect(shown(first)).toEqual({ ...allOn(first.id), time: "open" });
    restore(first.id);
    expect(shown(first)).toEqual(allOn(first.id));

    const second = billedDraft();
    const mergedSecond = merge(second.id, november());
    restore(second.id);
    expect(shown(second)).toEqual(allOn(mergedSecond.id));
    trash(mergedSecond.id);
    expect(shown(second)).toEqual(allOn(second.id));
    purge(mergedSecond.id);
    expect(shown(second)).toEqual(allOn(second.id));
    // Like any draft then.
    trash(second.id);
    purge(second.id);
    expect(shown(second)).toEqual(FREE);
  });

  test("all the same when a merged draft is merged again", () => {
    const levels = () => {
      const work = billedDraft();
      const inner = merge(work.id, november());
      return { work, inner: inner.id, outer: merge(inner.id, october()).id };
    };
    const a = levels();
    expect(shown(a.work)).toEqual(allOn(a.outer));
    expect(getInvoice(a.work.id)?.merged_into?.id).toBe(a.outer);
    trash(a.outer);
    expect(shown(a.work)).toEqual({ ...allOn(a.outer), time: "open" });
    restore(a.inner);
    expect(shown(a.work)).toEqual(allOn(a.inner));
    restore(a.outer);
    expect(shown(a.work)).toEqual(allOn(a.outer));

    // The level between goes first, then the draft.
    const b = levels();
    purge(b.inner);
    expect(shown(b.work)).toEqual(allOn(b.outer));
    expect(getInvoice(b.work.id)?.merged_into?.id).toBe(b.outer);
    expect(getInvoice(b.outer)?.consolidation?.sources.map((s) => s.issue_date)).toEqual([
      todayIso(), // converted from the quote today
      "2026-11-05",
      "2026-10-05",
    ]);
    trash(b.outer);
    expect(shown(b.work).time).toBe("open");
    restore(b.outer);
    expect(shown(b.work)).toEqual(allOn(b.outer));
    purge(b.work.id);
    expect(shown(b.work)).toEqual(allOn(b.outer));

    // The draft goes first, then the level between.
    const c = levels();
    purge(c.work.id);
    purge(c.inner);
    expect(shown(c.work)).toEqual(allOn(c.outer));

    // Everything above the draft goes, and the draft comes back.
    const d = levels();
    trash(d.outer);
    purge(d.outer);
    purge(d.inner);
    restore(d.work.id);
    expect(shown(d.work)).toEqual(allOn(d.work.id));
  });

  test("the instalments of a quote, each with its own amount", () => {
    const { id: quote } = createQuote({
      customer_id: customerId,
      issue_date: "2026-10-01",
      items: [line("Quoted", 1000)],
    });
    const converted = convertQuoteToInvoices(quote, [
      { value: 30, unit: "percent", due_offset_days: 0 },
      { value: 70, unit: "percent", due_offset_days: 30 },
    ]);
    if (!converted.success) throw new Error(converted.error);
    const [first, second] = converted.data.invoices.map((invoice) => invoice.id);
    const merged = merge(first, second);
    const instalments = () =>
      listQuoteInstalments(quote).map((i) => [i.invoice_id, i.invoice_number, i.status, i.total]);
    const onMerged = [
      [merged.id, merged.invoice_number, "draft", 300],
      [merged.id, merged.invoice_number, "draft", 700],
    ];
    expect(instalments()).toEqual(onMerged);
    purge(first);
    expect(instalments()).toEqual(onMerged);
    expect(getQuote(quote)?.converted_invoice_id).toBe(merged.id);
    // The other one is still a draft of its own.
    trash(merged.id);
    purge(merged.id);
    restore(second);
    expect(instalments()).toEqual([[second, getInvoice(second)!.invoice_number, "draft", 700]]);
    expect(getQuote(quote)).toMatchObject({ status: "converted", converted_invoice_id: second });
  });

  test("from before the update: the drafts were open, and deleting one set its time free", () => {
    const db = getDb();
    const up = (version: number) => {
      for (const trigger of ["trashed", "restored", "purged"]) {
        db.run(`DROP TRIGGER IF EXISTS tt_invoice_${trigger}`);
      }
      timeTrackerMigrations.find((m) => m.version === version)!.up(db);
    };
    const [open, trashed, free] = [billedDraft(), billedDraft(), billedDraft()];
    const merged = merge(open.id, trashed.id);
    db.run("UPDATE invoices SET deleted_at = NULL WHERE id IN (?, ?)", [open.id, trashed.id]);
    up(2);
    trash(trashed.id);
    trash(free.id);
    expect(shown(trashed).time).toBe("open");
    up(3);
    expect([open, trashed].map(shown)).toEqual([allOn(merged.id), allOn(merged.id)]);
    expect(shown(free).time).toBe("open");
    trash(merged.id);
    expect(shown(open)).toEqual(allOn(open.id));
    expect(shown(trashed)).toEqual({ ...allOn(merged.id), time: "open" });
  });

  test("a draft that a recurring invoice copies stays open", async () => {
    const template = october();
    createRecurring({
      customer_id: customerId,
      template_invoice_id: template,
      frequency: "monthly",
      next_run_date: "2030-01-01",
    });
    const merged = merge(template, november());
    expect(getInvoice(template)).toMatchObject({
      deleted_at: null,
      merged_into: { id: merged.id },
    });
  });

  test("a draft in the trash can't be merged", () => {
    const gone = october();
    trash(gone);
    expect(() => merge(gone, november())).toThrow("Invoice 1 was not found");
  });
});

test("the public page says nothing about the drafts", async () => {
  const first = october({ notes: "For the third floor" });
  const merged = merge(first, november());
  edit(merged.id, [line("Everything", 300)]);
  markSent(merged.id);
  const token = publishInvoice(merged.id)?.share_token;
  const res = await app.request(`/api/v1/public/invoices/${token}`);
  const text = await res.text();
  expect(res.status).toBe(200);
  expect(text).toContain("Everything");
  for (const secret of ["DRAFT-", "Hosting", first, "merged_into", "consolidation"]) {
    expect(text).not.toContain(secret);
  }
});
