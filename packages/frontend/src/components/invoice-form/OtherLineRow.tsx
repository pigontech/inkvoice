import { LineShell } from "@/components/invoice-form/LineShell";
import type { LineItem } from "@/components/invoice-form/types";
import { useTranslation } from "@/i18n";
import type { LineKind } from "@/lib/line-kinds";
import { cn, formatCurrency } from "@/lib/utils";

/** The text over the columns of the numbers, with room for the amount of a subtotal. */
const TEXT_GRID =
  "grid grid-cols-[1rem_minmax(0,1fr)_auto_1.75rem] gap-x-2 [grid-template-areas:'drag_text_amount_remove']";

export const KIND_LABELS = {
  heading: "invoice_form.kind_heading",
  text: "invoice_form.kind_text",
  subtotal: "invoice_form.kind_subtotal",
} as const satisfies Record<Exclude<LineKind, "item">, string>;

interface OtherLineRowProps {
  item: LineItem & { kind: keyof typeof KIND_LABELS };
  index: number;
  currency: string;
  /** What a subtotal comes to. */
  amount: number | null;
  error?: string;
  inputId: string;
  onUpdate: (index: number, field: "description", value: string) => void;
  onRemove: (index: number) => void;
  onEnter: (index: number) => void;
}

/** A heading, a text or a subtotal between the items. */
export function OtherLineRow({
  item,
  index,
  currency,
  amount,
  error,
  inputId,
  onUpdate,
  onRemove,
  onEnter,
}: OtherLineRowProps) {
  const { t } = useTranslation();
  const errorId = `${inputId}-error`;
  const label = t(KIND_LABELS[item.kind]);

  return (
    <LineShell
      sortId={item._key}
      grid={TEXT_GRID}
      canRemove
      onRemove={() => onRemove(index)}
      onEnter={() => onEnter(index)}
      error={error}
      errorId={errorId}
    >
      <textarea
        id={inputId}
        rows={1}
        value={item.description}
        onChange={(e) => onUpdate(index, "description", e.target.value)}
        maxLength={500}
        placeholder={label}
        aria-label={label}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? errorId : undefined}
        className={cn(
          "field-sizing-content min-h-8 w-full min-w-0 resize-none rounded-md border border-input bg-transparent px-2.5 py-[5px] text-base leading-5 outline-none transition-colors placeholder:font-normal placeholder:text-muted-foreground md:text-sm",
          "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          "aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30",
          amount === null ? "[grid-column:text/amount]" : "[grid-area:text]",
          item.kind !== "text" && "font-semibold",
        )}
      />
      {amount !== null && (
        <span className="flex h-8 items-center text-sm font-semibold tabular-nums [grid-area:amount]">
          {formatCurrency(amount, currency)}
        </span>
      )}
    </LineShell>
  );
}
