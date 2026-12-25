import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { useInvoiceNumberLabel } from "@/components/invoices/InvoiceNumber";
import { usePageTrail } from "@/components/layout/page-trail";
import { CustomerCombobox } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormField } from "@/components/shared/FormField";
import { FormPage } from "@/components/shared/FormPage";
import { RepeatEvery } from "@/components/shared/RepeatEvery";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { usePlural } from "@/hooks/use-plural";
import { useStillHere } from "@/hooks/use-still-here";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { savedRun, todayIso, upcomingRuns } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency, formatDate } from "@/lib/utils";

/** An invoice a schedule can copy, as the invoice list gives it. */
interface TemplateOption {
  id: string;
  invoice_number: string;
  total: number;
  /** With late fees, which stay behind: what a copy comes to. */
  copy_total?: number;
  currency: string;
  issue_date: string;
  /** Set when it offers a discount for paying early. */
  cash_discount_type: string | null;
}

export default function RecurringInvoiceFormPage() {
  const { id } = useParams();
  // Its own form each: the details of one are not saved over another.
  return <RecurringInvoiceForm key={id ?? "new"} />;
}

function RecurringInvoiceForm() {
  const navigate = useNavigate();
  const isHere = useStillHere();
  const { t } = useTranslation();
  const plural = usePlural();
  const numberLabel = useInvoiceNumberLabel();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id;
  // The chosen customer's invoices, and whose they are once loaded.
  const [invoices, setInvoices] = useState<TemplateOption[]>([]);
  const [invoicesFor, setInvoicesFor] = useState("");
  // A saved schedule's template, kept as an option when it belongs to
  // another customer (schedules made before the list was filtered).
  const [savedTemplate, setSavedTemplate] = useState<TemplateOption | null>(null);
  // Names of the files the customer gets with the chosen invoice, and so with
  // every invoice the schedule makes from it.
  const [files, setFiles] = useState<string[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [templateInvoiceId, setTemplateInvoiceId] = useState("");
  const [frequency, setFrequency] = useState("monthly");
  const [intervalValue, setIntervalValue] = useState(1);
  const [nextRunDate, setNextRunDate] = useState(todayIso());
  // The date a schedule was loaded with, and the day of the month it started on.
  const [run, setRun] = useState<{ date: string; day: number } | null>(null);
  const [endDate, setEndDate] = useState("");
  const [autoSend, setAutoSend] = useState(false);
  const [autoBill, setAutoBill] = useState(false);
  const [hasSavedMethod, setHasSavedMethod] = useState(false);
  const [loading, setLoading] = useState(false);
  // Shown under the fields once Save was tried, and cleared as each is filled.
  const [errors, setErrors] = useState<{ customer?: string; template?: string }>({});
  const { dirty, markSaved } = useDirty({
    customerId,
    templateInvoiceId,
    frequency,
    intervalValue,
    nextRunDate,
    endDate,
    autoSend,
    autoBill,
  });

  usePageTrail([
    { label: t("nav.recurring"), href: "/recurring" },
    { label: isEdit ? t("recurring.edit_schedule") : t("recurring.new_schedule") },
  ]);

  // Only the customer's own invoices: the copy goes to this customer, so a
  // template from someone else would bring their lines and terms.
  useEffect(() => {
    if (!customerId) {
      setInvoices([]);
      setInvoicesFor("");
      return;
    }
    let cancelled = false;
    api
      .listInvoices({ customer_id: customerId, limit: "100" })
      .then((r) => {
        if (cancelled) return;
        setInvoices(r.data.items);
        setInvoicesFor(customerId);
      })
      .catch(() => {
        if (cancelled) return;
        setInvoices([]);
        setInvoicesFor(customerId);
      });
    return () => {
      cancelled = true;
    };
  }, [customerId]);

  // Read again when the tab comes back: the link to change them opens another.
  useEffect(() => {
    setFiles([]);
    if (!templateInvoiceId) return;
    let cancelled = false;
    const load = () =>
      api
        .listInvoiceFiles(templateInvoiceId)
        .then((r) => {
          if (cancelled) return;
          setFiles(r.data.filter((file) => file.for_customer).map((file) => file.file_name));
        })
        .catch(() => {});
    load();
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
    };
  }, [templateInvoiceId]);

  // Auto-bill needs a saved card on the selected customer. Re-check whenever
  // the customer changes, and drop the toggle back off if the new customer
  // has none, so the box never shows checked while disabled.
  useEffect(() => {
    if (!customerId) {
      setHasSavedMethod(false);
      return;
    }
    let cancelled = false;
    api
      .getCustomerPaymentMethods(customerId)
      .then((r) => {
        if (cancelled) return;
        const has = r.data.length > 0;
        setHasSavedMethod(has);
        if (!has) setAutoBill(false);
      })
      .catch(() => {
        if (!cancelled) setHasSavedMethod(false);
      });
    return () => {
      cancelled = true;
    };
  }, [customerId]);

  // Read through a ref where the schedule is loaded: another language is no reason to
  // load it again, over what is typed.
  const tRef = useRef(t);
  tRef.current = t;
  useEffect(() => {
    if (!id) return;
    api
      .getRecurring(id)
      .then((r) => {
        if (!isHere()) return;
        const s = r.data;
        const loaded = {
          customerId: s.customer_id,
          templateInvoiceId: s.template_invoice_id,
          frequency: s.frequency,
          intervalValue: s.interval_value || 1,
          nextRunDate: s.next_run_date,
          endDate: s.end_date || "",
          autoSend: !!s.auto_send,
          autoBill: !!s.auto_bill,
        };
        setCustomerId(loaded.customerId);
        setTemplateInvoiceId(loaded.templateInvoiceId);
        setFrequency(loaded.frequency);
        setIntervalValue(loaded.intervalValue);
        setNextRunDate(loaded.nextRunDate);
        setRun(savedRun(s));
        setEndDate(loaded.endDate);
        setAutoSend(loaded.autoSend);
        setAutoBill(loaded.autoBill);
        markSaved(loaded);
        api
          .getInvoice(loaded.templateInvoiceId)
          .then((inv) => setSavedTemplate(inv.data))
          .catch(() => {});
      })
      .catch((err: unknown) => {
        if (!isHere()) return;
        toast.error(formatApiError(err, tRef.current));
        navigate("/recurring/all", { replace: true });
      });
  }, [id, isHere, navigate, markSaved]);

  const upcoming = useMemo(
    () =>
      upcomingRuns(
        nextRunDate,
        frequency,
        intervalValue,
        endDate,
        3,
        run?.date === nextRunDate ? run.day : undefined,
      ),
    [nextRunDate, frequency, intervalValue, endDate, run],
  );
  // The saved template stays an option while it is the one chosen.
  const templates =
    savedTemplate &&
    savedTemplate.id === templateInvoiceId &&
    !invoices.some((inv) => inv.id === savedTemplate.id)
      ? [savedTemplate, ...invoices]
      : invoices;
  const template = templates.find((inv) => inv.id === templateInvoiceId);
  const noInvoices = !!customerId && invoicesFor === customerId && templates.length === 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found = {
      customer: customerId ? undefined : t("recurring.select_customer_error"),
      template: templateInvoiceId ? undefined : t("recurring.select_invoice_error"),
    };
    setErrors(found);
    if (found.customer || found.template) return;
    setLoading(true);
    try {
      const payload = {
        customer_id: customerId,
        template_invoice_id: templateInvoiceId,
        frequency,
        interval_value: intervalValue,
        next_run_date: nextRunDate,
        end_date: endDate || null,
        auto_send: autoSend,
        auto_bill: autoBill,
      };
      if (isEdit) {
        await api.updateRecurring(id!, payload);
        toast.success(t("recurring.schedule_updated"));
      } else {
        await api.createRecurring(payload);
        toast.success(t("recurring.schedule_created"));
      }
      navigate("/recurring/all");
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  return (
    <FormPage
      title={isEdit ? t("recurring.edit_schedule") : t("recurring.new_schedule")}
      onSubmit={handleSubmit}
      onCancel={() => navigate("/recurring/all")}
      submitLabel={isEdit ? t("common.save") : t("recurring.create_schedule")}
      submitting={loading}
      submittingLabel={isEdit ? undefined : t("recurring.creating")}
      dirty={dirty}
    >
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t("recurring.schedule_details")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label={t("recurring.customer")} error={errors.customer} required>
            <CustomerCombobox
              value={customerId}
              onChange={(next) => {
                if (next !== customerId) setTemplateInvoiceId("");
                setCustomerId(next);
                setErrors((prev) => ({ ...prev, customer: undefined }));
              }}
              quickAdd
            />
          </FormField>

          <FormField
            label={t("recurring.template_invoice")}
            hint={
              noInvoices
                ? t("recurring.no_invoices_for_customer")
                : t("recurring.template_invoice_hint")
            }
            error={errors.template}
            required
          >
            <NativeSelect
              value={templateInvoiceId}
              disabled={!customerId || noInvoices}
              onChange={(e) => {
                setTemplateInvoiceId(e.target.value);
                setErrors((prev) => ({ ...prev, template: undefined }));
              }}
            >
              <option value="">
                {customerId ? t("recurring.select_invoice") : t("recurring.choose_customer_first")}
              </option>
              {templates.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {[
                    numberLabel(inv.invoice_number),
                    formatCurrency(inv.copy_total ?? inv.total, inv.currency),
                    formatDate(inv.issue_date),
                  ].join(" · ")}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          {template && files.length > 0 && (
            <p
              className="rounded-md bg-muted/60 px-3 py-2 text-xs [overflow-wrap:anywhere] text-muted-foreground"
              aria-live="polite"
            >
              {plural("recurring.files", files.length, { files: files.join(", ") })}
              <br />
              <Link
                to={`/invoices/${template.id}`}
                target="_blank"
                className="font-medium text-primary hover:underline"
              >
                {t("recurring.files_change", { number: numberLabel(template.invoice_number) })}
              </Link>
            </p>
          )}

          <RepeatEvery
            interval={intervalValue}
            frequency={frequency}
            onIntervalChange={setIntervalValue}
            onFrequencyChange={setFrequency}
          />

          <div className="grid grid-cols-2 gap-4">
            <FormField label={isEdit ? t("recurring.next_run") : t("recurring.start_date")}>
              <DatePicker
                value={nextRunDate}
                presets={["today", "start_of_next_month"]}
                onChange={setNextRunDate}
              />
            </FormField>
            <FormField label={t("recurring.end_date")} hint={t("common.optional")}>
              <DatePicker
                value={endDate}
                min={nextRunDate || undefined}
                clearable
                onChange={setEndDate}
              />
            </FormField>
          </div>

          {upcoming.dates.length > 0 && (
            <p
              className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground"
              aria-live="polite"
            >
              {plural("recurring.next_invoices", upcoming.dates.length, {
                dates: upcoming.dates.map((day) => formatDate(day)).join(", "),
              })}
              {upcoming.ends && ` ${t("recurring.then_ends")}`}
            </p>
          )}

          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={autoSend} onCheckedChange={setAutoSend} />
            {t("recurring.auto_send")}
          </label>

          {/* A saved card belongs to a customer, so the option waits for one. */}
          {customerId && (
            <div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={autoBill}
                  disabled={!hasSavedMethod}
                  onCheckedChange={setAutoBill}
                />
                {t("recurring.auto_bill")}
              </label>
              <p className="text-xs text-muted-foreground mt-1 pl-6">
                {hasSavedMethod ? t("recurring.auto_bill_help") : t("recurring.auto_bill_no_card")}
                {autoBill &&
                  template?.cash_discount_type &&
                  ` ${t("recurring.auto_bill_no_discount")}`}
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </FormPage>
  );
}
