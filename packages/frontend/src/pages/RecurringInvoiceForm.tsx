import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { CustomerCombobox } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormField } from "@/components/shared/FormField";
import { FormPage } from "@/components/shared/FormPage";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";

export default function RecurringInvoiceForm() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id;
  const [invoices, setInvoices] = useState<any[]>([]);
  const [customerId, setCustomerId] = useState("");
  const [templateInvoiceId, setTemplateInvoiceId] = useState("");
  const [frequency, setFrequency] = useState("monthly");
  const [intervalValue, setIntervalValue] = useState(1);
  const [nextRunDate, setNextRunDate] = useState(todayIso());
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

  useEffect(() => {
    api.listInvoices({ limit: "200" }).then((r) => setInvoices(r.data.items));
  }, []);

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

  useEffect(() => {
    if (!id) return;
    api
      .getRecurring(id)
      .then((r) => {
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
        setEndDate(loaded.endDate);
        setAutoSend(loaded.autoSend);
        setAutoBill(loaded.autoBill);
        markSaved(loaded);
      })
      .catch((err: unknown) => {
        toast.error(formatApiError(err, t));
        navigate("/recurring/all", { replace: true });
      });
  }, [id, navigate, t, markSaved]);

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
              onChange={(id) => {
                setCustomerId(id);
                setErrors((prev) => ({ ...prev, customer: undefined }));
              }}
              quickAdd
            />
          </FormField>

          <FormField
            label={t("recurring.template_invoice")}
            hint={t("recurring.template_invoice_hint")}
            error={errors.template}
            required
          >
            <NativeSelect
              value={templateInvoiceId}
              onChange={(e) => {
                setTemplateInvoiceId(e.target.value);
                setErrors((prev) => ({ ...prev, template: undefined }));
              }}
            >
              <option value="">{t("recurring.select_invoice")}</option>
              {invoices.map((inv: any) => (
                <option key={inv.id} value={inv.id}>
                  {inv.invoice_number} — {inv.customer_name}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          <div className="grid grid-cols-2 gap-4">
            <FormField label={t("recurring.frequency")}>
              <NativeSelect value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="daily">{t("recurring.freq_daily")}</option>
                <option value="weekly">{t("recurring.freq_weekly")}</option>
                <option value="monthly">{t("recurring.freq_monthly")}</option>
                <option value="yearly">{t("recurring.freq_yearly")}</option>
              </NativeSelect>
            </FormField>
            <FormField label={t("recurring.every_n_periods")}>
              <NumberInput value={intervalValue} min={1} integer onValueChange={setIntervalValue} />
            </FormField>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <FormField label={t("recurring.start_date")}>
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

          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={autoSend} onCheckedChange={setAutoSend} />
            {t("recurring.auto_send")}
          </label>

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
            </p>
          </div>
        </CardContent>
      </Card>
    </FormPage>
  );
}
