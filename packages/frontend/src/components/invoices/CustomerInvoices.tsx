import { useNavigate } from "react-router-dom";
import { InvoiceNumber } from "@/components/invoices/InvoiceNumber";
import {
  DisputedBadge,
  InvoiceOpenAmount,
  invoiceStatusKey,
} from "@/components/invoices/InvoiceStatus";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY } from "@/components/shared/PhoneRow";
import { StatusBadge } from "@/components/shared/StatusBadge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTranslation } from "@/i18n";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

/** A customer's latest invoices, on the customer's page and in the form. */
export function CustomerInvoices({ invoices }: { invoices: any[] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className={MAIN_COLUMN}>{t("customers.invoice_number")}</TableHead>
          <TableHead className={WIDE_ONLY}>{t("customers.date")}</TableHead>
          <TableHead className="text-right">{t("common.total")}</TableHead>
          <TableHead>{t("invoices.status")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {invoices.map((inv) => (
          <TableRow
            key={inv.id}
            className="cursor-pointer hover:bg-accent/50 transition-colors"
            onClick={() => navigate(`/invoices/${inv.id}`)}
          >
            <TableCell className={cn(MAIN_COLUMN, "font-medium")}>
              {/* A long number wraps, so it doesn't push the card out of the page. */}
              <div className="sm:w-max sm:max-w-40 sm:whitespace-normal sm:wrap-anywhere">
                <InvoiceNumber invoice={inv} />
              </div>
              <PhoneLine>{formatDate(inv.issue_date)}</PhoneLine>
            </TableCell>
            <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
              {formatDate(inv.issue_date)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatCurrency(inv.total, inv.currency)}
              <InvoiceOpenAmount invoice={inv} />
            </TableCell>
            <TableCell>
              <div className="flex items-center gap-2">
                <StatusBadge status={inv.status}>{t(invoiceStatusKey(inv))}</StatusBadge>
                <DisputedBadge since={inv.disputed_at} />
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
