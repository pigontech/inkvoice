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
        refs: ["Rechnung RE-2 bitte", "Rechnung", "RE-2", "bitte"],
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
    expect(paymentsFor(inv.id).length).toBe(0);
    expect(getInvoice(inv.id)!.status).toBe("sent");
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
    expect(
      importCamt(
        document(txn({ e2e: inv.invoice_number, amt: "40", ccy: "USD", val: "20261216" })),
      ),
    ).toMatchObject({ paid: 1 });
    expect(getInvoice(inv.id)!.status).toBe("paid");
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
