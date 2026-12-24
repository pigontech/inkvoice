import { DocumentText } from "@/components/invoices/DocumentText";
import { Checkbox } from "@/components/ui/checkbox";
import { useUnitLabel } from "@/hooks/use-unit-label";
import { formatCurrency, formatNumber } from "@/lib/utils";

export interface QuoteOption {
  id: string;
  description: string;
  quantity: number;
  unit: string | null;
  /** What it adds to the total of the quote, with its tax. */
  adds: number;
}

interface OptionListProps {
  options: QuoteOption[];
  chosen: string[];
  onChange: (chosen: string[]) => void;
  currency: string;
  /** Whether the descriptions are Markdown. */
  markdown: boolean;
  disabled?: boolean;
  "aria-labelledby"?: string;
}

/** The optional lines of a quote with a box to tick each: the whole row is the target. */
export function OptionList({
  options,
  chosen,
  onChange,
  currency,
  markdown,
  disabled = false,
  "aria-labelledby": labelledBy,
}: OptionListProps) {
  const unitLabel = useUnitLabel();
  const toggle = (id: string, checked: boolean) =>
    onChange(checked ? [...chosen, id] : chosen.filter((other) => other !== id));

  return (
    <ul aria-labelledby={labelledBy} className="divide-y divide-border rounded-lg border">
      {options.map(({ id, description, quantity, unit, adds }) => (
        <li key={id}>
          <label className="flex min-h-12 cursor-pointer items-start gap-3 px-3 py-3 hover:bg-accent/50 sm:px-4">
            <Checkbox
              className="mt-0.5 size-5"
              checked={chosen.includes(id)}
              onCheckedChange={(checked) => toggle(id, checked)}
              disabled={disabled}
            />
            <span className="min-w-0 flex-1 whitespace-pre-line text-sm wrap-anywhere">
              <DocumentText text={description} markdown={markdown} />
              {quantity !== 1 && (
                <span className="block text-xs text-muted-foreground">
                  {formatNumber(quantity)} {unit ? unitLabel(unit) : ""}
                </span>
              )}
            </span>
            <span className="shrink-0 text-sm font-medium tabular-nums">
              {adds < 0 ? "−" : "+"} {formatCurrency(Math.abs(adds), currency)}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}
