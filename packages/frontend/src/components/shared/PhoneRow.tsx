import type { ReactNode } from "react";

// A list on a phone has the columns that fit beside each other. What the other
// columns say is below the row's first one, so nobody has to swipe a row.

/** Classes of a column that a phone has no room for. */
export const WIDE_ONLY = "max-sm:hidden";

/** Classes of the column that takes what is left, where a long name wraps. */
export const MAIN_COLUMN = "max-sm:w-full max-sm:[overflow-wrap:anywhere] max-sm:whitespace-normal";

/** Classes of a name or an address that wraps before the table gets wider than the page. */
export const WRAPPED = "sm:min-w-40 whitespace-normal [overflow-wrap:anywhere]";

/** On a phone, what the row's hidden columns say. */
export function PhoneLine({ children }: { children: ReactNode }) {
  return (
    <span className="mt-0.5 block text-xs font-normal text-muted-foreground sm:hidden">
      {children}
    </span>
  );
}
