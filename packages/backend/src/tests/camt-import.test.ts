// CAMT.053 import: the parser reads reference candidates, amount and value
// date from realistic (and namespaced) statements; the import matches them
// against open invoices, records payments for full-balance matches, skips
// duplicates on re-import, and only reports everything else.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { MAX_CAMT_BYTES, parseCamt053 } from "../plugins/camt-import/camt-parser";
import { importCamt } from "../plugins/camt-import/service";
import { setPluginEnabled } from "../plugins/settings";
import { createInvoice, finaliseForSending, getInvoice } from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-camt-import.db";
let app: Hono;
let token: string;
let customerId: string;

async function authed(path: string, opts: RequestInit = {}) {
  return app.request(
    new Request(`http://localhost${path}`, {
      ...opts,
      headers: { Authorization: `Bearer ${token}` },
    }),
  );
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "camtimporttestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "camtimporttestpass" }),
  });
  token = ((await res.json()) as any).data.token;

  setPluginEnabled("camt-import", true);
  customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Camt Co"]);
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

/** A paid, numbered invoice with the given total. */
function newInvoice(total = 100, currency = "USD") {
  const draft = createInvoice({
    customer_id: customerId,
    issue_date: "2026-09-04",
    due_date: "2026-09-18",
    currency,
    items: [{ description: "Work", quantity: 1, unit_price: total }],
  });
  finaliseForSending(draft.id);
  getDb().run("UPDATE invoices SET status = 'sent' WHERE id = ?", [draft.id]);
  return getInvoice(draft.id)!;
}

function paymentsFor(invoiceId: string) {
  return getDb()
    .query("SELECT amount, method, reference, payment_date FROM payments WHERE invoice_id = ?")
    .all(invoiceId) as Array<{
    amount: number;
    method: string;
    reference: string | null;
    payment_date: string;
  }>;
}

/** One Ntry booking, in the statement's own shape; prefix namespaces every tag. */
function txn(parts: {
  e2e?: string;
  pmtInf?: string;
  ustrd?: string;
  amt?: string;
  ccy?: string;
  val?: string;
  dir?: string;
  prefix?: string;
}) {
  const p = parts.prefix ?? "";
  const tag = (name: string, inner: string) => (inner ? `<${p}${name}>${inner}</${p}${name}>` : "");
  const ustrd = parts.ustrd ? `<${p}RmtInf>${tag("Ustrd", parts.ustrd)}</${p}RmtInf>` : "";
  // The booking amount carries the currency as an attribute, like real files.
  const amt =
    parts.amt !== undefined ? `<${p}Amt Ccy="${parts.ccy ?? "USD"}">${parts.amt}</${p}Amt>` : "";
  const val = parts.val ? `<${p}ValDt>${tag("Dt", parts.val)}</${p}ValDt>` : "";
  const dir = tag("CdtDbtInd", parts.dir ?? "CRDT");
  const refs = tag("PmtInfId", parts.pmtInf ?? "") + tag("EndToEndId", parts.e2e ?? "") + ustrd;
  return `<${p}Ntry>${dir}${amt}${val}<${p}NtryDtls><${p}TxDtls>${refs}</${p}TxDtls></${p}NtryDtls></${p}Ntry>`;
}

function document(...txns: string[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt><Stmt>${txns.join("")}</Stmt></BkToCstmrStmt>
</Document>`;
}

describe("the CAMT.053 parser", () => {
  test("reads references, amount and the value date, prefixed or not", () => {
    const parsed = parseCamt053(
      document(
        txn({ e2e: "RE-1", amt: "100.00", ccy: "EUR", val: "20261215" }),
        txn({
          prefix: "ns1:",
          ustrd: "Rechnung RE-2 bitte",
          amt: "50",
          ccy: "CHF",
          val: "2026-12-16",
        }),
      ),
    );
    expect("transactions" in parsed).toBe(true);
    if (!("transactions" in parsed)) return;
    expect(parsed.transactions).toEqual([
      { refs: ["RE-1"], amount: 100, currency: "EUR", date: "2026-12-15", incomplete: false },
      {
        refs: ["Rechnung RE-2 bitte"],
        amount: 50,
        currency: "CHF",
        date: "2026-12-16",
        incomplete: false,
      },
    ]);
  });

  test("refuses files that are not statements", () => {
    expect(parseCamt053("<html></html>")).toEqual({
      error: "This does not look like a CAMT.053 file",
    });
    expect(parseCamt053(document())).toEqual({
      error: "No incoming (CRDT) bookings found in this file",
    });
    expect(MAX_CAMT_BYTES).toBe(5 * 1024 * 1024);
  });

  test("only incoming bookings count", () => {
    const parsed = parseCamt053(
      document(
        txn({ e2e: "OUT-1", amt: "100", ccy: "USD", val: "20261215", dir: "DBIT" }),
        txn({ e2e: "IN-1", amt: "50", ccy: "USD", val: "20261216" }),
      ),
    );
    expect("transactions" in parsed).toBe(true);
    if (!("transactions" in parsed)) return;
    expect(parsed.transactions.map((t) => t.refs[0])).toEqual(["IN-1"]);
  });

  test("reads a booking as banks write it: no reference given, a timestamp for the date", () => {
    const entry = (extra = "") => `<Ntry>
      <Amt Ccy="EUR">1190.00</Amt><CdtDbtInd>CRDT</CdtDbtInd>${extra}<Sts><Cd>BOOK</Cd></Sts>
      <BookgDt><DtTm>2026-12-15T09:30:00+01:00</DtTm></BookgDt>
      <NtryDtls><TxDtls>
        <Refs><EndToEndId>NOTPROVIDED</EndToEndId></Refs><Amt Ccy="USD">1300.00</Amt>
        <RmtInf><Ustrd>RE-3 Muster &amp; Co</Ustrd></RmtInf>
      </TxDtls></NtryDtls>
    </Ntry>`;
    expect(parseCamt053(document(entry()))).toEqual({
      transactions: [
        {
          refs: ["RE-3 Muster & Co"],
          amount: 1190,
          currency: "EUR",
          date: "2026-12-15",
          incomplete: false,
        },
      ],
    });
    // A payment of ours coming back, and one the bank has yet to book.
    expect(parseCamt053(document(entry("<RvslInd>true</RvslInd>")))).toHaveProperty("error");
    const pending = document(entry()).replace("BOOK", "PDNG");
    expect(parseCamt053(pending)).toHaveProperty("error");
  });

  test("a file of unclosed tags takes no time", () => {
    const start = performance.now();
    parseCamt053(`<Document>${"<Ntry>".repeat(300_000)}`);
    parseCamt053(
      `<Document><Ntry><CdtDbtInd>CRDT</CdtDbtInd>${'<Amt Ccy="a" '.repeat(100_000)}</Ntry>`,
    );
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("the import", () => {
  test("a transaction whose EndToEndId names the invoice settles it", () => {
    const inv = newInvoice();
    const result = importCamt(
      document(txn({ e2e: inv.invoice_number, amt: "100.00", ccy: "USD", val: "20261215" })),
    );
    expect("rows" in result).toBe(true);
    if (!("rows" in result)) return;
    expect(result.paid).toBe(1);
    expect(result.rows[0]).toMatchObject({ status: "paid", invoice_number: inv.invoice_number });
    expect(getInvoice(inv.id)!.status).toBe("paid");
    expect(paymentsFor(inv.id)).toEqual([
      {
        amount: 100,
        method: "bank_transfer",
        reference: inv.invoice_number,
        payment_date: "2026-12-15",
      },
    ]);
  });

  test("the invoice number is found inside the remittance text", () => {
    const inv = newInvoice();
    const result = importCamt(
      document(
        txn({
          ustrd: `Please pay ${inv.invoice_number} soon`,
          amt: "100",
          ccy: "USD",
          val: "20261215",
        }),
      ),
    );
    expect("paid" in result).toBe(true);
    if (!("paid" in result)) return;
    expect(result.paid).toBe(1);
    expect(getInvoice(inv.id)!.status).toBe("paid");
  });

  test("punctuation around the invoice number does not hide it", () => {
    for (const text of ["Rechnung: #, danke", "Rechnung:#", "Kd.4711/#.", "(#)"]) {
      const inv = newInvoice();
      const ustrd = text.replace("#", inv.invoice_number.toLowerCase());
      const xml = document(txn({ e2e: "NOTPROVIDED", ustrd, amt: "100", val: "20261215" }));
      expect(importCamt(xml)).toMatchObject({ paid: 1 });
      expect(getInvoice(inv.id)!.status).toBe("paid");
      expect(paymentsFor(inv.id)[0].reference).toBe(ustrd);
    }
  });

  test("of the invoices in one text the only one with that amount open is settled", () => {
    const [a, b, c] = [newInvoice(80), newInvoice(100), newInvoice(100)];
    const naming = (...invoices: (typeof a)[]) =>
      document(
        txn({
          ustrd: invoices.map((i) => i.invoice_number).join(" "),
          amt: "100",
          val: "20261215",
        }),
      );
    expect(importCamt(naming(a, b, c))).toMatchObject({ paid: 0, rows: [{ status: "ambiguous" }] });
    expect(importCamt(naming(a, b))).toMatchObject({ paid: 1 });
    expect([a, b, c].map((i) => getInvoice(i.id)!.status)).toEqual(["sent", "paid", "sent"]);
  });

  test("the same file again does not settle the next invoice its text names", () => {
    const [a, b] = [newInvoice(), newInvoice(40)];
    const ustrd = `${a.invoice_number} ${b.invoice_number}`;
    const xml = document(txn({ ustrd, amt: "100", val: "20261215" }));
    expect(importCamt(xml)).toMatchObject({ paid: 1 });
    getDb().run("UPDATE invoices SET total = 100 WHERE id = ?", [b.id]);
    expect(importCamt(xml)).toMatchObject({ paid: 0, rows: [{ status: "duplicate" }] });
  });

  test("a match on what is left open completes a partly paid invoice", () => {
    const inv = newInvoice();
    recordPayment(inv.id, { amount: 40, payment_date: "2026-10-01", method: "bank_transfer" });
    expect(getInvoice(inv.id)!.status).toBe("partially_paid");
    const result = importCamt(
      document(txn({ e2e: inv.invoice_number, amt: "60.00", ccy: "USD", val: "20261215" })),
    );
    expect("paid" in result).toBe(true);
    if (!("paid" in result)) return;
    expect(result.paid).toBe(1);
    expect(getInvoice(inv.id)!.status).toBe("paid");
  });

  test("currency, amount and unknown references are reported, not recorded", () => {
    const inv = newInvoice();
    const result = importCamt(
      document(
        txn({ e2e: inv.invoice_number, amt: "100", ccy: "EUR", val: "20261215" }),
        txn({ e2e: inv.invoice_number, amt: "99", ccy: "USD", val: "20261215" }),
        txn({ e2e: "NO-SUCH-INVOICE", amt: "100", ccy: "USD", val: "20261215" }),
      ),
    );
    expect("rows" in result).toBe(true);
    if (!("rows" in result)) return;
    expect(result.rows.map((r) => r.status)).toEqual([
      "currency_mismatch",
      "amount_mismatch",
      "no_invoice",
    ]);
    expect(result.rows.map((r) => r.open_amount)).toEqual([null, 100, null]);
    expect(paymentsFor(inv.id).length).toBe(0);
    expect(getInvoice(inv.id)!.status).toBe("sent");
  });

  test("an invoice paid with an early payment discount has nothing left open", () => {
    const inv = newInvoice();
    getDb().run(
      `UPDATE invoices SET cash_discount_type = 'percentage', cash_discount_value = 2,
                           cash_discount_days = 14 WHERE id = ?`,
      [inv.id],
    );
    const early = { amount: 98, payment_date: "2026-09-10", apply_cash_discount: true };
    expect(recordPayment(inv.id, early).success).toBe(true);
    expect(
      importCamt(document(txn({ e2e: inv.invoice_number, amt: "2", val: "20261215" }))),
    ).toMatchObject({ paid: 0, rows: [{ status: "amount_mismatch", open_amount: 0 }] });
    expect(paymentsFor(inv.id).length).toBe(1);
  });

  test("re-importing the same statement records nothing twice", () => {
    const inv = newInvoice();
    const xml = document(txn({ e2e: inv.invoice_number, amt: "100", ccy: "USD", val: "20261215" }));
    expect(importCamt(xml)).toMatchObject({ paid: 1 });
    expect(importCamt(xml)).toMatchObject({ paid: 0 });
    const second = importCamt(xml);
    if ("rows" in second) {
      expect(second.rows[0].status).toBe("duplicate");
    }
    expect(paymentsFor(inv.id).length).toBe(1);
  });

  test("a second payment for the same invoice is not skipped as a duplicate", () => {
    const inv = newInvoice();
    // One booking already covered most of the invoice; the remaining one
    // carries the same reference and settles the rest.
    recordPayment(inv.id, {
      amount: 60,
      payment_date: "2026-12-15",
      method: "bank_transfer",
      reference: inv.invoice_number,
    });
    expect(getInvoice(inv.id)!.status).toBe("partially_paid");
    const xml = document(txn({ e2e: inv.invoice_number, amt: "40", ccy: "USD", val: "20261216" }));
    expect(importCamt(xml)).toMatchObject({ paid: 1 });
    expect(getInvoice(inv.id)!.status).toBe("paid");
    expect(importCamt(xml)).toMatchObject({ paid: 0, rows: [{ status: "duplicate" }] });
    // The schema keeps one payment per reference; the second goes in without
    // one, its reference preserved in the notes.
    const second = paymentsFor(inv.id).find((p) => p.amount === 40);
    expect(second?.reference).toBeNull();
    expect(paymentsFor(inv.id).length).toBe(2);
  });

  test("drafts and unreadable transactions never settle an invoice", () => {
    const draft = createInvoice({
      customer_id: customerId,
      issue_date: "2026-09-04",
      currency: "USD",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    const result = importCamt(
      document(
        txn({ e2e: draft.invoice_number, amt: "100", ccy: "USD", val: "20261215" }),
        txn({ e2e: "ORPHAN", val: "20261215" }),
      ),
    );
    expect("rows" in result).toBe(true);
    if (!("rows" in result)) return;
    expect(result.rows.map((r) => r.status)).toEqual(["no_invoice", "invalid"]);
    expect(result.paid).toBe(0);
  });
});

describe("the import route", () => {
  test("a signed-in user uploads a statement and gets the summary", async () => {
    const inv = newInvoice();
    const form = new FormData();
    form.append(
      "file",
      new File(
        [document(txn({ e2e: inv.invoice_number, amt: "100", ccy: "USD", val: "20261215" }))],
        "statement.xml",
        { type: "application/xml" },
      ),
    );
    const res = await authed("/api/v1/plugins/camt-import/import", { method: "POST", body: form });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.paid).toBe(1);
    expect(body.data.rows[0].status).toBe("paid");
  });

  test("a scoped API token also needs invoices:write", async () => {
    const inv = newInvoice();
    const upload = async (scopes: string[], amt: string) => {
      const created = await app.request("/api/v1/api-tokens", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: scopes.join(" "), scopes }),
      });
      const bearer = ((await created.json()) as any).data.token;
      const xml = document(txn({ e2e: inv.invoice_number, amt, ccy: "USD", val: "20261215" }));
      const form = new FormData();
      form.append("file", new File([xml], "statement.xml", { type: "application/xml" }));
      const res = await app.request("/api/v1/plugins/camt-import/import", {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}` },
        body: form,
      });
      return { status: res.status, body: (await res.json()) as any };
    };

    // Without it a token neither learns what is open nor records a payment.
    for (const scopes of [
      ["plugins:camt-import:write"],
      ["plugins:camt-import:write", "invoices:read"],
    ]) {
      for (const amt of ["1", "100"]) {
        const refused = await upload(scopes, amt);
        expect(refused.status).toBe(403);
        expect(refused.body).toEqual({
          success: false,
          error: "API token is missing the 'invoices:write' scope",
        });
      }
    }
    expect(paymentsFor(inv.id)).toHaveLength(0);

    const both = await upload(["plugins:camt-import:write", "invoices:write"], "100");
    expect(both.status).toBe(200);
    expect(both.body.data.rows[0].status).toBe("paid");
    expect(paymentsFor(inv.id)).toHaveLength(1);
  });

  test("a file that is not a statement answers 400", async () => {
    const form = new FormData();
    form.append("file", new File(["<html></html>"], "notes.xml", { type: "application/xml" }));
    const res = await authed("/api/v1/plugins/camt-import/import", { method: "POST", body: form });
    expect(res.status).toBe(400);
  });

  test("a request without a file answers 400", async () => {
    const res = await authed("/api/v1/plugins/camt-import/import", {
      method: "POST",
      body: new FormData(),
    });
    expect(res.status).toBe(400);
  });
});
