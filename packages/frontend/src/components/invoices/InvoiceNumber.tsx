import { Eye, Globe, ReceiptText } from "lucide-react";
import { useTranslation } from "@/i18n";
import { cn, formatDate } from "@/lib/utils";

const DRAFT_PREFIX = "DRAFT-";

/**
 * An invoice number as screens write it. A draft carries a placeholder number
 * ("DRAFT-9dc4c9") until it is sent; its prefix is written in the interface
 * language.
 */
export function useInvoiceNumberLabel(): (invoiceNumber: string) => string {
  const { t } = useTranslation();
  return (invoiceNumber) =>
    invoiceNumber.startsWith(DRAFT_PREFIX)
      ? `${t("invoices.draft_number_prefix")}-${invoiceNumber.slice(DRAFT_PREFIX.length)}`
      : invoiceNumber;
}

export function isDraftNumber(invoiceNumber: string): boolean {
  return invoiceNumber.startsWith(DRAFT_PREFIX);
}

interface InvoiceNumberProps {
  invoice: {
    invoice_number: string;
    type?: string | null;
    is_published?: number | boolean | null;
    first_viewed_at?: string | null;
    last_viewed_at?: string | null;
    peppol_status?: string | null;
  };
}

/**
 * The invoice number with the marks the invoice list shows beside it: credit
 * note, published, viewed and the PEPPOL state. Draft numbers are muted, as on
 * the invoice page. The invoice list and the dashboard both use it.
 */
export function InvoiceNumber({ invoice }: InvoiceNumberProps) {
  const { t } = useTranslation();
  const label = useInvoiceNumberLabel();
  const peppol = invoice.peppol_status;
  return (
    <span className="inline-flex items-center gap-1.5">
      {invoice.type === "credit_note" && <ReceiptText className="h-3.5 w-3.5 text-warning" />}
      <span className={cn(isDraftNumber(invoice.invoice_number) && "text-muted-foreground")}>
        {label(invoice.invoice_number)}
      </span>
      {!!invoice.is_published && <Globe className="h-3.5 w-3.5 text-muted-foreground" />}
      {invoice.first_viewed_at && (
        <span
          role="img"
          title={t("invoices.viewed_on", {
            date: formatDate(invoice.last_viewed_at || invoice.first_viewed_at),
          })}
          aria-label={t("invoices.viewed")}
        >
          <Eye className="h-3.5 w-3.5 text-success" />
        </span>
      )}
      {peppol && (
        <span
          role="img"
          title={t(`peppol.status_${peppol}`)}
          aria-label={t(`peppol.status_${peppol}`)}
        >
          <Globe
            className={cn(
              "h-3.5 w-3.5",
              peppol === "delivered"
                ? "text-success"
                : peppol === "sent"
                  ? "text-warning"
                  : peppol === "failed" || peppol === "rejected"
                    ? "text-destructive"
                    : "text-info",
            )}
          />
        </span>
      )}
    </span>
  );
}
