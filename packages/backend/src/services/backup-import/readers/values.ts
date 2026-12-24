// Turning dump values into plain JS values. COPY data gives every value as
// text and INSERTs give numbers, so each helper accepts both.

import type { SqlValue } from "../sql-dump";

export type Row = Record<string, SqlValue>;

export function str(v: SqlValue | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Uint8Array) return new TextDecoder().decode(v);
  const s = String(v).trim();
  return s === "" ? null : s;
}

export function num(v: SqlValue | undefined): number {
  if (v === null || v === undefined || v instanceof Uint8Array) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** A stored amount in cents, in major units. */
export function cents(v: SqlValue | undefined): number {
  return Math.round(num(v)) / 100;
}

export function bool(v: SqlValue | undefined): boolean {
  if (typeof v === "boolean") return v;
  const s = str(v)?.toLowerCase();
  return s === "1" || s === "t" || s === "true" || s === "yes" || s === "y";
}

/**
 * "2024-05-01 10:00:00" and "2024-05-01" to "2024-05-01". Null for a day that
 * does not exist, such as "0000-00-00", MySQL's empty date.
 */
export function isoDate(v: SqlValue | undefined): string | null {
  const s = str(v);
  if (!s) return null;
  const day = /^\d{4}-\d{2}-\d{2}/.exec(s)?.[0];
  if (!day) return null;
  const date = new Date(`${day}T00:00:00Z`);
  // JavaScript makes 2 March of 30 February.
  const exists = !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
  return exists ? day : null;
}

export function id(v: SqlValue | undefined): string | null {
  const s = str(v);
  return s === null ? null : s;
}

/** The first of the columns the row has, for columns a later version renamed. */
export function col(row: Row, ...names: string[]): SqlValue {
  for (const name of names) if (name in row) return row[name];
  return null;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * Rich-text notes (the source apps keep HTML) as plain text. A tag ends before
 * the next `<`, so that a long text full of open ones takes no longer than any
 * other.
 */
export function htmlToText(html: string | null): string | null {
  if (!html) return null;
  const text = html
    .replace(/\r\n/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<li[^<>]*>/gi, "- ")
    .replace(/<[^<>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
      if (code[0] === "#") {
        const n =
          code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : +code.slice(1);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[code.toLowerCase()] ?? m;
    })
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text || null;
}

/** A Laravel morph type ("Crater\Models\Expense", "expense") to "expense". */
export function morphName(v: SqlValue | undefined): string {
  const s = str(v) ?? "";
  const last = s.split("\\").pop() ?? s;
  return last.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
}

/** Rows grouped by one column, for lookups by parent id. */
export function groupBy(rows: Row[], column: string): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const row of rows) {
    const key = id(row[column]);
    if (key === null) continue;
    const list = out.get(key);
    if (list) list.push(row);
    else out.set(key, [row]);
  }
  return out;
}

export function indexBy(rows: Row[], column = "id"): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const row of rows) {
    const key = id(row[column]);
    if (key !== null) out.set(key, row);
  }
  return out;
}
