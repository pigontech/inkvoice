// Reads table rows out of a SQL dump without running it. Handles what the
// backup tools of Laravel apps write: mysqldump (multi-row INSERTs, backslash
// escapes, hex and _binary literals), pg_dump (COPY ... FROM stdin blocks or
// INSERTs) and the sqlite3 shell's .dump (INSERTs without column names, and
// replace()/char()/unistr() around strings with line breaks). Only the tables
// the caller asks for are kept; every other statement is skipped over.

export type SqlValue = string | number | boolean | null | Uint8Array;
export type Dialect = "mysql" | "postgres" | "sqlite";

export interface DumpTable {
  columns: string[];
  rows: SqlValue[][];
}

export interface ParsedDump {
  dialect: Dialect;
  /** Table names without the Laravel table prefix, lowercased. */
  tables: Map<string, DumpTable>;
  /** Every table the dump creates, without the prefix. */
  allTables: Set<string>;
  /** The Laravel table prefix (DB_PREFIX), "" when none. */
  prefix: string;
}

export class SqlDumpError extends Error {}

export function detectDialect(sql: string): Dialect {
  const head = sql.slice(0, 4096);
  if (/PostgreSQL database dump|^\s*SET\s+statement_timeout|pg_catalog\./im.test(head)) {
    return "postgres";
  }
  if (/MySQL dump|MariaDB dump|^\s*\/\*!\d{5}/im.test(head) || /`/.test(head)) return "mysql";
  if (/PRAGMA foreign_keys|BEGIN TRANSACTION;/i.test(head)) return "sqlite";
  // No header: backticks only appear in MySQL dumps, COPY only in pg_dump.
  if (sql.includes("`")) return "mysql";
  if (/^COPY\s+\S+\s*\(/m.test(sql)) return "postgres";
  return "sqlite";
}

/** The Laravel table prefix, from the name of its migrations table. */
export function detectTablePrefix(sql: string): string {
  const m = sql.match(
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"]?\w+[`"]?\.)?[`"]?(\w*?)migrations[`"]?\s*\(/i,
  );
  return m ? m[1].toLowerCase() : "";
}

const CONSTRAINT_WORDS = new Set([
  "constraint",
  "primary",
  "unique",
  "key",
  "index",
  "foreign",
  "check",
  "fulltext",
  "spatial",
  "exclude",
  "like",
]);

class Scanner {
  i = 0;
  /** pg_dump with standard_conforming_strings off reads backslashes in '' strings. */
  backslashStrings: boolean;

  constructor(
    readonly s: string,
    readonly dialect: Dialect,
  ) {
    this.backslashStrings = dialect === "mysql";
  }

  eof(): boolean {
    return this.i >= this.s.length;
  }

  /** Skip spaces and comments. */
  skipSpace(): void {
    const s = this.s;
    for (;;) {
      const c = s.charCodeAt(this.i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff) {
        this.i++;
      } else if (c === 45 && s.charCodeAt(this.i + 1) === 45) {
        // -- comment
        const nl = s.indexOf("\n", this.i);
        this.i = nl < 0 ? s.length : nl + 1;
      } else if (c === 35 && this.dialect === "mysql") {
        const nl = s.indexOf("\n", this.i);
        this.i = nl < 0 ? s.length : nl + 1;
      } else if (c === 47 && s.charCodeAt(this.i + 1) === 42 && s.charCodeAt(this.i + 2) !== 33) {
        // /* comment */ (MySQL's /*! ... */ is executable, so it is not skipped here)
        const end = s.indexOf("*/", this.i + 2);
        this.i = end < 0 ? s.length : end + 2;
      } else {
        return;
      }
    }
  }

  peekWord(): string {
    const m = /^[A-Za-z_]+/.exec(this.s.slice(this.i, this.i + 32));
    return m ? m[0].toUpperCase() : "";
  }

  expectWord(word: string): boolean {
    this.skipSpace();
    if (this.peekWord() === word) {
      this.i += word.length;
      return true;
    }
    return false;
  }

  /** Skip to just past the ';' that ends the current statement. */
  skipStatement(): void {
    const s = this.s;
    const n = s.length;
    while (this.i < n) {
      const c = s.charCodeAt(this.i);
      if (c === 59) {
        this.i++;
        return;
      }
      if (c === 39) {
        this.skipString(this.backslashStrings);
      } else if (c === 34 || c === 96) {
        const end = s.indexOf(String.fromCharCode(c), this.i + 1);
        this.i = end < 0 ? n : end + 1;
      } else if (c === 45 && s.charCodeAt(this.i + 1) === 45) {
        const nl = s.indexOf("\n", this.i);
        this.i = nl < 0 ? n : nl + 1;
      } else if (c === 47 && s.charCodeAt(this.i + 1) === 42) {
        const end = s.indexOf("*/", this.i + 2);
        this.i = end < 0 ? n : end + 2;
      } else if (c === 36 && this.dialect === "postgres") {
        // $tag$ ... $tag$ (function bodies)
        const m = /^\$[A-Za-z_]*\$/.exec(s.slice(this.i, this.i + 64));
        if (m) {
          const end = s.indexOf(m[0], this.i + m[0].length);
          this.i = end < 0 ? n : end + m[0].length;
        } else {
          this.i++;
        }
      } else if (c === 69 || c === 101) {
        // E'...' escape string (pg)
        if (this.dialect === "postgres" && s.charCodeAt(this.i + 1) === 39) {
          this.i++;
          this.skipString(true);
        } else {
          this.i++;
        }
      } else {
        this.i++;
      }
    }
  }

  private skipString(backslash: boolean): void {
    const s = this.s;
    let j = this.i + 1;
    for (;;) {
      const q = s.indexOf("'", j);
      if (q < 0) {
        this.i = s.length;
        return;
      }
      if (backslash) {
        let k = q - 1;
        let slashes = 0;
        while (k >= j && s.charCodeAt(k) === 92) {
          slashes++;
          k--;
        }
        if (slashes % 2 === 1) {
          j = q + 1;
          continue;
        }
      }
      if (s.charCodeAt(q + 1) === 39) {
        j = q + 2;
        continue;
      }
      this.i = q + 1;
      return;
    }
  }

  /** A quoted or bare identifier, possibly schema-qualified; returns the last part. */
  readName(): string {
    this.skipSpace();
    let name = "";
    for (;;) {
      const c = this.s[this.i];
      if (c === "`" || c === '"') {
        const end = this.s.indexOf(c, this.i + 1);
        if (end < 0) throw new SqlDumpError("Unterminated identifier");
        name = this.s.slice(this.i + 1, end);
        this.i = end + 1;
      } else if (c === "[") {
        const end = this.s.indexOf("]", this.i + 1);
        name = this.s.slice(this.i + 1, end);
        this.i = end + 1;
      } else {
        const m = /^[A-Za-z0-9_$]+/.exec(this.s.slice(this.i, this.i + 256));
        if (!m) throw new SqlDumpError("Expected a name");
        name = m[0];
        this.i += m[0].length;
      }
      if (this.s[this.i] === ".") {
        this.i++;
        continue;
      }
      return name;
    }
  }

  /** "(a, b, c)" as names. */
  readNameList(): string[] {
    this.skipSpace();
    if (this.s[this.i] !== "(") throw new SqlDumpError("Expected (");
    this.i++;
    const names: string[] = [];
    for (;;) {
      names.push(this.readName().toLowerCase());
      this.skipSpace();
      const c = this.s[this.i++];
      if (c === ")") return names;
      if (c !== ",") throw new SqlDumpError("Expected , or )");
    }
  }

  /** A quoted string literal starting at the current quote. */
  readString(backslash: boolean): string {
    const s = this.s;
    let out = "";
    let j = this.i + 1;
    let start = j;
    for (;;) {
      if (j >= s.length) throw new SqlDumpError("Unterminated string");
      const c = s.charCodeAt(j);
      if (c === 39) {
        out += s.slice(start, j);
        if (s.charCodeAt(j + 1) === 39) {
          out += "'";
          j += 2;
          start = j;
          continue;
        }
        this.i = j + 1;
        return out;
      }
      if (c === 92 && backslash) {
        out += s.slice(start, j);
        const [text, len] = this.dialect === "mysql" ? mysqlEscape(s, j) : cEscape(s, j);
        out += text;
        j += len;
        start = j;
        continue;
      }
      j++;
    }
  }

  readValue(): SqlValue {
    this.skipSpace();
    const s = this.s;
    const c = s[this.i];
    let value: SqlValue;
    if (c === "'") {
      value = this.readString(this.backslashStrings);
    } else if ((c === "E" || c === "e") && s[this.i + 1] === "'") {
      this.i++;
      value = this.readString(true);
    } else if ((c === "N" || c === "n") && s[this.i + 1] === "'") {
      this.i++;
      value = this.readString(this.backslashStrings);
    } else if ((c === "X" || c === "x") && s[this.i + 1] === "'") {
      this.i++;
      value = hexBytes(this.readString(false));
    } else if ((c === "B" || c === "b") && s[this.i + 1] === "'") {
      this.i++;
      value = Number.parseInt(this.readString(false) || "0", 2);
    } else if (c === "0" && (s[this.i + 1] === "x" || s[this.i + 1] === "X")) {
      const m = /^0[xX]([0-9A-Fa-f]*)/.exec(s.slice(this.i, this.i + 1_000_000))!;
      this.i += m[0].length;
      value = hexBytes(m[1]);
    } else if (c === "-" || c === "+" || c === "." || (c >= "0" && c <= "9")) {
      const m = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s.slice(this.i, this.i + 64));
      if (!m) throw new SqlDumpError("Unreadable number");
      this.i += m[0].length;
      const n = Number(m[0]);
      value = Number.isSafeInteger(n) || !/^[-+]?\d+$/.test(m[0]) ? n : m[0];
    } else if (c === "(") {
      // A parenthesised expression, as in (-1)
      this.i++;
      value = this.readValue();
      this.skipSpace();
      if (s[this.i] === ")") this.i++;
    } else {
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(this.i, this.i + 64));
      // The message ends up in the server's log, so it quotes nothing of the dump.
      if (!word) throw new SqlDumpError("Unexpected character");
      this.i += word[0].length;
      const w = word[0].toLowerCase();
      this.skipSpace();
      if (s[this.i] === "(") {
        value = this.readCall(w);
      } else if (w === "null") value = null;
      else if (w === "true") value = true;
      else if (w === "false") value = false;
      else if (w.startsWith("_")) {
        // MySQL charset introducer: _binary '...', _utf8mb4 '...'
        value = this.readValue();
        if (w === "_binary" && typeof value === "string") value = latin1Bytes(value);
      } else value = null;
    }
    // pg casts: '...'::date, '{}'::jsonb
    this.skipSpace();
    while (s[this.i] === ":" && s[this.i + 1] === ":") {
      this.i += 2;
      this.skipSpace();
      const m = /^"?[A-Za-z_][A-Za-z0-9_ ]*"?(\(\s*\d+(\s*,\s*\d+)?\s*\))?(\[\])?/.exec(
        s.slice(this.i, this.i + 128),
      );
      if (m) this.i += m[0].trimEnd().length;
      this.skipSpace();
    }
    return value;
  }

  private readCall(fn: string): SqlValue {
    this.i++; // (
    const args: SqlValue[] = [];
    this.skipSpace();
    if (this.s[this.i] !== ")") {
      for (;;) {
        args.push(this.readValue());
        this.skipSpace();
        const c = this.s[this.i++];
        if (c === ")") break;
        if (c !== ",") throw new SqlDumpError("Expected , or ) in function call");
      }
    } else {
      this.i++;
    }
    switch (fn) {
      case "replace": {
        const [str, from, to] = args.map((a) => (a === null ? null : String(a)));
        if (str === null || from === null || to === null) return null;
        return from === "" ? str : str.split(from).join(to);
      }
      case "char":
        return String.fromCodePoint(...args.map((a) => Number(a)));
      case "unistr":
        return typeof args[0] === "string" ? unistr(args[0]) : null;
      default:
        // Unknown functions keep their first argument (CAST(x AS ...) is not
        // written by the dump tools this reads).
        return args[0] ?? null;
    }
  }

  /** "(v, v, ...)" */
  readTuple(): SqlValue[] {
    this.skipSpace();
    if (this.s[this.i] !== "(") throw new SqlDumpError("Expected ( before values");
    this.i++;
    const values: SqlValue[] = [];
    this.skipSpace();
    if (this.s[this.i] === ")") {
      this.i++;
      return values;
    }
    for (;;) {
      values.push(this.readValue());
      this.skipSpace();
      const c = this.s[this.i++];
      if (c === ")") return values;
      if (c !== ",") throw new SqlDumpError("Expected , or ) between values");
    }
  }
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let k = 0; k < out.length; k++) out[k] = Number.parseInt(hex.substr(k * 2, 2), 16);
  return out;
}

function latin1Bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let k = 0; k < s.length; k++) out[k] = s.charCodeAt(k) & 0xff;
  return out;
}

/** MySQL string escape at s[j] === "\\": the text and how many characters it used. */
function mysqlEscape(s: string, j: number): [string, number] {
  const n = s[j + 1];
  switch (n) {
    case "0":
      return ["\0", 2];
    case "b":
      return ["\b", 2];
    case "n":
      return ["\n", 2];
    case "r":
      return ["\r", 2];
    case "t":
      return ["\t", 2];
    case "Z":
      return ["\x1a", 2];
    case "%":
    case "_":
      return [`\\${n}`, 2];
    case undefined:
      return ["", 1];
    default:
      return [n, 2];
  }
}

/** C-style escape (pg E'' strings, COPY data, unistr) at s[j] === "\\". */
function cEscape(s: string, j: number): [string, number] {
  const n = s[j + 1];
  switch (n) {
    case "b":
      return ["\b", 2];
    case "f":
      return ["\f", 2];
    case "n":
      return ["\n", 2];
    case "r":
      return ["\r", 2];
    case "t":
      return ["\t", 2];
    case "v":
      return ["\v", 2];
    case "x": {
      const m = /^[0-9A-Fa-f]{1,2}/.exec(s.slice(j + 2, j + 4));
      if (!m) return ["x", 2];
      return [String.fromCharCode(Number.parseInt(m[0], 16)), 2 + m[0].length];
    }
    case "u": {
      const hex = s.slice(j + 2, j + 6);
      if (/^[0-9A-Fa-f]{4}$/.test(hex)) return [String.fromCharCode(Number.parseInt(hex, 16)), 6];
      return ["u", 2];
    }
    case "U": {
      const hex = s.slice(j + 2, j + 10);
      if (/^[0-9A-Fa-f]{8}$/.test(hex)) return [String.fromCodePoint(Number.parseInt(hex, 16)), 10];
      return ["U", 2];
    }
    case undefined:
      return ["", 1];
    default: {
      const m = /^[0-7]{1,3}/.exec(s.slice(j + 1, j + 4));
      if (m) return [String.fromCharCode(Number.parseInt(m[0], 8)), 1 + m[0].length];
      return [n, 2];
    }
  }
}

/** sqlite3's unistr(): \XXXX, \uXXXX, \+XXXXXX, \UXXXXXXXX and \\. */
function unistr(s: string): string {
  return s.replace(
    /\\(\\|[0-9A-Fa-f]{4}|u[0-9A-Fa-f]{4}|\+[0-9A-Fa-f]{6}|U[0-9A-Fa-f]{8})/g,
    (_, code: string) => {
      if (code === "\\") return "\\";
      const hex = /^[uU+]/.test(code) ? code.slice(1) : code;
      return String.fromCodePoint(Number.parseInt(hex, 16));
    },
  );
}

/** One line of COPY text data, split on tabs with \N as NULL. */
export function parseCopyLine(line: string): (string | null)[] {
  return line.split("\t").map((field) => {
    if (field === "\\N") return null;
    if (!field.includes("\\")) return field;
    let out = "";
    let j = 0;
    while (j < field.length) {
      const k = field.indexOf("\\", j);
      if (k < 0) {
        out += field.slice(j);
        break;
      }
      out += field.slice(j, k);
      const [text, len] = cEscape(field, k);
      out += text;
      j = k + len;
    }
    return out;
  });
}

/** Column names from the body of a CREATE TABLE, in order. */
function readCreateTableColumns(sc: Scanner): string[] {
  sc.skipSpace();
  if (sc.s[sc.i] !== "(") throw new SqlDumpError("Expected ( after CREATE TABLE name");
  // Find the matching ")" and split the body on top-level commas.
  const s = sc.s;
  let depth = 0;
  let partStart = sc.i + 1;
  const parts: string[] = [];
  for (let j = sc.i; j < s.length; j++) {
    const c = s[j];
    if (c === "'") {
      sc.i = j;
      sc.readString(sc.backslashStrings);
      j = sc.i - 1;
    } else if (c === '"' || c === "`") {
      j = s.indexOf(c, j + 1);
      if (j < 0) throw new SqlDumpError("Unterminated identifier");
    } else if (c === "(") {
      depth++;
    } else if (c === ")") {
      depth--;
      if (depth === 0) {
        parts.push(s.slice(partStart, j));
        sc.i = j + 1;
        break;
      }
    } else if (c === "," && depth === 1) {
      parts.push(s.slice(partStart, j));
      partStart = j + 1;
    }
  }
  const columns: string[] = [];
  for (const raw of parts) {
    const part = raw.replace(/^\s*(--[^\n]*\n\s*)*/, "").trim();
    if (!part) continue;
    const quoted = /^[`"[]([^`"\]]+)[`"\]]/.exec(part);
    if (quoted) {
      columns.push(quoted[1].toLowerCase());
      continue;
    }
    const bare = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(part);
    if (!bare || CONSTRAINT_WORDS.has(bare[0].toLowerCase())) continue;
    columns.push(bare[0].toLowerCase());
  }
  return columns;
}

/**
 * The rows of the wanted tables. `wanted` gets table names without the
 * Laravel prefix, lowercased.
 */
export function parseSqlDump(sql: string, wanted: (table: string) => boolean): ParsedDump {
  const dialect = detectDialect(sql);
  const prefix = detectTablePrefix(sql);
  const sc = new Scanner(sql, dialect);
  const tables = new Map<string, DumpTable>();
  const allTables = new Set<string>();
  const columnsOf = new Map<string, string[]>();

  const baseName = (raw: string): string | null => {
    const name = raw.toLowerCase();
    if (prefix && !name.startsWith(prefix)) return null;
    return name.slice(prefix.length);
  };
  const tableFor = (name: string, columns: string[]): DumpTable => {
    let t = tables.get(name);
    if (!t) {
      t = { columns, rows: [] };
      tables.set(name, t);
    }
    return t;
  };
  const addRow = (name: string, columns: string[], values: SqlValue[]) => {
    const t = tableFor(name, columnsOf.get(name) ?? columns);
    if (columns === t.columns || columns.join() === t.columns.join()) {
      t.rows.push(values);
      return;
    }
    // A statement with its own column list: put the values in table order.
    const row: SqlValue[] = new Array(t.columns.length).fill(null);
    columns.forEach((col, k) => {
      const at = t.columns.indexOf(col);
      if (at >= 0) row[at] = values[k];
    });
    t.rows.push(row);
  };

  while (!sc.eof()) {
    sc.skipSpace();
    if (sc.eof()) break;
    const start = sc.i;
    const word = sc.peekWord();

    try {
      if (word === "CREATE") {
        sc.i += 6;
        // CREATE [TEMPORARY|UNLOGGED] TABLE [IF NOT EXISTS] name (
        sc.expectWord("TEMPORARY");
        sc.expectWord("UNLOGGED");
        if (sc.expectWord("TABLE")) {
          if (sc.expectWord("IF")) {
            sc.expectWord("NOT");
            sc.expectWord("EXISTS");
          }
          const name = baseName(sc.readName());
          sc.skipSpace();
          if (name !== null && sc.s[sc.i] === "(") {
            allTables.add(name);
            try {
              const columns = readCreateTableColumns(sc);
              if (wanted(name)) {
                columnsOf.set(name, columns);
                const t = tables.get(name);
                if (t && t.rows.length === 0) t.columns = columns;
              }
            } catch (err) {
              // A table definition we cannot read only matters if its rows do.
              if (!(err instanceof SqlDumpError) || wanted(name)) throw err;
              sc.i = start;
            }
          }
        }
        sc.skipStatement();
        continue;
      }

      if (word === "INSERT" || word === "REPLACE") {
        sc.i += word.length;
        sc.expectWord("IGNORE");
        sc.expectWord("INTO");
        const name = baseName(sc.readName());
        if (name === null || !wanted(name)) {
          sc.skipStatement();
          continue;
        }
        sc.skipSpace();
        let columns = columnsOf.get(name);
        if (sc.s[sc.i] === "(") columns = sc.readNameList();
        if (!columns) throw new SqlDumpError(`No column list for table ${name}`);
        if (!sc.expectWord("VALUES")) {
          sc.skipStatement();
          continue;
        }
        for (;;) {
          addRow(name, columns, sc.readTuple());
          sc.skipSpace();
          if (sc.s[sc.i] === ",") {
            sc.i++;
            continue;
          }
          break;
        }
        sc.skipStatement();
        continue;
      }

      if (word === "COPY" && dialect === "postgres") {
        sc.i += 4;
        const name = baseName(sc.readName());
        const columns = sc.readNameList();
        sc.skipStatement(); // FROM stdin;
        const nl = sql.indexOf("\n", sc.i - 1);
        let lineStart = nl < 0 ? sql.length : nl + 1;
        const keep = name !== null && wanted(name);
        for (;;) {
          let lineEnd = sql.indexOf("\n", lineStart);
          if (lineEnd < 0) lineEnd = sql.length;
          const line = sql.slice(lineStart, lineEnd).replace(/\r$/, "");
          lineStart = lineEnd + 1;
          if (line === "\\." || lineEnd >= sql.length) break;
          if (keep) addRow(name!, columns, parseCopyLine(line));
        }
        sc.i = Math.min(lineStart, sql.length);
        continue;
      }

      if (word === "SET" && dialect === "postgres") {
        const stmtEnd = sql.indexOf(";", sc.i);
        const stmt = sql.slice(sc.i, stmtEnd < 0 ? sql.length : stmtEnd);
        const m = /standard_conforming_strings\s*=\s*'?(on|off)'?/i.exec(stmt);
        if (m) sc.backslashStrings = m[1].toLowerCase() === "off";
      }

      sc.skipStatement();
    } catch (err) {
      if (!(err instanceof SqlDumpError)) throw err;
      const line = sql.slice(0, start).split("\n").length;
      throw new SqlDumpError(`${err.message} (dump line ${line})`);
    }
    if (sc.i === start) sc.i++; // never stall
  }

  return { dialect, tables, allTables, prefix };
}

/** Rows of a table as objects keyed by column name. */
export function rowsOf(dump: ParsedDump, table: string): Record<string, SqlValue>[] {
  const t = dump.tables.get(table);
  if (!t) return [];
  return t.rows.map((row) => {
    const obj: Record<string, SqlValue> = {};
    t.columns.forEach((col, k) => {
      obj[col] = row[k] ?? null;
    });
    return obj;
  });
}
