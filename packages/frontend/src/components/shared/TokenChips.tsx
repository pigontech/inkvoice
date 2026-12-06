import { type FocusEvent, type RefObject, useRef } from "react";
import { cn } from "@/lib/utils";

type Field = HTMLInputElement | HTMLTextAreaElement;

/** A field a token can go into: its element, its value and its setter. */
export interface TokenTarget {
  ref: RefObject<Field | null>;
  value: string;
  onChange: (value: string) => void;
}

export interface TokenOption {
  token: string;
  /** A few words on what the token stands for, shown after it. */
  description?: string;
}

interface TokenChipsProps {
  /** Names the row for screen readers, unless a labelled group holds it. */
  label?: string;
  tokens: TokenOption[];
  /** The fields the row fills. The token goes into the one last in use, else the first. */
  targets: TokenTarget[];
  className?: string;
}

/**
 * Template variables or pattern tokens as small buttons. A click puts the
 * token where the cursor is in the field being edited, so nobody has to copy
 * one by hand.
 */
export function TokenChips({ label, tokens, targets, className }: TokenChipsProps) {
  // Tabbing from a field to a chip takes focus away from the field; remember
  // which field it was.
  const lastField = useRef<EventTarget | null>(null);

  const onFocus = (e: FocusEvent<HTMLButtonElement>) => {
    if (targets.some((t) => t.ref.current && t.ref.current === e.relatedTarget)) {
      lastField.current = e.relatedTarget;
    }
  };

  const insert = (token: string) => {
    const active = document.activeElement;
    const target =
      targets.find((t) => t.ref.current && t.ref.current === active) ??
      targets.find((t) => t.ref.current && t.ref.current === lastField.current) ??
      targets[0];
    if (!target) return;
    const el = target.ref.current;
    const inUse = el && (el === active || el === lastField.current);
    const start = inUse ? (el.selectionStart ?? target.value.length) : target.value.length;
    const end = inUse ? (el.selectionEnd ?? start) : start;
    target.onChange(target.value.slice(0, start) + token + target.value.slice(end));
    const caret = start + token.length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  };

  return (
    <div
      {...(label ? { role: "group", "aria-label": label } : {})}
      className={cn("flex flex-wrap items-center gap-1", className)}
    >
      {tokens.map(({ token, description }) => (
        <button
          key={token}
          type="button"
          // Keep the cursor in the field, so the token lands where it is.
          onMouseDown={(e) => e.preventDefault()}
          onFocus={onFocus}
          onClick={() => insert(token)}
          className="inline-flex items-center gap-1 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <code className="font-mono text-foreground">{token}</code>
          {description && <span className="text-muted-foreground">{description}</span>}
        </button>
      ))}
    </div>
  );
}
