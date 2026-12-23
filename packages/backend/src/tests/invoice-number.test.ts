import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import {
  generateCreditNoteNumber,
  generateDraftNumber,
  generateInvoiceNumber,
  generateQuoteNumber,
  isDraftNumber,
  nextSequenceError,
  numberSequence,
  setNextSequence,
} from "../utils/invoice-number";

const TEST_DB = "./data/test-invoice-number.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123456";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();

  initDatabase();
  runMigrations();
  await seed();
});

// Patterns are global settings — restore the defaults so tests stay independent
// of the order they run in.
afterEach(() => {
  updateSettings({
    invoice_number_pattern: "INV-{YYYY}-{SEQ4}",
    quote_number_pattern: "QT-{YYYY}-{SEQ4}",
    credit_note_number_pattern: "CN-{YYYY}-{SEQ4}",
  });
});

afterAll(() => {
  closeDatabase();
  try {
    unlinkSync(TEST_DB);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-wal`);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-shm`);
  } catch {}
});

describe("generateInvoiceNumber", () => {
  test("generates number matching default pattern", () => {
    const number = generateInvoiceNumber();
    const year = new Date().getFullYear();
    expect(number).toMatch(new RegExp(`^INV-${year}-\\d{4}$`));
  });

  test("sequential numbers increment after insertion", () => {
    const db = getDb();
    // Create a customer for FK
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "Test"]);

    const num1 = generateInvoiceNumber();
    const invId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', '2026-01-01')",
      [invId, num1, custId],
    );
    const num2 = generateInvoiceNumber();
    const seq1 = parseInt(num1.split("-").pop()!, 10);
    const seq2 = parseInt(num2.split("-").pop()!, 10);
    expect(seq2).toBe(seq1 + 1);

    db.run("DELETE FROM invoices WHERE id = ?", [invId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });

  test("includes year token", () => {
    const number = generateInvoiceNumber();
    expect(number).toContain(String(new Date().getFullYear()));
  });
});

describe("invoice-number pattern tokens", () => {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const yy = yyyy.slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");

  test("all date tokens substitute correctly", () => {
    updateSettings({ invoice_number_pattern: `T-{YYYY}{YY}{MM}{DD}-{SEQ4}` });
    const number = generateInvoiceNumber();
    expect(number).toMatch(new RegExp(`^T-${yyyy}${yy}${mm}${dd}-\\d{4}$`));
  });

  test("RAND4 token produces a 4-digit suffix", () => {
    updateSettings({ invoice_number_pattern: `R-{RAND4}` });
    const number = generateInvoiceNumber();
    expect(number).toMatch(/^R-\d{4}$/);
  });

  test("unpadded SEQ token (no digits)", () => {
    updateSettings({ invoice_number_pattern: `S-{SEQ}` });
    const number = generateInvoiceNumber();
    expect(number).toMatch(/^S-\d+$/);
  });

  test("SEQ6 zero-pads to 6 digits", () => {
    updateSettings({ invoice_number_pattern: `W-{YYYY}-{SEQ6}` });
    const number = generateInvoiceNumber();
    expect(number).toMatch(new RegExp(`^W-${yyyy}-\\d{6}$`));
  });
});

describe("customer token", () => {
  test("CUSTOMER is the customer's initials, one letter per word", () => {
    updateSettings({ invoice_number_pattern: "{CUSTOMER}-{SEQ4}" });
    expect(generateInvoiceNumber("Acme Widgets Company")).toBe("AWC-0001");
    expect(generateInvoiceNumber("acme")).toBe("A-0001");
    expect(generateInvoiceNumber("O'Brien & Sons")).toBe("OBS-0001");
  });

  test("initials are plain capital letters, at most four", () => {
    updateSettings({ invoice_number_pattern: "{CUSTOMER}-{SEQ4}" });
    const initials = (name: string | null) => generateInvoiceNumber(name).replace(/-0001$/, "");
    expect(initials("Österreich Şeker Çay")).toBe("OSC");
    expect(initials("O\u0308sterreich")).toBe("O"); // the accent as its own character
    expect(initials("ışık iletişim Łódź Ørsted")).toBe("IILO");
    expect(initials("McDonald's Wendy’s")).toBe("MW");
    expect(initials("Ромашка")).toBe("Р"); // other scripts keep their letters
    // A long name can't spell the DRAFT- that marks an unsent invoice.
    expect(initials("Delta Romeo Alpha Foxtrot Tango")).toBe("DRAF");
    expect(initials("1&1")).toBe("X");
    expect(initials(null)).toBe("X");
  });

  test("the next number set in Settings is where every customer starts", () => {
    updateSettings({ invoice_number_pattern: "{CUSTOMER}-{SEQ4}" });
    setNextSequence("invoice", 1234);
    expect(numberSequence("invoice").number).toBe("{CUSTOMER}-1234");
    expect(generateInvoiceNumber("Acme Widgets Company")).toBe("AWC-1234");
    expect(generateInvoiceNumber("Beta Ltd")).toBe("BL-1234");
    getDb().run("DELETE FROM settings WHERE key = 'invoice_number_start'");
  });

  test("after the sequence, the initials leave it shared by all customers", () => {
    const custId = crypto.randomBytes(16).toString("hex");
    getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "Acme"]);
    getDb().run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, 'S-0007-A', ?, 'sent', '2026-01-01')",
      [crypto.randomBytes(16).toString("hex"), custId],
    );
    updateSettings({ invoice_number_pattern: "S-{SEQ4}-{CUSTOMER}" });
    expect(generateInvoiceNumber("Beta Ltd")).toBe("S-0008-BL");
    getDb().run("DELETE FROM invoices WHERE customer_id = ?", [custId]);
    getDb().run("DELETE FROM customers WHERE id = ?", [custId]);
  });

  test("the sequence counts per customer, like any other prefix", () => {
    const db = getDb();
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "Acme Widgets Company"]);
    const invId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'sent', '2026-01-01')",
      [invId, "AWC-0001", custId],
    );

    updateSettings({ invoice_number_pattern: "{CUSTOMER}-{SEQ4}" });
    expect(generateInvoiceNumber("Acme Widgets Company")).toBe("AWC-0002");
    expect(generateInvoiceNumber("Beta Ltd")).toBe("BL-0001");

    db.run("DELETE FROM invoices WHERE id = ?", [invId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });

  test("without a customer the token stays, as in a Settings preview", () => {
    updateSettings({ invoice_number_pattern: "{CUSTOMER}-{SEQ4}" });
    expect(generateInvoiceNumber()).toBe("{CUSTOMER}-0001");
  });
});

describe("sequence rollover and isolation", () => {
  test("sequence resets when prefix differs (e.g. year change)", () => {
    const db = getDb();
    // Pre-seed an invoice with last-year's prefix
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "RolloverTest"]);
    const lastYear = new Date().getFullYear() - 1;
    const oldInvId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', ?)",
      [oldInvId, `ROLL-${lastYear}-9999`, custId, `${lastYear}-12-31`],
    );

    updateSettings({ invoice_number_pattern: `ROLL-{YYYY}-{SEQ4}` });
    const number = generateInvoiceNumber();
    // Current year prefix has no prior matches → sequence starts at 1
    expect(number).toBe(`ROLL-${new Date().getFullYear()}-0001`);

    db.run("DELETE FROM invoices WHERE id = ?", [oldInvId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });
});

describe("draft and quote/credit-note numbers", () => {
  test("generateDraftNumber prefixed with DRAFT-", () => {
    const n = generateDraftNumber();
    expect(n).toMatch(/^DRAFT-[0-9a-f]{6}$/);
    expect(isDraftNumber(n)).toBe(true);
  });

  test("generateDraftNumber draws again when an invoice has the number", () => {
    const db = getDb();
    const customer = db
      .query("INSERT INTO customers (name) VALUES ('Drawn Twice') RETURNING id")
      .get() as {
      id: string;
    };
    db.run(
      "INSERT INTO invoices (invoice_number, customer_id, status, issue_date) VALUES ('DRAFT-abc123', ?, 'draft', '2026-12-23')",
      [customer.id],
    );
    const draw = spyOn(crypto, "randomBytes");
    for (const hex of ["abc123", "abc123", "abc124"])
      draw.mockImplementationOnce((() => Buffer.from(hex, "hex")) as typeof crypto.randomBytes);
    try {
      expect(generateDraftNumber()).toBe("DRAFT-abc124");
      expect(draw).toHaveBeenCalledTimes(3);
    } finally {
      draw.mockRestore();
      db.run("DELETE FROM invoices WHERE customer_id = ?", [customer.id]);
      db.run("DELETE FROM customers WHERE id = ?", [customer.id]);
    }
  });

  test("isDraftNumber distinguishes drafts from real numbers", () => {
    expect(isDraftNumber("DRAFT-abc123")).toBe(true);
    expect(isDraftNumber("INV-2026-0001")).toBe(false);
  });

  test("generateQuoteNumber and generateCreditNoteNumber follow their own sequences", () => {
    const q = generateQuoteNumber();
    const cn = generateCreditNoteNumber();
    expect(q).toMatch(/^QT-\d{4}-\d{4}$/);
    expect(cn).toMatch(/^CN-\d{4}-\d{4}$/);
  });
});

describe("quote number pattern", () => {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const yy = yyyy.slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");

  test("uses the configured quote pattern with all tokens", () => {
    updateSettings({ quote_number_pattern: `AN-{YYYY}{YY}{MM}{DD}-{RAND4}-{SEQ3}` });
    const number = generateQuoteNumber();
    expect(number).toMatch(new RegExp(`^AN-${yyyy}${yy}${mm}${dd}-\\d{4}-\\d{3}$`));
  });

  test("falls back to QT- when no pattern is configured", () => {
    updateSettings({ quote_number_pattern: `` });
    expect(generateQuoteNumber()).toMatch(new RegExp(`^QT-${yyyy}-\\d{4}$`));
  });

  test("sequence increments per configured prefix", () => {
    const db = getDb();
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "QuotePatternTest"]);

    updateSettings({ quote_number_pattern: `OFF-{YYYY}-{SEQ4}` });
    const num1 = generateQuoteNumber();
    expect(num1).toBe(`OFF-${yyyy}-0001`);

    const quoteId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO quotes (id, quote_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', ?)",
      [quoteId, num1, custId, `${yyyy}-01-01`],
    );
    expect(generateQuoteNumber()).toBe(`OFF-${yyyy}-0002`);

    db.run("DELETE FROM quotes WHERE id = ?", [quoteId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });

  test("quotes keep their own sequence even when the pattern matches invoices", () => {
    const db = getDb();
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "SharedPatternTest"]);

    updateSettings({
      invoice_number_pattern: `SHARED-{YYYY}-{SEQ4}`,
      quote_number_pattern: `SHARED-{YYYY}-{SEQ4}`,
    });

    const invId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', ?)",
      [invId, `SHARED-${yyyy}-0001`, custId, `${yyyy}-01-01`],
    );

    expect(generateInvoiceNumber()).toBe(`SHARED-${yyyy}-0002`);
    expect(generateQuoteNumber()).toBe(`SHARED-${yyyy}-0001`);

    db.run("DELETE FROM invoices WHERE id = ?", [invId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
    updateSettings({
      invoice_number_pattern: `INV-{YYYY}-{SEQ4}`,
      quote_number_pattern: `QT-{YYYY}-{SEQ4}`,
    });
  });
});

describe("credit note number pattern", () => {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const yy = yyyy.slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");

  test("uses the configured credit note pattern with all tokens", () => {
    updateSettings({ credit_note_number_pattern: `GS-{YY}{MM}-{SEQ3}` });
    const number = generateCreditNoteNumber();
    expect(number).toMatch(new RegExp(`^GS-${yy}${mm}-\\d{3}$`));
  });

  test("falls back to CN- when no pattern is configured", () => {
    updateSettings({ credit_note_number_pattern: `` });
    expect(generateCreditNoteNumber()).toMatch(new RegExp(`^CN-${yyyy}-\\d{4}$`));
  });

  test("sequence is counted off the invoices table", () => {
    const db = getDb();
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "CreditNotePatternTest"]);

    updateSettings({ credit_note_number_pattern: `GUTSCHRIFT-{YYYY}-{SEQ4}` });
    const num1 = generateCreditNoteNumber();
    expect(num1).toBe(`GUTSCHRIFT-${yyyy}-0001`);

    const invId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', ?)",
      [invId, num1, custId, `${yyyy}-01-01`],
    );
    expect(generateCreditNoteNumber()).toBe(`GUTSCHRIFT-${yyyy}-0002`);

    db.run("DELETE FROM invoices WHERE id = ?", [invId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });

  test("a credit note pattern nested under the invoice prefix keeps both sequences intact", () => {
    const db = getDb();
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "NestedPrefixTest"]);

    updateSettings({
      invoice_number_pattern: `NEST-{YYYY}-{SEQ4}`,
      credit_note_number_pattern: `NEST-{YYYY}-CN{SEQ4}`,
    });

    const invId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', ?)",
      [invId, `NEST-${yyyy}-0001`, custId, `${yyyy}-01-01`],
    );
    const cnId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', ?)",
      [cnId, `NEST-${yyyy}-CN0001`, custId, `${yyyy}-01-01`],
    );

    // The credit note sorts above the invoice, but carries no invoice sequence
    expect(generateInvoiceNumber()).toBe(`NEST-${yyyy}-0002`);
    expect(generateCreditNoteNumber()).toBe(`NEST-${yyyy}-CN0002`);

    db.run("DELETE FROM invoices WHERE id IN (?, ?)", [invId, cnId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });

  test("unpadded sequences continue numerically past 9", () => {
    const db = getDb();
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "UnpaddedSeqTest"]);

    updateSettings({ credit_note_number_pattern: `PLAIN-{YYYY}-{SEQ}` });
    const ids: string[] = [];
    for (const seq of [9, 10]) {
      const id = crypto.randomBytes(16).toString("hex");
      ids.push(id);
      db.run(
        "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'draft', ?)",
        [id, `PLAIN-${yyyy}-${seq}`, custId, `${yyyy}-01-01`],
      );
    }

    expect(generateCreditNoteNumber()).toBe(`PLAIN-${yyyy}-11`);

    db.run("DELETE FROM invoices WHERE id IN (?, ?)", ids);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });
});

describe("next number", () => {
  const yyyy = String(new Date().getFullYear());

  afterEach(() => {
    getDb().run("DELETE FROM settings WHERE key LIKE '%_number_start'");
  });

  test("continues from the sequence someone set, then counts on", () => {
    const db = getDb();
    const custId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [custId, "NextNumberTest"]);
    updateSettings({ invoice_number_pattern: "NX-{YYYY}-{SEQ4}" });

    expect(nextSequenceError("invoice", 457)).toBeNull();
    setNextSequence("invoice", 457);
    expect(numberSequence("invoice")).toEqual({ number: `NX-${yyyy}-0457`, next: 457, min: 1 });
    const first = generateInvoiceNumber();
    expect(first).toBe(`NX-${yyyy}-0457`);

    const invId = crypto.randomBytes(16).toString("hex");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date) VALUES (?, ?, ?, 'sent', ?)",
      [invId, first, custId, `${yyyy}-01-01`],
    );
    expect(generateInvoiceNumber()).toBe(`NX-${yyyy}-0458`);
    // Numbers in use can't be handed out again.
    expect(nextSequenceError("invoice", 400)).toBe(
      "must be at least 458, lower numbers are already in use",
    );

    db.run("DELETE FROM invoices WHERE id = ?", [invId]);
    db.run("DELETE FROM customers WHERE id = ?", [custId]);
  });

  test("only counts under the prefix it was set for", () => {
    updateSettings({ invoice_number_pattern: "OLD-{SEQ4}" });
    setNextSequence("invoice", 90);
    expect(generateInvoiceNumber()).toBe("OLD-0090");
    updateSettings({ invoice_number_pattern: "NEW-{SEQ4}" });
    expect(generateInvoiceNumber()).toBe("NEW-0001");
  });

  test("is set per document type", () => {
    updateSettings({ quote_number_pattern: "QX-{SEQ}", credit_note_number_pattern: "CX-{SEQ}" });
    setNextSequence("quote", 12);
    expect(generateQuoteNumber()).toBe("QX-12");
    expect(generateCreditNoteNumber()).toBe("CX-1");
  });

  test("previews a pattern before it is saved, at a given sequence", () => {
    expect(numberSequence("invoice", "P-{YYYY}-{SEQ5}", 3)).toEqual({
      number: `P-${yyyy}-00003`,
      next: 3,
      min: 1,
    });
    // An empty pattern means the default one.
    expect(numberSequence("quote", "").number).toBe(`QT-${yyyy}-0001`);
  });

  test("a pattern without {SEQ} has no sequence to set", () => {
    expect(numberSequence("invoice", "R-{RAND4}")).toMatchObject({ next: null, min: null });
    expect(nextSequenceError("invoice", 5, "R-{RAND4}")).toContain("no {SEQ} token");
  });
});
