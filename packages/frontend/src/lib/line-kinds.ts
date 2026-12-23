import { round2 } from "@/lib/utils";

/**
 * What a line of an invoice or quote is. Only an "item" has a quantity, a price
 * and a tax; the others give the document its order. The server's LineKind.
 */
export type LineKind = "item" | "text" | "heading" | "subtotal";

export const isItem = (line: { kind?: LineKind | null }) => !line.kind || line.kind === "item";

/**
 * What each subtotal comes to, null for every other line: the items since the
 * last heading or subtotal, at the amounts shown for them (the server's
 * subtotalAmounts).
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
