import { StatusBadge } from "@/components/shared/StatusBadge";
import { useTranslation } from "@/i18n";

/** The status of a quote. A draft with a public link is no draft to the customer, who can accept it. */
export function QuoteStatusBadge({
  quote,
}: {
  quote: { status: string; is_published?: number | boolean | null };
}) {
  const { t } = useTranslation();
  const status = quote.status === "draft" && quote.is_published ? "published" : quote.status;
  return <StatusBadge status={status}>{t(`quotes.status_${status}`)}</StatusBadge>;
}
