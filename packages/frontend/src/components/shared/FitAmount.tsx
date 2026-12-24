import { Fragment } from "react";

/** About how wide a text is, in letter heights, with some room to spare. */
function widthInEm(text: string): number {
  let width = 0;
  for (const char of text) width += /\d/.test(char) ? 0.62 : /[\s.,'’]/.test(char) ? 0.32 : 0.75;
  return width;
}

interface FitAmountProps {
  /** The figure on one line, or parts of it that can go below each other. */
  text: string | string[];
  /** The smallest letters, in rem. */
  smallest?: number;
}

/**
 * A figure in the size of the text around it, and in smaller letters only when
 * it would run out of its place. It takes the width it is given, so inside a
 * flex box it needs one. A browser without container units keeps the usual size.
 */
export function FitAmount({ text, smallest = 0.75 }: FitAmountProps) {
  return (
    <span className="@container block">
      {[text].flat().map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two parts can read the same
        <Fragment key={i}>
          {i > 0 && " "}
          <span
            className="leading-none whitespace-nowrap"
            style={{
              fontSize: `max(${smallest}rem, min(1em, calc(100cqi / ${widthInEm(part).toFixed(2)})))`,
            }}
          >
            {part}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
