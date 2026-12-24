import { Link } from "react-router-dom";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { useTranslation } from "@/i18n";
import type { QuoteKind } from "@/lib/quote-kind";
import { formatCurrency, formatDate } from "@/lib/utils";

export interface PortalQuote {
  id: string;
  kind: QuoteKind;
  quote_number: string;
  status: string;
  total: number;
  currency: string;
  issue_date: string;
  valid_until: string | null;
  /** What opens its public page, where the customer accepts or declines it. */
  share_token: string;
}

/** The customer's quotes and pro forma invoices in the portal: a table, or a list where there is no room for one. */
export function PortalQuotes({ quotes, wide }: { quotes: PortalQuote[]; wide: boolean }) {
  const { t } = useTranslation();
  if (quotes.length === 0) return null;

  const link = (quote: PortalQuote, className = "") => (
    <>
      <Link
        to={`/public/quote/${quote.share_token}`}
        className={`font-medium text-primary underline underline-offset-4 hover:no-underline ${className}`}
      >
        {quote.quote_number}
      </Link>
      {quote.kind === "proforma" && (
        <span className="mt-0.5 block font-sans text-xs text-muted-foreground">
          {t("public.proforma")}
        </span>
      )}
    </>
  );
  const status = ({ kind, status }: PortalQuote) => (
    <StatusBadge status={status}>
      {t(
        status === "converted"
          ? "portal.quote_invoiced"
          : kind === "proforma"
            ? "portal.quote_open"
            : `quotes.status_${status}`,
      )}
    </StatusBadge>
  );

  return (
    <section id="quotes" aria-labelledby="quotes-title" className="mt-10 scroll-mt-4">
      <h2 id="quotes-title" className="mb-4 text-lg font-semibold">
        {t("quotes.title")}
      </h2>
      {wide ? (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="px-3 py-3 font-medium">#</th>
                <th className="px-3 py-3 font-medium">{t("quotes.issue_date")}</th>
                <th className="px-3 py-3 font-medium">{t("quotes.valid_until")}</th>
                <th className="px-3 py-3 font-medium">{t("quotes.status")}</th>
                <th className="px-3 py-3 text-right font-medium">{t("common.total")}</th>
              </tr>
            </thead>
            <tbody>
              {quotes.map((quote) => (
                <tr key={quote.id} className="border-b last:border-b-0">
                  <td className="px-3 py-3 font-mono text-xs whitespace-nowrap">{link(quote)}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{formatDate(quote.issue_date)}</td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    {quote.valid_until ? formatDate(quote.valid_until) : "-"}
                  </td>
                  <td className="px-3 py-3">{status(quote)}</td>
                  <td className="px-3 py-3 text-right font-medium">
                    {formatCurrency(quote.total, quote.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul
          aria-labelledby="quotes-title"
          className="divide-y divide-border rounded-lg border bg-card"
        >
          {quotes.map((quote) => (
            <li key={quote.id} className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <div className="font-mono text-sm">
                  {link(quote, "-my-2.5 inline-block py-2.5 [overflow-wrap:anywhere]")}
                </div>
                {status(quote)}
              </div>
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-sm">
                <p className="text-muted-foreground">
                  {t(quote.valid_until ? "quotes.valid_until" : "quotes.issue_date")}
                  <span className="block text-foreground">
                    {formatDate(quote.valid_until ?? quote.issue_date)}
                  </span>
                </p>
                <p className="ml-auto text-right text-base font-medium">
                  {formatCurrency(quote.total, quote.currency)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
