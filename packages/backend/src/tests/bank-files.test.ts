// Reads the files in fixtures/bank-files, which are invented and in the shape
// real banks write, and compares every line with expected.json. Each entry
// there says what is special about its file.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lookAt, openFile, readFile } from "../plugins/camt-import/bank-file";
import { parseCamt } from "../plugins/camt-import/camt-parser";
import {
  amountOf,
  type ColumnRole,
  type CsvLayout,
  type CsvLook,
} from "../plugins/camt-import/csv-statement";
import { type Statement, StatementRefused } from "../plugins/camt-import/statement";

const DIR = join(import.meta.dir, "fixtures/bank-files");

interface Expected {
  mapping?: Record<string, string | number>;
  currency_from?: "asked";
  ask?: string;
  error?: boolean;
  lines: {
    date: string;
    amount: string;
    currency: string;
    name: string | null;
    account: string | null;
    text_contains: string[];
    bank_id: string | null;
  }[];
  pending?: unknown[];
}
const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as Record<
  string,
  Expected
>;
const files = readdirSync(DIR).filter((file) => file !== "expected.json");
const bytes = (file: string) => new Uint8Array(readFileSync(join(DIR, file)));

/** The columns somebody would choose, by their names in expected.json. */
function chosenColumns(look: CsvLook, mapping: Record<string, string | number>) {
  const columns: Record<string, ColumnRole> = {};
  for (const [role, name] of Object.entries(mapping)) {
    if (typeof name === "number") {
      columns[name - 1] = role as ColumnRole;
      continue;
    }
    const second = name.endsWith(" (the second)");
    const plain = name.replace(" (the second)", "");
    const named = look.columns.filter((column) => column.name === plain);
    columns[named[second ? 1 : 0].index] = role as ColumnRole;
  }
  return columns;
}

/** A file as somebody reads it who answers what the file leaves open. */
function read(file: string, answers: Partial<CsvLayout> = {}): Statement {
  const opened = openFile(bytes(file));
  const look = lookAt(opened, answers);
  return readFile(opened, look ? (look.layout as CsvLayout) : undefined);
}

test("every file has its expectation", () => {
  expect(files.sort()).toEqual(Object.keys(EXPECTED).sort());
});

describe.each(files)("%s", (file) => {
  const expected = EXPECTED[file];
  if (expected.error) {
    test("is refused", () => {
      expect(() => openFile(bytes(file))).toThrow(StatementRefused);
    });
    return;
  }
  if (expected.ask) {
    test("is asked about", () => {
      const look = lookAt(openFile(bytes(file)))!;
      expect(look.questions).toContain(expected.ask!.replace(" ", "_") as "date_order");
      expect(look.layout.date_order).toBeNull();
      expect(look.layout.decimal).toBe(".");
      const dates = (["dmy", "mdy"] as const).map((date_order) =>
        read(file, { date_order, currency: "EUR" }).lines.map((line) => line.date),
      );
      expect(dates).toEqual([
        ["2026-04-03", "2026-04-05"],
        ["2026-03-04", "2026-05-04"],
      ]);
    });
    return;
  }

  const answers =
    expected.currency_from === "asked" ? { currency: expected.lines[0].currency } : {};

  test("has the lines it should have", () => {
    const opened = openFile(bytes(file));
    const look = lookAt(opened, answers);
    if (look && expected.mapping) {
      const columns = chosenColumns(look, expected.mapping);
      look.layout = lookAt(opened, { ...answers, columns })!.layout;
    }
    const { lines, pending } = readFile(opened, look?.layout as CsvLayout);
    expect(lines.map((line) => line.problem)).toEqual(lines.map(() => null));
    expect(
      lines.map(({ date, amount, currency, name, account, bankId }) => ({
        date,
        amount: amount.toFixed(2),
        currency,
        name,
        account,
        bank_id: bankId,
      })),
    ).toEqual(expected.lines.map(({ text_contains: _, ...line }) => line));
    expected.lines.forEach((line, i) => {
      for (const text of line.text_contains) expect(lines[i].refs.join("\n")).toContain(text);
    });
    expect(pending).toBe(expected.pending?.length ?? 0);
  });

  if (expected.mapping || file.startsWith("twins")) {
    test("asks only for what it doesn't say, and proposes the right columns", () => {
      const look = lookAt(openFile(bytes(file)))!;
      expect(look.questions).toEqual(expected.currency_from === "asked" ? ["currency"] : []);
      if (!expected.mapping) return;
      const { name_out, ...proposed } = Object.fromEntries(
        Object.entries(look.layout.columns).map(([index, role]) => [role, Number(index)]),
      ) as Record<ColumnRole, number>;
      const right = Object.fromEntries(
        Object.entries(chosenColumns(look, expected.mapping)).map(([i, role]) => [role, Number(i)]),
      );
      expect(proposed as Record<string, number>).toEqual(right);
      expect(name_out).toBe(file === "de-dkb.csv" ? 4 : (undefined as unknown as number));
    });
  }
});

describe("amounts", () => {
  test("the decimal sign belongs to the file", () => {
    expect([amountOf("1.250", ","), amountOf("1.250", ".")]).toEqual([1250, 1.25]);
    expect([amountOf("1,250.50", "."), amountOf("1.250,50", ",")]).toEqual([1250.5, 1250.5]);
    expect(amountOf("1,250.50", ",")).toBeNull();
  });

  test("thousands, minus signs and currencies as banks write them", () => {
    const cells = [
      "1'234.50",
      "1 234.50",
      "1\u00a0234.50",
      "1\u202f234.50",
      "$1,234.50",
      "1234.50 USD",
    ];
    expect(cells.map((cell) => amountOf(cell, "."))).toEqual(cells.map(() => 1234.5));
    const minus = ["-12.30", "\u221212.30", "12.30-", "(12.30)", "-$12.30"];
    expect(minus.map((cell) => amountOf(cell, "."))).toEqual(minus.map(() => -12.3));
  });

  test("the way the money went can stand behind the amount", () => {
    const cells = ["1,250.50 CR", "800.00 DR", "800.00DB", "(CR) 800.00"];
    expect(cells.map((cell) => amountOf(cell, "."))).toEqual([1250.5, -800, -800, null]);
  });

  test("a date, a word or a number with too many signs is none", () => {
    for (const cell of ["", "12.03.2026", "RE-2026", "1.2.3", "12,34,5"]) {
      expect(amountOf(cell, ".")).toBeNull();
    }
  });
});

test("a date with its time, as Turkish banks join them", () => {
  const text =
    "Tarih/Saat;Tutar\n23/12/2026-14:05:11;1.250,50\n05/12/2026-10:00:00;-800,00\n'05. Ara. 26;-1,00\n";
  const opened = openFile(new TextEncoder().encode(text));
  const { lines } = readFile(opened, {
    encoding: "utf-8",
    separator: ";",
    header: true,
    columns: { 0: "date", 1: "amount" },
    decimal: ",",
    date_order: "dmy",
    currency: "TRY",
  });
  expect(lines.map((line) => line.date)).toEqual(["2026-12-23", "2026-12-05", "2026-12-05"]);
});

describe("the columns of a CSV", () => {
  const open = (...rows: string[]) => openFile(new TextEncoder().encode(rows.join("\n")));
  const columnsOf = (...rows: string[]) => lookAt(open(...rows))!.layout.columns;
  /** The amounts of a file whose last column says which way they went, null for unreadable ones. */
  const amounts = (header: string, ...ways: string[]) => {
    const opened = open(
      `Date;Text;Amount;${header}`,
      ...ways.map((way, i) => `2026-12-${10 + i};RE-${i};10.50;${way}`),
    );
    const columns = { 0: "date", 1: "text", 2: "amount", 3: "sign" } as const;
    const { layout } = lookAt(opened, { columns, currency: "EUR" })!;
    return readFile(opened, layout as CsvLayout).lines.map((line) =>
      line.problem ? null : line.amount,
    );
  };

  test("a word beside the amount says which way the money went", () => {
    expect(amounts("Af Bij", "Af", "Bij", "S", "H", "DEBIT", "crédito", "Borç", "-", "+")).toEqual([
      -10.5, 10.5, -10.5, 10.5, -10.5, 10.5, -10.5, -10.5, 10.5,
    ]);
    // Any other word, and an empty cell where both ways are said, can't be read.
    expect(amounts("Type", "D", "C", "Fee", "")).toEqual([-10.5, 10.5, null, null]);
    expect(amounts("Type", "CR", "", "CR")).toEqual([10.5, -10.5, 10.5]);
    expect(amounts("Type", "", "DR")).toEqual([10.5, -10.5]);
  });

  test("A and B are borç and alacak only below those names", () => {
    expect(amounts("Borç/Alacak", "B", "A")).toEqual([-10.5, 10.5]);
    expect(amounts("B/A", "B", "A")).toEqual([-10.5, 10.5]);
    expect(amounts("Branch", "B", "A")).toEqual([null, null]);
  });

  test("such a column is proposed only when no amount has a sign", () => {
    const header = "Date;Description;Amount;Type";
    const rows = (out: string) => [`2026-12-17;RE-1;${out};D`, "2026-12-18;RE-2;20.00;C"];
    expect(columnsOf(header, ...rows("10.00"))[3]).toBe("sign");
    expect(columnsOf(header, ...rows("-10.00"))[3]).toBeUndefined();
    expect(columnsOf(header, ...rows("10.00 DR"))[3]).toBeUndefined();
    expect(columnsOf(header, ...rows("10.00"), "2026-12-19;RE-3;5.00;Fee")[3]).toBeUndefined();
  });

  test("every column that can name the invoice is proposed as text", () => {
    const header = "Date;Description;Amount;Reference;Notes;Branch";
    expect(columnsOf(header, "2026-12-17;TRANSFER;10.00;INV-1;;Main Street")).toEqual({
      0: "date",
      1: "text",
      2: "amount",
      3: "text",
      4: "text",
    });
    // The best name says nothing in this file, the next one does.
    expect(
      columnsOf("Date;Verwendungszweck;Buchungstext;Amount", "2026-12-17;;RE-1;10.00"),
    ).toMatchObject({ 2: "text" });
    // No name fits: the longest texts.
    expect(columnsOf("Date;Kind;What;Amount", "2026-12-17;T;Invoice INV-1;10.00")).toEqual({
      0: "date",
      2: "text",
      3: "amount",
    });
  });

  test("a column that is only called by its currency is the amount", () => {
    const [header, row] = ['"Date","Description","CAD$"', "2026-12-17,INV-1,10.00"];
    expect(columnsOf(header, row)[2]).toBe("amount");
    expect(
      readFile(open(header, row), lookAt(open(header, row))!.layout as CsvLayout),
    ).toMatchObject({ lines: [{ amount: 10, currency: "CAD" }] });
  });
});

// The server is one process: a file that takes a minute stops it for everybody.
describe("a CSV that is made to be slow", () => {
  const file = (rows: string[]) =>
    openFile(new TextEncoder().encode(["Date;Amount;Text", ...rows].join("\n")));
  const row = (cell: string) => `12.03.2026;10,50;"${cell}"`;
  const inTime = (run: () => void) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(1000);
  };

  const readIt = (opened: ReturnType<typeof openFile>) =>
    readFile(opened, {
      encoding: "utf-8",
      separator: ";",
      header: true,
      columns: { 0: "date", 1: "amount", 2: "text" },
      decimal: ",",
      date_order: "dmy",
      currency: "EUR",
    });

  test("a cell of digits with a letter behind it", () => {
    const opened = file([row(`${"1".repeat(60_000)}x`), row("RE-1")]);
    inTime(() => expect(lookAt(opened)!.questions).toEqual(["currency"]));
    inTime(() => expect(readIt(opened).lines).toHaveLength(2));
  });

  test("a cell of times with a line break", () => {
    const opened = file([row(`${" 12:30".repeat(20_000)}\nx`), row("RE-1")]);
    inTime(() => expect(lookAt(opened)!.questions).toEqual(["currency"]));
    inTime(() => expect(readIt(opened).lines).toHaveLength(2));
  });

  test("100 columns are read, more are no statement", () => {
    const wide = (columns: number, rows: number) =>
      file(
        Array(rows).fill(
          `12.03.2026;10,50;${Array(columns - 2)
            .fill("a")
            .join(";")}`,
        ),
      );
    inTime(() => expect(lookAt(wide(100, 400))!.columns).toHaveLength(100));
    for (const opened of [wide(101, 400), wide(401, 400), wide(4001, 2)]) {
      inTime(() => expect(() => lookAt(opened)).toThrow("does not look like a bank statement"));
      expect(() => readIt(opened)).toThrow("does not look like a bank statement");
    }
  });
});

test("a CAMT file can have its currency in single quotes", () => {
  const amt = (attribute: string) => `<BkToCstmrStmt><Stmt><Ntry><Amt ${attribute}>10.05</Amt>
    <CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-03-12</Dt></BookgDt></Ntry></Stmt></BkToCstmrStmt>`;
  for (const attribute of ['Ccy="EUR"', "Ccy='EUR'", "Ccy = 'eur'"]) {
    expect(parseCamt(amt(attribute)).lines).toMatchObject([{ amount: -10.05, currency: "EUR" }]);
  }
});

describe("a collective booking in a CAMT file", () => {
  const part = (amount: string, text: string) => `<TxDtls>
    <Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd>
    <RltdPties><Dbtr><Nm>${text} GmbH</Nm></Dbtr></RltdPties><RmtInf><Ustrd>${text}</Ustrd></RmtInf>
  </TxDtls>`;
  const file = (total: string, ...parts: string[]) => `<?xml version="1.0"?>
    <Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Ntry>
      <Amt Ccy="EUR">${total}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
      <BookgDt><Dt>2026-12-15</Dt></BookgDt><NtryDtls>${parts.join("")}</NtryDtls>
    </Ntry></Stmt></BkToCstmrStmt></Document>`;

  test("is one line for each payment when they add up", () => {
    const { lines } = parseCamt(file("300.00", part("100.00", "Alpha"), part("200.00", "Beta")));
    expect(lines.map(({ amount, name, refs }) => [amount, name, refs])).toEqual([
      [100, "Alpha GmbH", ["Alpha"]],
      [200, "Beta GmbH", ["Beta"]],
    ]);
  });

  test("stays one line when they don't", () => {
    const { lines } = parseCamt(file("310.00", part("100.00", "Alpha"), part("200.00", "Beta")));
    expect(lines.map((line) => line.amount)).toEqual([310]);
    expect(lines[0].refs).toEqual(["Alpha", "Beta"]);
  });
});
