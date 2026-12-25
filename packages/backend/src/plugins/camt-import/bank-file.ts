// From the bytes of an uploaded file to the lines of a statement: which
// characters, which format, and for a CSV which layout.

import { decode, decodeFile } from "../../utils/decode-file";
import { isCamt, parseCamt } from "./camt-parser";
import { type CsvLayout, type CsvLook, lookAtCsv, readCsv } from "./csv-statement";
import { isOfx, parseOfx } from "./ofx-parser";
import {
  MAX_FILE_BYTES,
  noStatement,
  type Statement,
  type StatementFormat,
  StatementRefused,
} from "./statement";

export const TEXT_ENCODINGS = ["utf-8", "windows-1252", "windows-1254", "utf-16le"] as const;
export type TextEncoding = (typeof TEXT_ENCODINGS)[number];

/** Words above the bookings of a Turkish bank that read the same in both character sets. */
const TURKISH = /\b(Tarih|Tutar|Bakiye|Dekont)\b/;

export interface OpenedFile {
  format: StatementFormat;
  text: string;
  encoding: TextEncoding;
}

/** Finds out what a file is, or says why it is no statement. */
export function openFile(
  bytes: Uint8Array,
  { turkish = false, encoding }: { turkish?: boolean; encoding?: TextEncoding } = {},
): OpenedFile {
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new StatementRefused("TOO_LARGE", "The file is too large to be a bank statement");
  }
  const start = decode(bytes.subarray(0, 4), "windows-1252");
  if (start === "%PDF") {
    throw new StatementRefused(
      "PDF",
      "A PDF can't be read. Download the statement as CAMT.053, OFX or CSV",
    );
  }
  if (start.startsWith("PK")) {
    throw new StatementRefused(
      "ARCHIVE",
      "This is a ZIP archive or an Excel file. Unpack it, or save it as CSV",
    );
  }
  const file = encoding
    ? { text: decode(bytes, encoding), encoding }
    : decodeFile(bytes, () =>
        turkish || TURKISH.test(decode(bytes, "windows-1252")) ? "windows-1254" : "windows-1252",
      );
  const { text } = file;
  if (isCamt(text)) return { format: "camt", ...file };
  if (isOfx(text)) return { format: "ofx", ...file };
  if (/^\s*<(!doctype )?html/i.test(text)) {
    throw new StatementRefused(
      "WEB_PAGE",
      "This is a web page and not a statement: the bank may have signed you out before the download",
    );
  }
  if (/^\s*</.test(text)) {
    throw noStatement();
  }
  if (/^:20:/m.test(text) && /^:61:/m.test(text)) {
    throw new StatementRefused(
      "MT940",
      "MT940 files can't be read. Download the statement as CAMT.053, OFX or CSV",
    );
  }
  return { format: "csv", ...file };
}

/** What an upload is, and for a CSV how it would be read. */
export const lookAt = (file: OpenedFile, chosen?: Partial<CsvLayout>): CsvLook | null =>
  file.format === "csv" ? lookAtCsv(file.text, file.encoding, chosen) : null;

/** The bookings of a file. A CSV needs its layout. */
export function readFile(file: OpenedFile, layout?: CsvLayout): Statement {
  if (file.format === "camt") return parseCamt(file.text);
  if (file.format === "ofx") return parseOfx(file.text);
  if (!layout) {
    throw new StatementRefused("BAD_COLUMNS", "Say what is in the columns of this file");
  }
  return readCsv(file.text, layout);
}
