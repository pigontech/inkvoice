import { round2 } from "@/lib/utils";

/**
 * What a line of an invoice or quote is. Only an "item" has a quantity, a price
 * and a tax; the others give the document its order. The server's LineKind.
 */
export type LineKind = "item" | "text" | "heading" | "subtotal";

export const isItem = (line: { kind?: LineKind | null }) => !line.kind || line.kind === "item";

/**
 * Whether a line is in the total: every item, but an option of a quote only
 * once it is chosen (the server's isCounted).
 */
export const isCounted = (line: {
  kind?: LineKind | null;
  is_optional?: boolean | number;
  is_selected?: boolean | number;
}) => isItem(line) && (!line.is_optional || !!line.is_selected);

/**
 * What each subtotal comes to, null for every other line: the items since the
 * last heading or subtotal that are in the total, at the amounts shown for them
 * (the server's subtotalAmounts).
 */
export function subtotalAmounts<T extends Parameters<typeof isCounted>[0]>(
  lines: T[],
  amountOf: (line: T) => number,
): (number | null)[] {
  let sum = 0;
  return lines.map((line) => {
    if (isItem(line)) {
      if (isCounted(line)) sum += amountOf(line);
      return null;
    }
    if (line.kind === "text") return null;
    const amount = round2(sum);
    sum = 0;
    return line.kind === "subtotal" ? amount : null;
  });
}
