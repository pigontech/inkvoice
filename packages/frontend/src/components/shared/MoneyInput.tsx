import { type ComponentProps, useId } from "react";
import { NumberInput } from "@/components/ui/number-input";
import { CURRENCIES } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

type MoneyInputProps = ComponentProps<typeof NumberInput> & {
  /** The amount's currency: the document's, where there is one. The business currency unless given. */
  currency?: string;
};

/**
 * A number field for an amount of money, which shows its currency before the
 * value. Screen readers hear the currency code with the field.
 */
export function MoneyInput({
  currency,
  className,
  style,
  "aria-describedby": describedBy,
  ...props
}: MoneyInputProps) {
  const business = useSettingsStore((s) => s.settings.currency) || "USD";
  const code = currency || business;
  const symbol = CURRENCIES.find((c) => c.code === code)?.symbol ?? code;
  const codeId = useId();

  return (
    <div className="relative w-full min-w-0">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-base text-muted-foreground md:text-sm"
      >
        {symbol}
      </span>
      <span id={codeId} className="sr-only">
        {code}
      </span>
      <NumberInput
        decimals={2}
        {...props}
        aria-describedby={[describedBy, codeId].filter(Boolean).join(" ")}
        className={cn("tabular-nums", className)}
        // Room for the symbol, however wide: one ch per character and a gap.
        style={{ ...style, paddingLeft: `calc(0.625rem + ${symbol.length}ch + 0.375rem)` }}
      />
    </div>
  );
}
