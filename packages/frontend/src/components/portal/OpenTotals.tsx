import { useTranslation } from "@/i18n";
import { openTotals } from "@/lib/portal-payment";
import { formatCurrency } from "@/lib/utils";

/** What the customer still has to pay on the invoices of the list, for each currency. */
export function OpenTotals({ invoices }: { invoices: Parameters<typeof openTotals>[0] }) {
  const { t } = useTranslation();
  const totals = openTotals(invoices);
  if (invoices.length === 0) return null;
  return (
    <section
      aria-labelledby="open-totals"
      className="mb-8 rounded-lg border bg-card px-4 py-4 sm:px-5"
    >
      <h2 id="open-totals" className="text-sm text-muted-foreground">
        {t("portal.open_total")}
      </h2>
      {totals.length === 0 ? (
        <p className="mt-1 font-medium">{t("portal.nothing_open")}</p>
      ) : (
        <ul className="mt-1 flex flex-wrap gap-x-10 gap-y-3">
          {totals.map(({ currency, open, overdue }) => (
            <li key={currency} className="tabular-nums">
              <span className="text-2xl font-semibold [overflow-wrap:anywhere]">
                {formatCurrency(open, currency)}
              </span>
              {overdue > 0 && (
                <span className="block text-sm text-destructive">
                  {t("portal.overdue_part", { amount: formatCurrency(overdue, currency) })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
