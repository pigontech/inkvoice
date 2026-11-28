export interface CsvColumn<T> {
  header: string;
  key: keyof T & string;
  formatter?: (value: unknown, row: T) => string;
}

/**
 * Spreadsheet apps run a cell as a formula when it starts with one of these
 * characters, so text a user typed (a customer name, a note) could execute in
 * whoever opens the export. A leading apostrophe makes the cell plain text.
 * Signed numbers and phone numbers ("-12.50", "+90 555 123 45 67") cannot call
 * a function, so they are left alone and amounts stay numeric.
 */
function neutralizeFormula(str: string): string {
  const first = str[0];
  if (first === "=" || first === "@" || first === "\t" || first === "\r") return `'${str}`;
  if ((first === "+" || first === "-") && !/^[+-][\d\s().,]*$/.test(str)) return `'${str}`;
  return str;
}

function escapeValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = typeof value === "number" ? String(value) : neutralizeFormula(String(value));
  if (/[,"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const lines: string[] = [columns.map((col) => escapeValue(col.header)).join(",")];

  for (const row of rows) {
    lines.push(
      columns
        .map((col) => {
          const raw = row[col.key];
          return escapeValue(col.formatter ? col.formatter(raw, row) : raw);
        })
        .join(","),
    );
  }

  return lines.join("\r\n");
}

export function csvHeaders(filename: string): Record<string, string> {
  const safe = filename.replace(/"/g, '\\"');
  return {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${safe}"`,
  };
}
