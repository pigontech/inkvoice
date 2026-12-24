// Opens a backup zip: finds the database dump, or the JSON file of Invoice
// Ninja, parses only the tables the importer needs, tells which app and version
// made it, and reads the chosen company into the common model.

import { gunzipSync } from "node:zlib";
import { JsonError } from "./json-members";
import type { SourceCompany, SourceCompanyData, SourceInfo } from "./model";
import { craterInfo, isCraterBackup } from "./readers/crater";
import {
  CRATER_FAMILY_TABLES,
  CraterFamilyData,
  readCompanies,
  readCompanyData,
} from "./readers/crater-family";
import { NINJA_ENTRY, NinjaBackupError, parseNinjaBackup } from "./readers/invoiceninja";
import { invoiceShelfInfo, isInvoiceShelfBackup } from "./readers/invoiceshelf";
import { str } from "./readers/values";
import { type ParsedDump, parseSqlDump, rowsOf, SqlDumpError } from "./sql-dump";
import { readSqliteFile } from "./sqlite-file";
import {
  DumpTooLargeError,
  ZIP_LIMITS,
  type ZipEntryInfo,
  ZipError,
  ZipReader,
} from "./zip-reader";

export class BackupError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export interface OpenedBackup {
  info: SourceInfo;
  companies: SourceCompany[];
  zip: ZipReader;
  readCompany(companyId: string): SourceCompanyData;
}

/** The dump a spatie/laravel-backup zip holds: db-dumps/<connection>-<database>.sql. */
function findDump(entries: ZipEntryInfo[]): ZipEntryInfo | undefined {
  const dumps = entries.filter((e) => !e.isDirectory && /\.sql(\.gz)?$/i.test(e.name));
  if (dumps.length === 0) return undefined;
  const inDumpFolder = dumps.filter((e) => /(^|\/)db-dumps\//.test(e.name));
  const pool = inDumpFolder.length > 0 ? inDumpFolder : dumps;
  return pool.reduce((a, b) => (b.uncompressedSize > a.uncompressedSize ? b : a));
}

/**
 * A SQLite database file, for a backup with no dump: Crater's files-only
 * backup of a SQLite install keeps database/database.sqlite.
 */
function findSqliteFile(entries: ZipEntryInfo[]): ZipEntryInfo | undefined {
  const files = entries.filter((e) => !e.isDirectory && /\.(sqlite3?|db)$/i.test(e.name));
  return files.find((e) => /(^|\/)database\/database\.sqlite$/i.test(e.name)) ?? files[0];
}

function readDatabase(zip: ZipReader, entry: ZipEntryInfo): Uint8Array {
  if (entry.uncompressedSize > ZIP_LIMITS.maxEntryUncompressed) throw new DumpTooLargeError();
  return zip.read(entry);
}

function readDumpText(zip: ZipReader, entry: ZipEntryInfo): string {
  let bytes = readDatabase(zip, entry);
  if (entry.name.toLowerCase().endsWith(".gz")) {
    try {
      bytes = gunzipSync(bytes, { maxOutputLength: ZIP_LIMITS.maxEntryUncompressed });
    } catch (err) {
      if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new DumpTooLargeError();
      throw new BackupError("The database dump in the backup could not be unpacked", "BAD_DUMP");
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function detect(dump: ParsedDump): SourceInfo {
  const migrations = rowsOf(dump, "migrations")
    .map((r) => str(r.migration) ?? "")
    .filter(Boolean);
  if (migrations.length === 0 || !dump.allTables.has("invoices")) {
    throw new BackupError(
      "This backup is not from Crater or InvoiceShelf (no migrations or invoices table)",
      "UNKNOWN_SOURCE",
    );
  }
  const versionRow = rowsOf(dump, "settings").find((r) => str(r.option) === "version");
  const version = versionRow ? str(versionRow.value) : null;

  if (isInvoiceShelfBackup(migrations)) return invoiceShelfInfo(dump, version, migrations);
  if (isCraterBackup(migrations)) {
    if (!dump.allTables.has("customers")) {
      throw new BackupError(
        `This backup is from Crater ${version ?? "before 5.0"}. Update Crater to 6.0.6, then make a new backup.`,
        "OLD_VERSION",
      );
    }
    return craterInfo(dump, version, migrations);
  }
  throw new BackupError(
    "This backup is not from Crater or InvoiceShelf (unknown migrations)",
    "UNKNOWN_SOURCE",
  );
}

function tooLarge(): BackupError {
  const mb = Math.round(ZIP_LIMITS.maxEntryUncompressed / 1024 / 1024);
  return new BackupError(`The database in the backup is larger than ${mb} MB`, "TOO_LARGE");
}

/** Reads something of an Invoice Ninja backup, and says why when that can't be done. */
function reading<T>(read: () => T): T {
  try {
    return read();
  } catch (err) {
    if (err instanceof DumpTooLargeError) throw tooLarge();
    if (err instanceof ZipError) throw new BackupError(err.message, "BAD_ZIP");
    if (err instanceof JsonError)
      throw new BackupError(`The backup.json could not be read: ${err.message}`, "BAD_DUMP");
    if (err instanceof NinjaBackupError) throw new BackupError(err.message, "UNKNOWN_CURRENCY");
    throw err;
  }
}

/** Invoice Ninja's backup holds one JSON file instead of a database dump. */
function openNinjaBackup(zip: ZipReader, entry: ZipEntryInfo): OpenedBackup {
  const backup = reading(() => parseNinjaBackup(readDatabase(zip, entry)));
  if (!backup) {
    throw new BackupError(
      "This backup.json is not from Invoice Ninja 5 (no company or clients)",
      "UNKNOWN_SOURCE",
    );
  }
  const { info, company } = backup;
  const readCompany = () => reading(() => backup.read(zip.entries));
  return { info, companies: [company], zip, readCompany };
}

export function openBackup(bytes: Uint8Array): OpenedBackup {
  let zip: ZipReader;
  try {
    zip = new ZipReader(bytes);
  } catch (err) {
    if (err instanceof ZipError) throw new BackupError(err.message, "BAD_ZIP");
    throw err;
  }
  const ninjaEntry = zip.file(NINJA_ENTRY);
  if (ninjaEntry) return openNinjaBackup(zip, ninjaEntry);
  const dumpEntry = findDump(zip.entries);
  const sqliteEntry = dumpEntry ? undefined : findSqliteFile(zip.entries);
  if (!dumpEntry && !sqliteEntry) {
    throw new BackupError(
      "The zip holds no database dump. Make the backup with the database included.",
      "NO_DUMP",
    );
  }

  let dump: ParsedDump;
  const wanted = (table: string) => CRATER_FAMILY_TABLES.has(table);
  try {
    dump = dumpEntry
      ? parseSqlDump(readDumpText(zip, dumpEntry), wanted)
      : readSqliteFile(readDatabase(zip, sqliteEntry!), wanted);
  } catch (err) {
    if (err instanceof DumpTooLargeError) throw tooLarge();
    if (err instanceof ZipError) throw new BackupError(err.message, "BAD_ZIP");
    if (err instanceof SqlDumpError) {
      throw new BackupError(`The database dump could not be read: ${err.message}`, "BAD_DUMP");
    }
    throw err;
  }

  const info = detect(dump);
  const data = new CraterFamilyData(dump, info);
  const companies = readCompanies(data);
  if (companies.length === 0) throw new BackupError("The backup holds no company", "NO_COMPANY");

  return {
    info,
    companies,
    zip,
    readCompany(companyId: string) {
      const company = companies.find((c) => c.id === companyId);
      if (!company) throw new BackupError("That company is not in the backup", "NO_COMPANY");
      return readCompanyData(data, company, zip.entries);
    },
  };
}
