import { Banknote, Clock, FileText, Pencil, Receipt } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { CustomerStatementDialog } from "@/components/customers/CustomerStatementDialog";
import { SentStatementsCard } from "@/components/customers/SentStatementsCard";
import { DisputedBadge, invoiceStatusKey } from "@/components/invoices/InvoiceStatus";
import { usePageTrail } from "@/components/layout/page-trail";
import { PaymentMethodList, type PaymentMethodListItem } from "@/components/PaymentMethodList";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CustomFieldRows } from "@/components/shared/CustomFieldValues";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCan } from "@/hooks/use-can";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { parseAddressList } from "@/lib/email-list";
import { formatApiError } from "@/lib/format-api-error";
import { pushRecentlyViewed } from "@/lib/recently-viewed";
import type { SentStatement } from "@/lib/statement-log";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

/**
 * Read-only customer detail page. Opening a customer from the list or search
 * lands here; editing is an explicit action (pencil → /customers/:id/edit).
 */
export default function CustomerView() {
  const { t } = useTranslation();
  const plural = usePlural();
  const canEdit = useCan()("customers", "update");
  const customFields = useCustomFields();
  const { id } = useParams();
  const navigate = useNavigate();
  const [customer, setCustomer] = useState<any | null>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [statementOpen, setStatementOpen] = useState(false);
  const [statementLog, setStatementLog] = useState<SentStatement[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodListItem[]>([]);
  const [removingMethodId, setRemovingMethodId] = useState<string | null>(null);
  const [removingMethod, setRemovingMethod] = useState(false);
  // Revenue and outstanding are summed across currencies in the base currency.
  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );

  const loadStatementLog = useCallback(() => {
    if (id) api.listSentStatements(id).then((r) => setStatementLog(r.data));
  }, [id]);

  useEffect(() => {
    if (!id) return;
    api.getCustomer(id).then((r) => {
      setCustomer(r.data);
      if (r.data?.name) {
        pushRecentlyViewed({
          type: "customer",
          id,
          label: r.data.name,
          sublabel: r.data.email ?? undefined,
        });
      }
    });
    api.listInvoices({ customer_id: id, limit: "50" }).then((r) => setInvoices(r.data.items));
    api.getCustomerPaymentMethods(id).then((r) => setPaymentMethods(r.data));
    loadStatementLog();
  }, [id, loadStatementLog]);

  const handleRemoveMethod = async () => {
    if (!id || !removingMethodId) return;
    setRemovingMethod(true);
    try {
      await api.deleteCustomerPaymentMethod(id, removingMethodId);
      setPaymentMethods((prev) => prev.filter((m) => m.id !== removingMethodId));
      setRemovingMethodId(null);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setRemovingMethod(false);
    }
  };

  usePageTrail(
    customer ? [{ label: t("nav.customers"), href: "/customers" }, { label: customer.name }] : null,
  );

  if (!customer) {
    return (
      <div className="flex justify-center py-20" role="status">
        <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
        <span className="sr-only">{t("common.loading")}</span>
      </div>
    );
  }

  const addressParts = [
    customer.address_line1,
    customer.address_line2,
    [customer.postal_code, customer.city].filter(Boolean).join(" "),
    customer.state,
    customer.country,
  ].filter(Boolean);

  // The main address first.
  const emails = [customer.email, ...(parseAddressList(customer.extra_emails ?? "") ?? [])].filter(
    Boolean,
  );

  const contactRows: Array<[string, string]> = [
    [t("customers.contact_person"), customer.contact_person],
    // One per line.
    [t("customers.email"), emails.join("\n")],
    [t("customers.phone"), customer.phone],
    [t("customers.tax_id"), customer.tax_id],
  ].filter((row): row is [string, string] => !!row[1]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 mb-2">
        <div>
          <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
            {customer.name}
          </h1>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate("/customers")}>
            {t("common.back")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setStatementOpen(true)}>
            <Receipt className="h-4 w-4" />
            {t("customers.statement")}
          </Button>
          {canEdit && (
            <Button size="sm" onClick={() => navigate(`/customers/${id}/edit`)}>
              <Pencil className="h-4 w-4" />
              {t("common.edit")}
            </Button>
          )}
        </div>
      </div>

      {id && (
        <CustomerStatementDialog
          open={statementOpen}
          onOpenChange={setStatementOpen}
          customerId={id}
          recipients={customer.statement_recipients}
          onSent={loadStatementLog}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr] gap-6 items-start">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t("customers.contact_info")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {contactRows.length === 0 &&
                addressParts.length === 0 &&
                !customer.notes &&
                Object.keys(customer.custom_fields ?? {}).length === 0 && (
                  <p className="text-sm text-muted-foreground">-</p>
                )}
              {contactRows.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4 text-sm">
                  <span className="text-muted-foreground">{label}</span>
                  <span className="text-right break-all whitespace-pre-line">{value}</span>
                </div>
              ))}
              {addressParts.length > 0 && (
                <div className="flex justify-between gap-4 text-sm">
                  <span className="text-muted-foreground">{t("customers.address")}</span>
                  <span className="text-right">{addressParts.join(", ")}</span>
                </div>
              )}
              <CustomFieldRows
                fields={customFields}
                place="customer"
                values={customer.custom_fields}
                labels={customer.custom_field_labels}
              />
              {customer.notes && (
                <div className="text-sm">
                  <span className="text-muted-foreground">{t("invoices.notes")}</span>
                  <p className="mt-1 whitespace-pre-wrap">{customer.notes}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {id && (
            <SentStatementsCard
              customerId={id}
              log={statementLog}
              canSend={customer.statement_recipients.length > 0}
              onSent={loadStatementLog}
            />
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t("portal.saved_cards")}</CardTitle>
            </CardHeader>
            <CardContent>
              <PaymentMethodList
                methods={paymentMethods}
                empty={t("customers.saved_cards_empty")}
                onRemove={canEdit ? (methodId) => setRemovingMethodId(methodId) : undefined}
              />
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Card className="min-w-fit flex-1 basis-36">
              <CardContent className="pt-4 pb-3">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Banknote className="h-3.5 w-3.5" />
                  <span className="text-xs font-medium">{t("customers.total_revenue")}</span>
                </div>
                <p className="text-lg font-semibold tabular-nums">
                  {formatCurrency(customer.total_revenue || 0, baseCurrency)}
                </p>
              </CardContent>
            </Card>
            <Card className="min-w-fit flex-1 basis-36">
              <CardContent className="pt-4 pb-3">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <Clock className="h-3.5 w-3.5" />
                  <span className="text-xs font-medium">{t("dashboard.outstanding")}</span>
                </div>
                <p className="text-lg font-semibold tabular-nums">
                  {formatCurrency(customer.outstanding, baseCurrency)}
                </p>
              </CardContent>
            </Card>
            <Card className="min-w-fit flex-1 basis-36">
              <CardContent className="pt-4 pb-3">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <FileText className="h-3.5 w-3.5" />
                  <span className="text-xs font-medium">{t("nav.invoices")}</span>
                </div>
                <p className="text-lg font-semibold tabular-nums">{customer.invoice_count || 0}</p>
                {customer.credit_note_count > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {plural("invoices.credit_note_count", customer.credit_note_count)}
                  </p>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t("customers.recent_invoices")}</CardTitle>
            </CardHeader>
            <CardContent>
              {invoices.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">
                  {t("customers.no_invoices")}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("customers.invoice_number")}</TableHead>
                      <TableHead>{t("customers.date")}</TableHead>
                      <TableHead className="text-right">{t("common.total")}</TableHead>
                      <TableHead>{t("invoices.status")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoices.map((inv: any) => (
                      <TableRow
                        key={inv.id}
                        className="cursor-pointer hover:bg-accent/50 transition-colors"
                        onClick={() => navigate(`/invoices/${inv.id}`)}
                      >
                        <TableCell className="font-medium">{inv.invoice_number}</TableCell>
                        <TableCell className="text-muted-foreground">
                          {formatDate(inv.issue_date)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatCurrency(inv.total, inv.currency)}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <StatusBadge status={inv.status}>
                              {t(invoiceStatusKey(inv))}
                            </StatusBadge>
                            <DisputedBadge since={inv.disputed_at} />
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={removingMethodId !== null}
        onOpenChange={(o) => {
          if (!o) setRemovingMethodId(null);
        }}
        title={t("portal.remove_card")}
        description={t("portal.remove_card_confirm")}
        variant="destructive"
        confirmLabel={t("portal.remove_card")}
        onConfirm={handleRemoveMethod}
        loading={removingMethod}
      />
    </div>
  );
}
