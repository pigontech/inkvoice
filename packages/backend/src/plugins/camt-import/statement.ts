// What every kind of bank file is read into: one shape for a line, and the
// few things all the readers need.

/** A statement this size and larger is refused rather than parsed. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Statements carry far fewer bookings; the cap bounds the parse. */
export const MAX_LINES = 5000;

export type StatementFormat = "camt" | "ofx" | "csv";
export type LineProblem = "date" | "amount" | "currency";

export interface StatementLine {
  /** Where it stands: the line of a CSV file, or which booking of the file it is. */
  position: number;
  /** The day the bank wrote, as YYYY-MM-DD, or "" when the file has none. */
  date: string;
  /** Above 0 for money that came in. */
  amount: number;
  currency: string;
  /** The texts that may name an invoice, best first. */
  refs: string[];
  /** Name and account number of the other side. */
  name: string | null;
  account: string | null;
  /** The bank's own id for the booking, when it gives one that tells it apart. */
  bankId: string | null;
  /** The business's own account that the statement is of, when the file says. */
  own: string | null;
  /** What tells the booking apart when the bank gives no id: texts that don't change with the columns chosen. */
  marks: string[];
  /** What could not be read, in a line that can't be used for that. */
  problem: LineProblem | null;
}

export interface Statement {
  format: StatementFormat;
  lines: StatementLine[];
  /** Bookings the bank has only noted so far. They come again once they are booked. */
  pending: number;
}

/** Why a file was refused. The app has its own words for each code. */
export type RefusalCode =
  | "TOO_LARGE"
  | "TOO_MANY_LINES"
  | "WEB_PAGE"
  | "ARCHIVE"
  | "PDF"
  | "MT940"
  | "NOT_A_STATEMENT"
  | "NO_LINES"
  | "BAD_COLUMNS";

export class StatementRefused extends Error {
  constructor(
    public code: RefusalCode,
    message: string,
  ) {
    super(message);
  }
}

export const noStatement = () =>
  new StatementRefused(
    "NOT_A_STATEMENT",
    "This does not look like a bank statement (CAMT.053, OFX or CSV)",
  );

export const tooManyLines = () =>
  new StatementRefused("TOO_MANY_LINES", "The statement carries too many bookings to import");

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** The text between two tags: entities as characters, one space between the words. */
export const textOf = (xml: string): string =>
  xml
    .replace(
      /&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d{1,7})|#x([\da-f]{1,6}));/gi,
      (all, name, dec, hex) => {
        if (name) return ENTITIES[name.toLowerCase()];
        const code = dec ? Number(dec) : Number.parseInt(hex, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : all;
      },
    )
    .replace(/\s+/g, " ")
    .trim();

/** The texts of a line without empty ones and repeats. */
export const textsOf = (texts: (string | null)[]): string[] => [
  ...new Set(texts.filter((text): text is string => !!text)),
];

/**
 * An id that stands on more than one line of an account is none: some banks
 * write the same one on every line.
 */
export function dropSharedIds(lines: StatementLine[]): StatementLine[] {
  const seen = new Map<string, number>();
  const key = (line: StatementLine) => `${line.own}\n${line.bankId}`;
  for (const line of lines) {
    if (line.bankId) seen.set(key(line), (seen.get(key(line)) ?? 0) + 1);
  }
  return lines.map((line) =>
    line.bankId && seen.get(key(line))! > 1 ? { ...line, bankId: null } : line,
  );
}
