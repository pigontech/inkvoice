import { Download, FileText, MessageSquare } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { CustomerFiles } from "@/components/invoices/CustomerFiles";
import { invoiceStatusKey } from "@/components/invoices/InvoiceStatus";
import { MessageList } from "@/components/invoices/MessageList";
import { PaymentMethodList, type PaymentMethodListItem } from "@/components/PaymentMethodList";
import { OpenTotals } from "@/components/portal/OpenTotals";
import { type PortalQuote, PortalQuotes } from "@/components/portal/PortalQuotes";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { isNotFound, LoadFailed } from "@/components/shared/LoadFailed";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useTranslation } from "@/i18n";
import type { CustomerFile } from "@/lib/invoice-files";
import type { InvoiceMessage } from "@/lib/invoice-messages";
import {
  getPortalPayHandler,
  type PortalDownload,
  payProblem,
  portalBalance,
} from "@/lib/portal-payment";
import { cn, formatCurrency, formatDate, setAmountLocale } from "@/lib/utils";

interface PortalCustomer {
  name: string;
  email: string | null;
}

interface PortalInvoice {
  id: string;
  type: string;
  invoice_number: string;
  status: string;
  total: number;
  open_amount: number;
  /** What settles it until a day, while its early-payment discount runs. */
  early_payment: { amount: number; until: string } | null;
  currency: string;
  issue_date: string;
  due_date: string | null;
  /** What opens its page; null when it can't be opened. */
  share_token: string | null;
  message_count: number;
  files: CustomerFile[];
}

/** From here on the table has room for 99.999.999,99, a long status and both buttons in German. */
const WIDE = "(min-width: 1024px)";

export default function ClientPortal() {
  const { t } = useTranslation();
  const { token } = useParams<{ token: string }>();
  // An email about a message leads to the messages of its invoice.
  const [searchParams] = useSearchParams();
  const wantedId = useRef(searchParams.get("invoice"));
  const [customer, setCustomer] = useState<PortalCustomer | null>(null);
  const [business, setBusiness] = useState({ name: "", logo: "" });
  const [invoices, setInvoices] = useState<PortalInvoice[]>([]);
  const [quotes, setQuotes] = useState<PortalQuote[]>([]);
  const [downloads, setDownloads] = useState<PortalDownload[]>([]);
  // Null when they could not be read: the page then leaves them out.
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodListItem[] | null>(null);
  const [stripeEnabled, setStripeEnabled] = useState(false);
  const [saveCardOffered, setSaveCardOffered] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [openCommentsId, setOpenCommentsId] = useState<string | null>(null);
  const [commentsByInvoice, setCommentsByInvoice] = useState<Record<string, InvoiceMessage[]>>({});
  const [failedComments, setFailedComments] = useState<Record<string, boolean>>({});
  const [draftComment, setDraftComment] = useState<Record<string, string>>({});
  const [postingId, setPostingId] = useState<string | null>(null);
  const [removingMethodId, setRemovingMethodId] = useState<string | null>(null);
  const [removingMethod, setRemovingMethod] = useState(false);
  // Only one of the two layouts is on the page, and what is open or half written is kept up here.
  const wide = useMediaQuery(WIDE);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    (async () => {
      try {
        const [res, saved] = await Promise.all([
          api.getPortalInvoices(token),
          api.getPortalPaymentMethods(token).then(
            (r) => r.data,
            () => null,
          ),
        ]);
        if (!cancelled) {
          setCustomer(res.data.customer);
          setBusiness({
            name: res.data.settings?.company_name?.trim() || "",
            logo: res.data.settings?.company_logo || "",
          });
          setAmountLocale(res.data.amount_locale);
          setInvoices(res.data.invoices);
          setQuotes(res.data.quotes);
          setDownloads(res.data.downloads);
          setStripeEnabled(!!res.data.stripe_enabled);
          setSaveCardOffered(!!res.data.save_card_offered);
          setPaymentMethods(saved);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      setAmountLocale(null);
    };
  }, [token]);

  // Somebody with the portals of two businesses can tell the tabs apart.
  useEffect(() => {
    const previous = document.title;
    document.title = `${t("portal.customer_portal")} · ${business.name || "Inkvoice"}`;
    return () => {
      document.title = previous;
    };
  }, [business.name, t]);

  const handleRemoveMethod = async () => {
    if (!token || !removingMethodId) return;
    setRemovingMethod(true);
    try {
      await api.deletePortalPaymentMethod(token, removingMethodId);
      setPaymentMethods((prev) => prev && prev.filter((m) => m.id !== removingMethodId));
      setRemovingMethodId(null);
    } catch {
      toast.error(t("portal.remove_card_failed"));
    } finally {
      setRemovingMethod(false);
    }
  };

  const loadComments = async (invoiceId: string) => {
    if (!token) return;
    setFailedComments((prev) => ({ ...prev, [invoiceId]: false }));
    try {
      const res = await api.getPortalInvoiceComments(token, invoiceId);
      setCommentsByInvoice((prev) => ({ ...prev, [invoiceId]: res.data }));
    } catch {
      setFailedComments((prev) => ({ ...prev, [invoiceId]: true }));
    }
  };

  const toggleComments = (invoiceId: string) => {
    if (openCommentsId === invoiceId) {
      setOpenCommentsId(null);
      return;
    }
    setOpenCommentsId(invoiceId);
    if (!commentsByInvoice[invoiceId]) void loadComments(invoiceId);
  };

  const submitComment = async (invoiceId: string) => {
    if (!token) return;
    const body = (draftComment[invoiceId] || "").trim();
    if (!body) return;
    setPostingId(invoiceId);
    try {
      const res = await api.postPortalInvoiceComment(token, invoiceId, body);
      setDraftComment((prev) => ({ ...prev, [invoiceId]: "" }));
      const earlier = commentsByInvoice[invoiceId];
      if (earlier) {
        setCommentsByInvoice((prev) => ({
          ...prev,
          [invoiceId]: [...(prev[invoiceId] ?? earlier), res.data],
        }));
      } else {
        // The messages before it are not on the page yet.
        await loadComments(invoiceId);
      }
    } catch {
      toast.error(t("portal.comment_failed"));
    } finally {
      setPostingId(null);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the list is there
  useEffect(() => {
    const id = wantedId.current;
    if (loading || !id) return;
    wantedId.current = null;
    if (!invoices.some((inv) => inv.id === id)) return;
    toggleComments(id);
    requestAnimationFrame(() => {
      document.getElementById(`invoice-${id}`)?.scrollIntoView({ block: "start" });
    });
  }, [loading, invoices]);

  const payHandler = getPortalPayHandler();

  const handlePay = async (invoice: PortalInvoice) => {
    if (!payHandler) return;
    setPayingId(invoice.id);
    try {
      const res = await payHandler({
        invoice_id: invoice.id,
        amount: invoice.early_payment?.amount ?? invoice.open_amount,
        currency: invoice.currency,
        description: `${t("public.invoice")} ${invoice.invoice_number}`,
      });
      if (res?.url) {
        window.location.href = res.url;
      } else {
        toast.error(t(payProblem()));
      }
    } catch (err) {
      toast.error(t(payProblem(err instanceof ApiError ? err.code : undefined)));
    } finally {
      setPayingId(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center" role="status">
        <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
        <span className="sr-only">{t("common.loading")}</span>
      </div>
    );
  }

  if (loadError && !isNotFound(loadError)) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <LoadFailed error={loadError} />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <FileText className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-muted-foreground">
            {t("portal.portal_expired")}
          </h2>
        </div>
      </div>
    );
  }

  const number = (inv: PortalInvoice, className?: string) => (
    <>
      {inv.share_token ? (
        <Link
          to={`/public/invoice/${inv.share_token}`}
          // A new page, as only the invoice's own may load Stripe's card form.
          reloadDocument
          className={cn(
            "font-medium text-primary underline underline-offset-4 hover:no-underline",
            className,
          )}
        >
          {inv.invoice_number}
        </Link>
      ) : (
        <span className={className}>{inv.invoice_number}</span>
      )}
      {inv.type === "credit_note" && (
        <span className="block font-sans text-xs text-muted-foreground">
          {t("public.credit_note")}
        </span>
      )}
    </>
  );

  const status = (inv: PortalInvoice) => (
    <StatusBadge status={inv.status}>{t(invoiceStatusKey(inv))}</StatusBadge>
  );

  const amounts = (inv: PortalInvoice) => {
    const balance = portalBalance(inv);
    return (
      <>
        {formatCurrency(inv.total, inv.currency)}
        {balance !== null && balance !== inv.total && (
          <span className="block text-xs font-normal text-muted-foreground">
            {t("record_payment.balance_due", { amount: formatCurrency(balance, inv.currency) })}
          </span>
        )}
        {balance !== null && inv.early_payment && (
          <span className="ml-auto block max-w-60 text-xs font-normal text-muted-foreground">
            {t("public.early_payment", {
              reduced: formatCurrency(inv.early_payment.amount, inv.currency),
              date: formatDate(inv.early_payment.until),
              full: formatCurrency(balance, inv.currency),
            })}
          </span>
        )}
      </>
    );
  };

  const askButton = (
    inv: PortalInvoice,
    look: { variant: "ghost" | "outline"; size: "sm" | "lg" },
  ) => {
    const count = commentsByInvoice[inv.id]?.length ?? inv.message_count ?? 0;
    return (
      <Button
        {...look}
        className={cn(look.size === "lg" && "h-11 px-4")}
        onClick={() => toggleComments(inv.id)}
        aria-expanded={openCommentsId === inv.id}
        aria-controls={`comments-${inv.id}`}
      >
        <MessageSquare className="h-3.5 w-3.5" />
        {count > 0
          ? t("portal.messages_count", { count: String(count) })
          : t("portal.ask_question")}
      </Button>
    );
  };

  const payButton = (inv: PortalInvoice, size: "sm" | "lg") =>
    stripeEnabled &&
    payHandler &&
    (portalBalance(inv) ?? 0) > 0 &&
    inv.early_payment?.amount !== 0 && (
      <Button
        size={size}
        className={cn(size === "lg" && "h-11 px-4")}
        onClick={() => handlePay(inv)}
        disabled={payingId === inv.id}
      >
        {payingId === inv.id ? t("public.redirecting") : t("portal.pay_now")}
      </Button>
    );

  const files = (inv: PortalInvoice) =>
    token && (
      <CustomerFiles
        files={inv.files}
        url={(file) => api.portalFileUrl(token, inv.id, file.id)}
        className="max-w-xl"
      />
    );

  const thread = (inv: PortalInvoice) => {
    const comments = commentsByInvoice[inv.id];
    return (
      <div className="max-w-2xl space-y-3">
        {comments?.length ? (
          <MessageList
            messages={comments}
            customerLabel={t("portal.you")}
            staffLabel={t("portal.staff")}
          />
        ) : failedComments[inv.id] ? (
          <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            <span className="text-destructive">{t("portal.messages_failed")}</span>
            <Button variant="outline" size="lg" onClick={() => loadComments(inv.id)}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t(comments ? "portal.no_comments" : "common.loading")}
          </p>
        )}
        <div className="space-y-2">
          <Textarea
            rows={2}
            value={draftComment[inv.id] || ""}
            onChange={(e) => setDraftComment((prev) => ({ ...prev, [inv.id]: e.target.value }))}
            placeholder={t("portal.comment_placeholder")}
            aria-label={t("portal.comment_placeholder")}
            maxLength={4000}
          />
          <div className="flex justify-end">
            <Button
              size={wide ? "sm" : "lg"}
              className={cn(!wide && "h-11 px-4")}
              onClick={() => submitComment(inv.id)}
              disabled={postingId === inv.id || !(draftComment[inv.id] || "").trim()}
            >
              {postingId === inv.id ? t("common.saving") : t("portal.send")}
            </Button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="flex min-h-14 items-center gap-3 border-b bg-card px-4 py-2 sm:px-6">
        {business.name && business.logo ? (
          // On white, as on the invoice: a dark logo is lost on a dark page.
          <img
            src={business.logo}
            alt=""
            className="h-9 w-auto max-w-20 shrink-0 rounded-sm bg-white object-contain p-0.5 sm:max-w-28"
          />
        ) : (
          <FileText className="h-5 w-5 shrink-0" />
        )}
        {business.name ? (
          <div className="min-w-0 leading-tight">
            <p className="font-semibold [overflow-wrap:anywhere]">{business.name}</p>
            <p className="text-sm text-muted-foreground">{t("portal.customer_portal")}</p>
          </div>
        ) : (
          <span className="font-semibold">{t("portal.customer_portal")}</span>
        )}
      </header>

      <main className="max-w-5xl mx-auto py-8 px-4">
        {customer && (
          <div className="mb-6">
            <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em] wrap-anywhere">
              {customer.name}
            </h1>
            {customer.email && (
              <p className="text-muted-foreground wrap-anywhere">{customer.email}</p>
            )}
          </div>
        )}

        <OpenTotals invoices={invoices} />

        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t("invoices.title")}</h2>
          {downloads.length > 0 && token && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-muted-foreground">{t("portal.download_year")}</span>
              {downloads.map((period) => (
                <a
                  key={`${period.year}-${period.quarter}`}
                  href={api.portalZipUrl(token, period)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-mono hover:bg-accent transition-colors max-sm:py-2.5"
                >
                  <Download className="h-3 w-3" />
                  {period.quarter
                    ? t("portal.quarter", {
                        quarter: String(period.quarter),
                        year: String(period.year),
                      })
                    : period.year}
                </a>
              ))}
            </div>
          )}
        </div>

        {invoices.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground">{t("portal.no_invoices")}</div>
        ) : wide ? (
          <div className="rounded-lg border bg-card overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="text-left px-3 py-3 font-medium">#</th>
                  <th className="text-left px-3 py-3 font-medium">{t("invoices.issue_date")}</th>
                  <th className="text-left px-3 py-3 font-medium">{t("invoices.due_date")}</th>
                  <th className="text-left px-3 py-3 font-medium">{t("invoices.status")}</th>
                  <th className="text-right px-3 py-3 font-medium">{t("common.total")}</th>
                  <th className="relative text-right px-3 py-3 font-medium">
                    <span className="sr-only">{t("common.actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => {
                  const open = openCommentsId === inv.id;
                  return (
                    <Fragment key={inv.id}>
                      <tr
                        id={`invoice-${inv.id}`}
                        className={cn("last:border-b-0", inv.files.length === 0 && "border-b")}
                      >
                        <td className="px-3 py-3 font-mono text-xs whitespace-nowrap">
                          {number(inv)}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          {formatDate(inv.issue_date)}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          {inv.due_date ? formatDate(inv.due_date) : "-"}
                        </td>
                        <td className="px-3 py-3">{status(inv)}</td>
                        <td className="px-3 py-3 text-right font-medium">{amounts(inv)}</td>
                        <td className="px-3 py-3 text-right">
                          <div className="inline-flex items-center gap-2 justify-end">
                            {askButton(inv, { variant: "ghost", size: "sm" })}
                            {payButton(inv, "sm")}
                          </div>
                        </td>
                      </tr>
                      {inv.files.length > 0 && (
                        <tr className="border-b last:border-b-0">
                          <td colSpan={6} className="px-3 pb-4">
                            {files(inv)}
                          </td>
                        </tr>
                      )}
                      {open && (
                        <tr
                          id={`comments-${inv.id}`}
                          className="bg-muted/30 border-b last:border-b-0"
                        >
                          <td colSpan={6} className="px-3 py-4">
                            {thread(inv)}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <ul
            aria-label={t("invoices.title")}
            className="divide-y divide-border rounded-lg border bg-card"
          >
            {invoices.map((inv) => (
              <li key={inv.id} id={`invoice-${inv.id}`} className="space-y-3 p-4">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <div className="font-mono text-sm">
                    {number(inv, "-my-2.5 inline-block py-2.5 [overflow-wrap:anywhere]")}
                  </div>
                  {status(inv)}
                </div>
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-sm">
                  <p className="text-muted-foreground">
                    {t(inv.due_date ? "invoices.due_date" : "invoices.issue_date")}
                    <span className="block text-foreground">
                      {formatDate(inv.due_date ?? inv.issue_date)}
                    </span>
                  </p>
                  <p className="ml-auto text-right text-base font-medium">{amounts(inv)}</p>
                </div>
                <div className="flex flex-wrap justify-end gap-2 *:grow sm:*:grow-0">
                  {payButton(inv, "lg")}
                  {askButton(inv, { variant: "outline", size: "lg" })}
                </div>
                {files(inv)}
                {openCommentsId === inv.id && <div id={`comments-${inv.id}`}>{thread(inv)}</div>}
              </li>
            ))}
          </ul>
        )}

        <PortalQuotes quotes={quotes} wide={wide} />

        {/* Without a saved card, only where the customer can save one. */}
        {paymentMethods && (paymentMethods.length > 0 || saveCardOffered) && (
          <div className="mt-8">
            <h2 className="text-lg font-semibold mb-3">{t("portal.saved_cards")}</h2>
            <PaymentMethodList
              methods={paymentMethods}
              empty={t("portal.saved_cards_empty")}
              onRemove={(id) => setRemovingMethodId(id)}
            />
          </div>
        )}
      </main>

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
