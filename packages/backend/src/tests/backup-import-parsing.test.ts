// The pieces under the Crater and InvoiceShelf importer that need no
// database: the zip reader's safety checks, the SQL dump parser for each
// dialect, version detection and the small mapping helpers.

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { cents, htmlToText, isoDate, morphName } from "../services/backup-import/readers/values";
import { BackupError, openBackup } from "../services/backup-import/source";
import {
  detectDialect,
  detectTablePrefix,
  parseCopyLine,
  parseSqlDump,
  rowsOf,
} from "../services/backup-import/sql-dump";
import { isSqliteFile, readSqliteFile } from "../services/backup-import/sqlite-file";
import {
  isUnsafeEntryName,
  ZIP_LIMITS,
  ZipError,
  ZipReader,
} from "../services/backup-import/zip-reader";
import { lastRunDate, mapCronFrequency, mapPaymentMethod } from "../services/backup-import.service";
import { buildZip } from "../utils/zip";

// ---- A zip writer that can produce what buildZip never does ------------------

interface RawEntry {
  name: string;
  data: Uint8Array | string;
  deflate?: boolean;
  /** Unix mode in the external attributes, such as 0o120777 for a symlink. */
  mode?: number;
  /** Lie about the uncompressed size. */
  declaredSize?: number;
  /** Lie about the CRC. */
  crc?: number;
}

function rawZip(entries: RawEntry[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = typeof e.data === "string" ? enc.encode(e.data) : e.data;
    const body = e.deflate ? new Uint8Array(deflateRawSync(data)) : data;
    const name = enc.encode(e.name);
    const crc = e.crc ?? crc32(data) >>> 0;
    const size = e.declaredSize ?? data.length;
    const method = e.deflate ? 8 : 0;

    const local = new Uint8Array(30 + name.length + body.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(body, 30 + name.length);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, e.mode !== undefined ? (3 << 8) | 20 : 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(38, ((e.mode ?? 0) << 16) >>> 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const chunk of [...locals, ...centrals, eocd]) {
    out.set(chunk, p);
    p += chunk.length;
  }
  return out;
}

const savedLimits = { ...ZIP_LIMITS };
afterEach(() => Object.assign(ZIP_LIMITS, savedLimits));

describe("zip reader", () => {
  test("names that leave the folder are unsafe", () => {
    for (const name of [
      "../evil.sql",
      "a/../../b.sql",
      "a\\..\\b.sql",
      "/etc/passwd",
      "C:/windows/x",
      "c:\\x",
      "",
      "a\0b",
    ]) {
      expect(isUnsafeEntryName(name)).toBe(true);
    }
    for (const name of ["db-dumps/mysql-crater.sql", "var/www/storage/app/public/1/a..b.png"]) {
      expect(isUnsafeEntryName(name)).toBe(false);
    }
  });

  test("refuses a zip slip entry anywhere in the archive", () => {
    const zip = rawZip([
      { name: "db-dumps/x.sql", data: "SELECT 1;" },
      { name: "../../outside.txt", data: "x" },
    ]);
    expect(() => new ZipReader(zip)).toThrow(/unsafe file path/);
    expect(() => openBackup(zip)).toThrow(BackupError);
  });

  test("refuses symbolic links", () => {
    const zip = rawZip([{ name: "db-dumps/x.sql", data: "/etc/passwd", mode: 0o120777 }]);
    expect(() => new ZipReader(zip)).toThrow(/symbolic link/);
    // An ordinary Unix file mode is fine.
    const ok = rawZip([{ name: "db-dumps/x.sql", data: "x", mode: 0o100644 }]);
    expect(new ZipReader(ok).entries).toHaveLength(1);
  });

  test("reads stored and deflated entries and checks their CRC", () => {
    const text = "INSERT INTO t VALUES (1);".repeat(50);
    const zip = new ZipReader(
      rawZip([
        { name: "a.sql", data: text, deflate: true },
        { name: "b.txt", data: "plain" },
      ]),
    );
    expect(new TextDecoder().decode(zip.read(zip.file("a.sql")!))).toBe(text);
    expect(new TextDecoder().decode(zip.read(zip.file("b.txt")!))).toBe("plain");

    const bad = new ZipReader(rawZip([{ name: "a.sql", data: text, deflate: true, crc: 1 }]));
    expect(() => bad.read(bad.entries[0])).toThrow(/damaged/);
  });

  test("an entry that inflates past its declared size is refused", () => {
    const zip = new ZipReader(
      rawZip([{ name: "bomb.sql", data: "A".repeat(100_000), deflate: true, declaredSize: 10 }]),
    );
    expect(() => zip.read(zip.entries[0])).toThrow(ZipError);
  });

  test("caps entries, declared size and what is unpacked", () => {
    const three = rawZip([
      { name: "a", data: "1" },
      { name: "b", data: "2" },
      { name: "c", data: "3" },
    ]);
    ZIP_LIMITS.maxEntries = 2;
    expect(() => new ZipReader(three)).toThrow(/too many files/);
    Object.assign(ZIP_LIMITS, savedLimits);

    ZIP_LIMITS.maxTotalUncompressed = 1000;
    expect(() => new ZipReader(rawZip([{ name: "a", data: "x".repeat(2000) }]))).toThrow(
      /too large once unpacked/,
    );
    Object.assign(ZIP_LIMITS, savedLimits);

    const zip = new ZipReader(rawZip([{ name: "a", data: "x".repeat(2000) }]));
    expect(() => zip.read(zip.entries[0], 1000)).toThrow(/too large to import/);

    ZIP_LIMITS.maxExtractedTotal = 3000;
    const two = new ZipReader(
      rawZip([
        { name: "a", data: "x".repeat(2000) },
        { name: "b", data: "y".repeat(2000) },
      ]),
    );
    two.read(two.entries[0]);
    expect(() => two.read(two.entries[1])).toThrow(/too large to import/);
  });

  test("not a zip", () => {
    expect(() => new ZipReader(new TextEncoder().encode("hello, this is no zip at all"))).toThrow(
      ZipError,
    );
  });
});

describe("SQL dump parser", () => {
  const wanted = () => true;

  test("mysqldump: extended inserts, escapes, binary and conditional comments", () => {
    const sql = `-- MySQL dump 10.13
/*!40101 SET NAMES utf8mb4 */;
/*M!999999\\- enable the sandbox mode */
DROP TABLE IF EXISTS \`invoices\`;
CREATE TABLE \`invoices\` (
  \`id\` int unsigned NOT NULL AUTO_INCREMENT,
  \`invoice_number\` varchar(255) NOT NULL,
  \`notes\` text,
  \`total\` bigint NOT NULL,
  \`hash\` varbinary(4) DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  KEY \`invoices_total_index\` (\`total\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
LOCK TABLES \`invoices\` WRITE;
/*!40000 ALTER TABLE \`invoices\` DISABLE KEYS */;
INSERT INTO \`invoices\` VALUES (1,'INV-1','It\\'s done; line\\nnext \\\\ end',12345,_binary 'ab'),(2,'INV-2',NULL,-500,0x0102);
/*!40000 ALTER TABLE \`invoices\` ENABLE KEYS */;
UNLOCK TABLES;
`;
    const dump = parseSqlDump(sql, wanted);
    expect(dump.dialect).toBe("mysql");
    const rows = rowsOf(dump, "invoices");
    expect(rows).toHaveLength(2);
    expect(rows[0].invoice_number).toBe("INV-1");
    expect(rows[0].notes).toBe("It's done; line\nnext \\ end");
    expect(rows[0].total).toBe(12345);
    expect(rows[1].notes).toBeNull();
    expect(rows[1].total).toBe(-500);
    expect(rows[1].hash).toBeInstanceOf(Uint8Array);
  });

  test("pg_dump: COPY blocks, \\N, escapes, a function body and INSERTs with casts", () => {
    const sql = `--
-- PostgreSQL database dump
--
\\restrict abc123
SET statement_timeout = 0;
SET standard_conforming_strings = on;
CREATE FUNCTION public.f() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN INSERT INTO x VALUES (1); RETURN NEW; END; $$;
CREATE TABLE public.invoices (
    id integer NOT NULL,
    invoice_number character varying(255) NOT NULL,
    notes text,
    total bigint NOT NULL
);
COPY public.invoices (id, invoice_number, notes, total) FROM stdin;
4\tINV-4\ttab\\there\\nnew line\t700
1\tINV-1\t\\N\t12345
\\.
CREATE TABLE public.taxes (
    id integer NOT NULL,
    name character varying(255),
    percent numeric(5,2)
);
INSERT INTO public.taxes (id, name, percent) VALUES (1, 'VAT ''std''', 20.00::numeric);
INSERT INTO public.taxes VALUES (2, E'Line\\nTwo', NULL);
\\unrestrict abc123
`;
    const dump = parseSqlDump(sql, wanted);
    expect(dump.dialect).toBe("postgres");
    const invoices = rowsOf(dump, "invoices");
    expect(invoices.map((r) => r.invoice_number)).toEqual(["INV-4", "INV-1"]);
    expect(invoices[0].notes).toBe("tab\there\nnew line");
    expect(invoices[1].notes).toBeNull();
    expect(Number(invoices[1].total)).toBe(12345);
    const taxes = rowsOf(dump, "taxes");
    expect(taxes[0].name).toBe("VAT 'std'");
    expect(Number(taxes[0].percent)).toBe(20);
    expect(taxes[1].name).toBe("Line\nTwo");
  });

  test("parseCopyLine splits on tabs and reads escapes", () => {
    expect(parseCopyLine("1\t\\N\ta\\\\b\t\\t")).toEqual(["1", null, "a\\b", "\t"]);
  });

  test("sqlite .dump: no column list, '' quotes, blobs, replace() and unistr() newlines", () => {
    const sql = `PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE IF NOT EXISTS "invoices" ("id" integer primary key autoincrement not null, "invoice_number" varchar not null, "notes" text, "total" integer not null, "raw" blob);
INSERT INTO invoices VALUES(1,'INV-1',replace('Ömer''s Café\\nSecond line','\\n',char(10)),12345,X'0A0B');
INSERT INTO invoices VALUES(2,'INV-2',unistr('a\\u000ab'),99,NULL);
CREATE INDEX "invoices_total_index" on "invoices" ("total");
COMMIT;
`;
    const dump = parseSqlDump(sql, wanted);
    expect(dump.dialect).toBe("sqlite");
    const rows = rowsOf(dump, "invoices");
    expect(rows[0].notes).toBe("Ömer's Café\nSecond line");
    expect(rows[1].notes).toBe("a\nb");
    expect(rows[0].raw).toBeInstanceOf(Uint8Array);
  });

  test("tells dialects apart and finds the Laravel table prefix", () => {
    expect(detectDialect("-- MySQL dump 10.13\nCREATE TABLE `a` (`id` int);")).toBe("mysql");
    expect(detectDialect("-- PostgreSQL database dump\nCOPY public.a (id) FROM stdin;")).toBe(
      "postgres",
    );
    expect(detectDialect('PRAGMA foreign_keys=OFF;\nCREATE TABLE "a" ("id");')).toBe("sqlite");
    expect(detectTablePrefix("CREATE TABLE `cr_migrations` (`id` int);")).toBe("cr_");

    const dump = parseSqlDump(
      "CREATE TABLE `cr_migrations` (`id` int, `migration` varchar(255));\nINSERT INTO `cr_migrations` VALUES (1,'x');\nCREATE TABLE `cr_invoices` (`id` int);",
      wanted,
    );
    expect(dump.prefix).toBe("cr_");
    expect(rowsOf(dump, "migrations")).toHaveLength(1);
    expect(dump.allTables.has("invoices")).toBe(true);
  });

  test("keeps only the wanted tables", () => {
    const dump = parseSqlDump(
      "CREATE TABLE `a` (`id` int);\nINSERT INTO `a` VALUES (1);\nCREATE TABLE `b` (`id` int);\nINSERT INTO `b` VALUES (2);",
      (t) => t === "a",
    );
    expect(rowsOf(dump, "a")).toHaveLength(1);
    expect(rowsOf(dump, "b")).toHaveLength(0);
    expect(dump.allTables.has("b")).toBe(true);
  });
});

describe("SQLite database file", () => {
  test("reads tables from an untrusted file without touching anything else", () => {
    const db = new Database(":memory:");
    db.run("CREATE TABLE migrations (id INTEGER, migration TEXT)");
    db.run("INSERT INTO migrations VALUES (1, '2022_03_06_070829_update_crater_version_606')");
    db.run("CREATE TABLE invoices (id INTEGER, total INTEGER, notes TEXT)");
    db.run("INSERT INTO invoices VALUES (1, 12345, 'a''b')");
    db.run("CREATE TABLE secrets (v TEXT)");
    const bytes = new Uint8Array(db.serialize());
    db.close();

    expect(isSqliteFile(bytes)).toBe(true);
    const dump = readSqliteFile(bytes, (t) => t !== "secrets");
    expect(dump.dialect).toBe("sqlite");
    expect(rowsOf(dump, "invoices")).toEqual([{ id: 1, total: 12345, notes: "a'b" }]);
    expect(rowsOf(dump, "secrets")).toEqual([]);
    expect(dump.allTables.has("secrets")).toBe(true);
  });

  test("refuses bytes that are not a SQLite file", () => {
    expect(isSqliteFile(new TextEncoder().encode("SQLite format 2"))).toBe(false);
    expect(() => readSqliteFile(new Uint8Array(200), () => true)).toThrow();
  });
});

// ---- Version detection on minimal synthetic dumps ---------------------------

function dumpWith(migrations: string[], extra = ""): string {
  const rows = migrations.map((m, i) => `(${i + 1},'${m}',1)`).join(",");
  return `-- MySQL dump 10.13
CREATE TABLE \`migrations\` (\`id\` int, \`migration\` varchar(255), \`batch\` int);
INSERT INTO \`migrations\` VALUES ${rows};
CREATE TABLE \`settings\` (\`id\` int, \`option\` varchar(255), \`value\` varchar(255));
INSERT INTO \`settings\` VALUES (1,'version','9.9.9');
CREATE TABLE \`companies\` (\`id\` int, \`name\` varchar(255));
INSERT INTO \`companies\` VALUES (1,'Synthetic Co');
CREATE TABLE \`invoices\` (\`id\` int, \`company_id\` int);
${extra}`;
}

const zipOf = (sql: string, name = "db-dumps/mysql-app.sql") => buildZip([{ name, data: sql }]);

describe("version detection", () => {
  test("Crater 6.x", () => {
    const backup = openBackup(
      zipOf(
        dumpWith(
          ["2014_10_12_000000_create_users_table", "2022_03_06_070829_update_crater_version_606"],
          "CREATE TABLE `customers` (`id` int);\nCREATE TABLE `payments` (`id` int, `invoice_id` int);",
        ),
      ),
    );
    expect(backup.info.app).toBe("crater");
    expect(backup.info.version).toBe("9.9.9");
    expect(backup.info.paymentShape).toBe("invoice_column");
    expect(backup.companies.map((c) => c.name)).toEqual(["Synthetic Co"]);
  });

  test("Crater before 5.0 is refused with a hint to update", () => {
    try {
      openBackup(zipOf(dumpWith(["2021_01_01_000000_update_crater_version_400"])));
      throw new Error("no error");
    } catch (err) {
      expect(err).toBeInstanceOf(BackupError);
      expect((err as BackupError).code).toBe("OLD_VERSION");
    }
  });

  test("InvoiceShelf 2.x keeps payments.invoice_id", () => {
    const backup = openBackup(
      zipOf(
        dumpWith(
          ["2022_03_06_070829_update_crater_version_606", "2024_07_12_235756_update_version_130"],
          "CREATE TABLE `payments` (`id` int, `invoice_id` int);",
        ),
      ),
    );
    expect(backup.info.app).toBe("invoiceshelf");
    expect(backup.info.paymentShape).toBe("invoice_column");
  });

  test("InvoiceShelf 3.x links payments through allocations, under either table name", () => {
    const old = openBackup(
      zipOf(
        dumpWith(
          [
            "2026_01_01_000000_consolidate_base_schema",
            "2026_08_02_230400_replace_payment_invoice_with_allocations",
          ],
          "CREATE TABLE `payments` (`id` int, `amount` int);\nCREATE TABLE `payment_allocations` (`payment_id` int, `invoice_id` int, `amount` int);",
        ),
      ),
    );
    expect(old.info.app).toBe("invoiceshelf");
    expect(old.info.paymentShape).toBe("allocations");

    const renamed = openBackup(
      zipOf(
        dumpWith(
          [
            "2026_01_01_000000_consolidate_base_schema",
            "2026_09_27_190911_rename_customer_payment_storage",
          ],
          "CREATE TABLE `customer_payments` (`id` int, `amount` int);\nCREATE TABLE `customer_payment_allocations` (`payment_id` int, `invoice_id` int, `amount` int);",
        ),
      ),
    );
    expect(renamed.info.paymentShape).toBe("allocations");
  });

  test("other Laravel apps and empty zips are refused", () => {
    expect(() => openBackup(zipOf(dumpWith(["2014_10_12_000000_create_users_table"])))).toThrow(
      /not from Crater or InvoiceShelf/,
    );
    expect(() => openBackup(buildZip([{ name: "readme.txt", data: "hi" }]))).toThrow(
      /no database dump/,
    );
  });

  test("reads a gzipped dump", () => {
    const sql = dumpWith(
      ["2022_03_06_070829_update_crater_version_606"],
      "CREATE TABLE `customers` (`id` int);",
    );
    const zip = buildZip([{ name: "db-dumps/mysql-app.sql.gz", data: gzipSync(sql) }]);
    expect(openBackup(zip).info.app).toBe("crater");
  });

  test("a zip full of files under the same last two folders is read in one go", () => {
    const sql = dumpWith(
      ["2022_03_06_070829_update_crater_version_606"],
      "CREATE TABLE `customers` (`id` int);",
    );
    const files = Array.from({ length: 60_000 }, (_, i) => ({
      name: `${i}/storage/app/public/1/a.png`,
      data: "",
    }));
    const backup = openBackup(buildZip([{ name: "db-dumps/mysql-app.sql", data: sql }, ...files]));
    const started = performance.now();
    expect(backup.readCompany("1").expenses).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("mapping helpers", () => {
  test("amounts are cents", () => {
    expect(cents(12345)).toBe(123.45);
    expect(cents("-500")).toBe(-5);
    expect(cents(null)).toBe(0);
    expect(cents(1)).toBe(0.01);
  });

  test("dates keep the day, whatever the column type", () => {
    expect(isoDate("2026-11-20 00:00:00")).toBe("2026-11-20");
    expect(isoDate("2026-11-20")).toBe("2026-11-20");
    expect(isoDate(null)).toBeNull();
    expect(isoDate("2028-02-29")).toBe("2028-02-29");
    expect(isoDate("2026-02-30")).toBeNull();
    expect(isoDate("0000-00-00")).toBeNull();
    expect(isoDate("0000-00-00 00:00:00")).toBeNull();
  });

  test("morph types of every app name the same model", () => {
    expect(morphName("Crater\\Models\\Expense")).toBe("expense");
    expect(morphName("App\\Models\\Expense")).toBe("expense");
    expect(morphName("expense")).toBe("expense");
  });

  test("notes lose their HTML", () => {
    expect(htmlToText("<p>Thanks &amp; regards</p><p>Line<br>two</p>")).toBe(
      "Thanks & regards\nLine\ntwo",
    );
    expect(htmlToText('<ul><li class="a">One  </li><li>Two&#33;</li></ul>')).toBe("- One\n- Two!");
    // Not a character.
    expect(htmlToText("<p>&#99999999;</p>")).toBe("&#99999999;");
  });

  test("a long text of a broken file is read as fast as any other", () => {
    for (const part of ["<a", "<li", "<", "&a", "\t"]) {
      const long = part.repeat(1_000_000);
      expect(htmlToText(`<p>${long}|</p>`)?.length).toBe(part === "\t" ? 1 : long.length + 1);
    }
  });

  test("payment modes", () => {
    expect(mapPaymentMethod("Bank Transfer")).toBe("bank_transfer");
    expect(mapPaymentMethod("Cash")).toBe("cash");
    expect(mapPaymentMethod("Cheque")).toBe("check");
    expect(mapPaymentMethod("Credit Card")).toBe("card");
    expect(mapPaymentMethod("PayPal")).toBe("other");
    expect(mapPaymentMethod(null)).toBe("bank_transfer");
  });

  test("Crater's recurring presets", () => {
    expect(mapCronFrequency("0 0 * * *")).toMatchObject({ frequency: "daily", interval: 1 });
    expect(mapCronFrequency("0 0 * * 0")).toMatchObject({ frequency: "weekly", interval: 1 });
    expect(mapCronFrequency("0 5 */15 * *")).toMatchObject({ frequency: "daily", interval: 15 });
    expect(mapCronFrequency("0 0 1 * *")).toMatchObject({ frequency: "monthly", interval: 1 });
    expect(mapCronFrequency("0 0 1 */6 *")).toMatchObject({ frequency: "monthly", interval: 6 });
    expect(mapCronFrequency("0 0 1 1 *")).toMatchObject({ frequency: "yearly", interval: 1 });
    expect(mapCronFrequency("*/30 * * * *")).toMatchObject({
      frequency: "daily",
      subdaily: true,
    });
    expect(mapCronFrequency("0 0 1,15 * *")).toBeNull();
  });

  test("the last of a number of runs", () => {
    const monthly = { frequency: "monthly", interval: 1, subdaily: false } as const;
    expect(lastRunDate("2027-01-31", monthly, 1)).toBe("2027-01-31");
    expect(lastRunDate("2027-01-31", monthly, 2)).toBe("2027-02-28");
    expect(lastRunDate("2027-01-01", { ...monthly, interval: 6 }, 3)).toBe("2028-01-01");
    expect(lastRunDate("2027-01-01", { ...monthly, frequency: "weekly" }, 3)).toBe("2027-01-15");
    // Over 1,000 years away: no limit, and no date the calendar cannot hold.
    expect(lastRunDate("2027-01-01", { ...monthly, frequency: "daily" }, 2 ** 31)).toBeNull();
  });
});

describe("what an error says", () => {
  test("a dump that cannot be read is told by its line, without quoting it", () => {
    const sql =
      "CREATE TABLE users (id int);\nCREATE TABLE customers (id int, email text);\nINSERT INTO customers VALUES (1, @secret@example.com);\n";
    let message = "";
    try {
      parseSqlDump(sql, () => true);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("Unexpected character (dump line 3)");
  });
});
