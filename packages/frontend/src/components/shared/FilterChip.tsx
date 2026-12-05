import { X } from "lucide-react";

/**
 * Classes for a toolbar filter button while its filter is on, so a set filter
 * reads at a glance next to the ones left at their default.
 */
export const activeFilterButtonClass =
  "border-primary bg-brand-soft text-primary hover:bg-brand-tint/60 hover:text-primary aria-expanded:bg-brand-tint/60 aria-expanded:text-primary";

interface FilterChipProps {
  label: string;
  value: string;
  /** Accessible name of the remove button, such as "Remove filter: Customer". */
  removeLabel: string;
  onRemove: () => void;
}

/** One filter in effect, shown as "Label: value" with a button that removes it. */
export function FilterChip({ label, value, removeLabel, onRemove }: FilterChipProps) {
  return (
    <span className="inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full border border-border bg-card pr-1 pl-2.5 text-xs">
      <span className="truncate">
        {label}: <strong className="font-semibold">{value}</strong>
      </span>
      <button
        type="button"
        aria-label={removeLabel}
        title={removeLabel}
        onClick={onRemove}
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </span>
  );
}
