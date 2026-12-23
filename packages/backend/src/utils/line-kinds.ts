import { round2 } from "./currency";
import { HttpError } from "./http-error";

/**
 * What a line of an invoice or quote is. Only an "item" has a quantity, a price
 * and a tax. The others give the document its order: a "heading", a "text", and
 * a "subtotal" of the items above it.
 */
export const LINE_KINDS = ["item", "text", "heading", "subtotal"] as const;

export type LineKind = (typeof LINE_KINDS)[number];

export const isItem = (line: { kind?: LineKind | null }) => !line.kind || line.kind === "item";

/**
 * What each subtotal comes to, null for every other line: the items since the
 * last heading or subtotal, at the amounts the document shows for them. It is
 * worked out here and never stored.
 */
export function subtotalAmounts<T extends { kind?: LineKind | null }>(
  lines: T[],
  amountOf: (line: T) => number,
): (number | null)[] {
  let sum = 0;
  return lines.map((line) => {
    if (isItem(line)) {
      sum += amountOf(line);
      return null;
    }
    if (line.kind === "text") return null;
    const amount = round2(sum);
    sum = 0;
    return line.kind === "subtotal" ? amount : null;
  });
}

interface EnteredLine {
  kind?: LineKind | null;
  description: string;
  quantity: number;
  unit_price: number;
  unit?: string;
}

/** A line that is no item has a text and a place, and nothing else. */
const NO_ITEM = {
  product_id: null,
  quantity: 0,
  unit_price: 0,
  unit: "",
  tax_id: null,
  tax_rate: 0,
  taxes: null,
  custom_fields: undefined,
};

/**
 * The lines of a document as they are stored. A client from before the kinds,
 * such as an older version of the app, sends a heading back as a line with its
 * text and no quantity: `saved` are the lines the document has, which tell what
 * it was. A subtotal without a text gets `subtotalText`.
 */
export function storableLines<T extends EnteredLine>(
  lines: T[],
  subtotalText: () => string,
  saved: { kind: LineKind; description: string }[] = [],
): (T & { kind: LineKind; unit: string })[] {
  const known = saved.filter((line) => !isItem(line));
  const kindOf = (line: T): LineKind => {
    if (line.kind) return line.kind;
    if (line.quantity !== 0) return "item";
    const at = known.findIndex((s) => s.description.trim() === line.description.trim());
    return at < 0 ? "item" : known.splice(at, 1)[0].kind;
  };

  const stored = lines.map((line) => {
    const kind = kindOf(line);
    if (kind === "item") return { ...line, kind, unit: line.unit || "piece" };
    const description = line.description.trim();
    return {
      ...line,
      ...NO_ITEM,
      kind,
      description: description || (kind === "subtotal" ? subtotalText() : ""),
    };
  });
  if (stored.length > 0 && !stored.some(isItem)) {
    const message = "Add at least one item with a quantity and a price";
    throw new HttpError(400, message, { items: [message] }, "VALIDATION_FAILED");
  }
  return stored;
}
