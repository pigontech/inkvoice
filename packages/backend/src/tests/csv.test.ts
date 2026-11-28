import { describe, expect, test } from "bun:test";
import { buildCsv, type CsvColumn, csvHeaders } from "../utils/csv";

describe("buildCsv", () => {
  const columns: CsvColumn<{ name: string; value: number }>[] = [
    { header: "Name", key: "name" },
    { header: "Value", key: "value" },
  ];

  test("basic rows", () => {
    const result = buildCsv([{ name: "Alice", value: 10 }], columns);
    expect(result).toBe("Name,Value\r\nAlice,10");
  });

  test("empty rows produces header only", () => {
    const result = buildCsv([], columns);
    expect(result).toBe("Name,Value");
  });

  test("escapes commas in values", () => {
    const result = buildCsv([{ name: "A, B", value: 1 }], columns);
    expect(result).toBe('Name,Value\r\n"A, B",1');
  });

  test("escapes double quotes", () => {
    const result = buildCsv([{ name: 'She said "hi"', value: 1 }], columns);
    expect(result).toBe('Name,Value\r\n"She said ""hi""",1');
  });

  test("escapes newlines", () => {
    const result = buildCsv([{ name: "line1\nline2", value: 1 }], columns);
    expect(result).toBe('Name,Value\r\n"line1\nline2",1');
  });

  test("handles null and undefined", () => {
    type Row = { name: string | null; value: number | undefined };
    const cols: CsvColumn<Row>[] = [
      { header: "Name", key: "name" },
      { header: "Value", key: "value" },
    ];
    const result = buildCsv([{ name: null, value: undefined } as Row], cols);
    expect(result).toBe("Name,Value\r\n,");
  });

  test("uses formatter when provided", () => {
    type Row = { name: string; active: number };
    const cols: CsvColumn<Row>[] = [
      { header: "Name", key: "name" },
      { header: "Active", key: "active", formatter: (v) => (v === 1 ? "Yes" : "No") },
    ];
    const result = buildCsv(
      [
        { name: "A", active: 1 },
        { name: "B", active: 0 },
      ],
      cols,
    );
    expect(result).toBe("Name,Active\r\nA,Yes\r\nB,No");
  });

  test("handles unicode characters", () => {
    const result = buildCsv([{ name: "Müller GmbH", value: 42 }], columns);
    expect(result).toBe("Name,Value\r\nMüller GmbH,42");
  });

  test("multiple rows", () => {
    const result = buildCsv(
      [
        { name: "Alice", value: 10 },
        { name: "Bob", value: 20 },
      ],
      columns,
    );
    expect(result).toBe("Name,Value\r\nAlice,10\r\nBob,20");
  });
});

describe("buildCsv formula guard", () => {
  type Row = { name: string; amount: number | string };
  const cols: CsvColumn<Row>[] = [
    { header: "Name", key: "name" },
    { header: "Amount", key: "amount" },
  ];
  const cell = (name: string, amount: number | string = 1) =>
    buildCsv([{ name, amount }], cols).split("\r\n")[1];

  test("text that starts a formula becomes plain text", () => {
    expect(cell("=1+1")).toBe("'=1+1,1");
    expect(cell("@SUM(A1)")).toBe("'@SUM(A1),1");
    expect(cell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0,1");
    expect(cell("-2+HYPERLINK(A1)")).toBe("'-2+HYPERLINK(A1),1");
    expect(cell("\t=1+1")).toBe("'\t=1+1,1");
  });

  test("a guarded cell is still quoted when it needs to be", () => {
    expect(cell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")",1`);
  });

  test("negative amounts and phone numbers are left alone", () => {
    expect(cell("Acme", -12.5)).toBe("Acme,-12.5");
    expect(cell("Acme", "-1.234,56")).toBe('Acme,"-1.234,56"');
    expect(cell("+90 555 123 45 67")).toBe("+90 555 123 45 67,1");
    expect(cell("-")).toBe("-,1");
  });

  test("ordinary text is unchanged", () => {
    expect(cell("Müller & Söhne")).toBe("Müller & Söhne,1");
    expect(cell("a=b")).toBe("a=b,1");
  });
});

describe("csvHeaders", () => {
  test("returns correct content type and disposition", () => {
    const headers = csvHeaders("test.csv");
    expect(headers["Content-Type"]).toBe("text/csv; charset=utf-8");
    expect(headers["Content-Disposition"]).toBe('attachment; filename="test.csv"');
  });

  test("escapes quotes in filename", () => {
    const headers = csvHeaders('file"name.csv');
    expect(headers["Content-Disposition"]).toBe('attachment; filename="file\\"name.csv"');
  });
});
