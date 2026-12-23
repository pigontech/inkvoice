import { describe, expect, test } from "bun:test";
import { isCsvFile, sampleCsv } from "../lib/csv-samples";

/** Splits CSV text into rows of cells, honoring quotes. */
function parse(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  return rows;
}

describe("sample CSV files", () => {
  for (const resource of ["customers", "products", "expenses", "invoices", "time"] as const) {
    test(`${resource}: every row has a cell for each header`, () => {
      const [header, ...rows] = parse(sampleCsv(resource));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.length).toBe(header.length);
    });
  }

  test("a cell with a comma is quoted", () => {
    expect(sampleCsv("expenses")).toContain('"Printer paper, 5 packs"');
  });

  test("only .csv files count as CSV", () => {
    expect(isCsvFile(new File(["a"], "list.CSV"))).toBe(true);
    expect(isCsvFile(new File(["a"], "export", { type: "text/csv" }))).toBe(true);
    expect(isCsvFile(new File(["a"], "notes.txt", { type: "text/plain" }))).toBe(false);
  });
});
