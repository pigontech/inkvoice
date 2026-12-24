import { type ReactNode, useRef } from "react";
import { DocumentText } from "@/components/invoices/DocumentText";
import type { QuoteOption } from "@/components/quotes/OptionList";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useUnitLabel } from "@/hooks/use-unit-label";
import { useTranslation } from "@/i18n";
import { formatCurrency, formatNumber } from "@/lib/utils";

interface QuoteLine {
  id: string;
  description: string;
  quantity: number;
  unit: string | null;
}

interface AcceptQuoteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccept: () => void;
  submitting: boolean;
  quoteNumber: string;
  companyName: string;
  /** What the quote has without its options. */
  lines: QuoteLine[];
  /** The options that are ticked; null for a quote that has none to choose from. */
  chosen: QuoteOption[] | null;
  total: number;
  taxTotal: number;
  currency: string;
  /** Whether the descriptions are Markdown. */
  markdown: boolean;
}

/**
 * The last look before a customer accepts a quote: what they take and what it
 * costs with tax. The law of the EU and the UK wants the button that binds a
 * consumer to say that they will have to pay, and nothing else.
 */
export function AcceptQuoteDialog({
  open,
  onOpenChange,
  onAccept,
  submitting,
  quoteNumber,
  companyName,
  lines,
  chosen,
  total,
  taxTotal,
  currency,
  markdown,
}: AcceptQuoteDialogProps) {
  const { t } = useTranslation();
  const unitLabel = useUnitLabel();
  // Not the button: a second Enter must not accept what nobody has read.
  const contentRef = useRef<HTMLElement>(null);

  const row = ({ id, description, quantity, unit }: QuoteLine, amount?: ReactNode) => (
    <li key={id} className="flex items-start gap-3 py-2.5">
      <span className="min-w-0 flex-1 whitespace-pre-line wrap-anywhere">
        <DocumentText text={description} markdown={markdown} />
        {quantity !== 1 && (
          <span className="block text-xs text-muted-foreground">
            {formatNumber(quantity)} {unit ? unitLabel(unit) : ""}
          </span>
        )}
      </span>
      {amount && <span className="shrink-0 font-medium tabular-nums">{amount}</span>}
    </li>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent
        initialFocus={contentRef}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-md"
      >
        <div className="border-b px-5 py-4 pr-12">
          <DialogTitle className="text-lg font-semibold">{t("public.check_title")}</DialogTitle>
          <DialogDescription className="mt-1 wrap-anywhere">
            {companyName
              ? t("public.check_quote", { number: quoteNumber, company: companyName })
              : `${t("public.quote")} ${quoteNumber}`}
          </DialogDescription>
        </div>
        <section
          ref={contentRef}
          tabIndex={-1}
          aria-label={t("public.check_title")}
          className="min-h-0 flex-1 overflow-y-auto px-5 py-2 outline-none"
        >
          {lines.length > 0 && (
            <ul className="divide-y divide-border">{lines.map((line) => row(line))}</ul>
          )}
          {chosen && (
            <>
              <h3 className="pt-3 pb-1 font-semibold">{t("public.chosen_options")}</h3>
              {chosen.length > 0 ? (
                <ul className="divide-y divide-border">
                  {chosen.map((option) =>
                    row(
                      option,
                      `${option.adds < 0 ? "−" : "+"} ${formatCurrency(Math.abs(option.adds), currency)}`,
                    ),
                  )}
                </ul>
              ) : (
                <p className="py-2.5 text-muted-foreground">{t("public.no_option_chosen")}</p>
              )}
            </>
          )}
        </section>
        <div className="border-t px-5 py-4">
          <p className="flex flex-wrap items-baseline justify-between gap-x-4">
            <span className="font-semibold">{t("common.total")}</span>
            <span className="ml-auto text-right">
              <span className="text-xl font-semibold tabular-nums">
                {formatCurrency(total, currency)}
              </span>
              {taxTotal !== 0 && (
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {t("public.total_includes_tax", { amount: formatCurrency(taxTotal, currency) })}
                </span>
              )}
            </span>
          </p>
          <div className="mt-4 flex flex-col gap-2">
            <Button
              size="lg"
              className="h-auto min-h-11 whitespace-normal py-2.5 text-base text-balance"
              onClick={onAccept}
              disabled={submitting}
            >
              {t(total > 0 ? "public.accept_to_pay" : "public.accept_quote")}
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="min-h-11 text-base"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t("common.back")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
