import { X } from "lucide-react";
import type { InvoiceTotals } from "@/components/invoice-form/totals";
import { type TaxDef, taxLabel } from "@/components/invoice-form/types";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { useTranslation } from "@/i18n";
import { formatCurrency } from "@/lib/utils";

interface TotalsSummaryProps {
  totals: InvoiceTotals;
  currency: string;
  taxDefs: TaxDef[];
  discountType: string;
  discountValue: number;
  onDiscountChange: (type: string, value: number) => void;
  /** With an exchange rate, a foreign-currency total is also shown in the base currency. */
  baseCurrency?: string;
  exchangeRate?: number;
  /** What a quote comes to with every option; left out for one without options. */
  withAllOptions?: number;
}

/** Subtotal, an optional discount, tax per rate and the total. */
export function TotalsSummary({
  totals,
  currency,
  taxDefs,
  discountType,
  discountValue,
  onDiscountChange,
  baseCurrency,
  exchangeRate,
  withAllOptions,
}: TotalsSummaryProps) {
  const { t } = useTranslation();
  const money = (amount: number) => formatCurrency(amount, currency);
  // Named after the tax, at the rate the lines carry.
  const taxLineLabel = (taxId: string, rate: number) => {
    const td = taxDefs.find((d) => d.id === taxId);
    return td ? taxLabel({ name: td.name, rate }) : `${t("invoices.tax")} ${rate}%`;
  };
  const showBase =
    !!baseCurrency &&
    exchangeRate !== undefined &&
    currency.toUpperCase() !== baseCurrency.toUpperCase();

  return (
    <div className="mt-4 ml-auto w-full max-w-sm space-y-2 border-t border-border pt-3">
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">{t("invoices.subtotal")}</span>
        <span className="tabular-nums">{money(totals.subtotal)}</span>
      </div>
      {discountType ? (
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">{t("invoices.discount")}</span>
          <NativeSelect
            value={discountType}
            onChange={(e) => onDiscountChange(e.target.value, discountValue)}
            aria-label={t("invoice_form.discount_type")}
            className="ml-auto w-auto pr-7"
          >
            <option value="percentage">%</option>
            <option value="amount">{t("common.fixed")}</option>
          </NativeSelect>
          <NumberInput
            live
            value={discountValue}
            min={0}
            decimals={2}
            aria-label={t("invoice_form.discount_value")}
            onValueChange={(v) => onDiscountChange(discountType, v)}
            className="w-24 text-right"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("invoice_form.remove_discount")}
            onClick={() => onDiscountChange("", 0)}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      ) : (
        <button
          type="button"
          className="text-xs font-medium text-primary hover:underline"
          onClick={() => onDiscountChange("percentage", discountValue)}
        >
          + {t("invoice_form.add_discount")}
        </button>
      )}
      {totals.discount !== 0 && (
        <div className="flex justify-between gap-4 text-muted-foreground">
          <span>{t("invoices.subtotal_after_discount")}</span>
          <span className="tabular-nums">{money(totals.subtotal - totals.discount)}</span>
        </div>
      )}
      {totals.taxLines.length > 0 ? (
        totals.taxLines.map((line) => (
          <div key={`${line.taxId}-${line.rate}`} className="flex justify-between gap-4">
            <span className="text-muted-foreground">{taxLineLabel(line.taxId, line.rate)}</span>
            <span className="tabular-nums">{money(line.amount)}</span>
          </div>
        ))
      ) : (
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">{t("invoices.tax")}</span>
          <span className="tabular-nums">{money(0)}</span>
        </div>
      )}
      <div className="flex justify-between gap-4 border-t border-border pt-2 text-base font-semibold">
        <span>{t("common.total")}</span>
        <span className="tabular-nums">{money(totals.total)}</span>
      </div>
      {withAllOptions !== undefined && (
        <div className="flex justify-between gap-4 text-xs text-muted-foreground">
          <span>{t("quotes.with_all_options")}</span>
          <span className="tabular-nums">{money(withAllOptions)}</span>
        </div>
      )}
      {showBase && (
        <div className="flex justify-between gap-4 text-xs text-muted-foreground">
          <span>{t("invoices.in_base_currency", { currency: baseCurrency })}</span>
          <span className="tabular-nums">
            ≈ {formatCurrency(totals.total * (exchangeRate || 0), baseCurrency)}
          </span>
        </div>
      )}
    </div>
  );
}
