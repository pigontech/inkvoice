import { ExternalLink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { plainZeroTax, taxLabel } from "@/components/invoice-form/types";
import { usePageTrail } from "@/components/layout/page-trail";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { CustomerCombobox } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { ExchangeRateField } from "@/components/shared/ExchangeRateField";
import { FormField } from "@/components/shared/FormField";
import { FormPage } from "@/components/shared/FormPage";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { SuggestInput } from "@/components/shared/SuggestInput";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useCan } from "@/hooks/use-can";
import { maxLength, required, useFormValidation } from "@/hooks/use-form-validation";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { toLocalIsoDate } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { markRowHighlight } from "@/lib/highlight-row";
import { formatCurrency } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface Props {
  onSave: () => void;
}

/** Offered in the user's language after the categories used before. */
const DEFAULT_CATEGORIES = [
  "office",
  "travel",
  "meals",
  "software",
  "equipment",
  "marketing",
  "utilities",
  "rent",
  "professional_services",
  "other",
];

export default function ExpenseForm({ onSave }: Props) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const defaultCurrency = useSettingsStore((s) => s.settings.currency) || "USD";
  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );
  const autoFetchRates = useSettingsStore((s) => s.settings.exchange_rate_auto_fetch === "true");
  const isEdit = !!id && id !== "new";
  const can = useCan();
  // Without update rights the expense opens read-only: same page, no saving.
  const readOnly = isEdit && !can("expenses", "update");
  const [loading, setLoading] = useState(false);
  const [rebilling, setRebilling] = useState(false);
  const [taxDefs, setTaxDefs] = useState<any[]>([]);
  const noTaxDef = plainZeroTax(taxDefs);
  const [billedInvoiceId, setBilledInvoiceId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<{ categories: string[]; vendors: string[] }>({
    categories: [],
    vendors: [],
  });
  const [form, setForm] = useState({
    vendor: "",
    category: "",
    description: "",
    expense_date: toLocalIsoDate(new Date()),
    amount: 0,
    tax_id: "",
    currency: defaultCurrency,
    exchange_rate: 1,
    receipt_reference: "",
    customer_id: "",
    is_billable: 0,
    notes: "",
  });

  const { dirty, markSaved } = useDirty(form);

  const { validateAll, onBlur, onChange, getError } = useFormValidation({
    vendor: [
      maxLength(t("validation.max_length", { field: t("expenses.vendor"), max: "255" }), 255),
    ],
    expense_date: [required(t("validation.required", { field: t("expenses.date") }))],
    amount: [
      (value: unknown) =>
        typeof value === "number" && value <= 0
          ? t("validation.above_zero_field", { field: t("expenses.amount") })
          : undefined,
    ],
  });

  useEffect(() => {
    api.listTaxDefinitions().then((r) => setTaxDefs(r.data));
    api
      .getExpenseSuggestions()
      .then((r) => setSuggestions(r.data))
      .catch(() => {
        // The defaults are still offered.
      });
    if (isEdit) {
      api.getExpense(id).then((r) => {
        const d = r.data;
        setBilledInvoiceId(d.billed_invoice_id || null);
        const loaded = {
          vendor: d.vendor || "",
          category: d.category || "",
          description: d.description || "",
          expense_date: d.expense_date || toLocalIsoDate(new Date()),
          amount: d.amount ?? 0,
          tax_id: d.tax_id || "",
          currency: d.currency || defaultCurrency,
          exchange_rate: d.exchange_rate ?? 1,
          receipt_reference: d.receipt_reference || "",
          customer_id: d.customer_id || "",
          // Billable needs someone to bill; older expenses may lack one.
          is_billable: d.customer_id ? (d.is_billable ?? 0) : 0,
          notes: d.notes || "",
        };
        setForm(loaded);
        markSaved(loaded);
      });
    }
    // defaultCurrency intentionally only seeds the initial new-expense form.
    // biome-ignore lint/correctness/useExhaustiveDependencies: seed-once on mount/id
  }, [id, isEdit, markSaved]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateAll(form)) return;
    setLoading(true);
    try {
      const data = {
        ...form,
        tax_id: form.tax_id || null,
        customer_id: form.customer_id || null,
      };
      if (isEdit) {
        await api.updateExpense(id, data);
        toast.success(t("expenses.expense_updated"));
      } else {
        const res = await api.createExpense(data);
        if (res?.data?.id) markRowHighlight("expense", res.data.id);
        toast.success(t("expenses.expense_created"));
      }
      onSave();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  const handleRebill = async () => {
    if (!id) return;
    setRebilling(true);
    try {
      const res = await api.rebillExpense(id);
      toast.success(t("expenses.rebill_success"));
      navigate(`/invoices/${res.data.invoice_id}`);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setRebilling(false);
    }
  };

  const setField = (field: string, value: any) => {
    const newForm = { ...form, [field]: value };
    setForm(newForm);
    onChange(field as any, newForm as any);
  };

  const handleCurrencyChange = (code: string) => {
    const isBase = code.toUpperCase() === baseCurrency.toUpperCase();
    setForm((f) => ({ ...f, currency: code, exchange_rate: isBase ? 1 : f.exchange_rate }));
    if (autoFetchRates && !isBase) {
      api
        .getExchangeRate(code, baseCurrency)
        .then((res) => {
          if (res.data.rate != null) {
            setForm((f) =>
              f.currency === code ? { ...f, exchange_rate: res.data.rate as number } : f,
            );
          }
        })
        .catch(() => {
          /* offline — keep manual entry */
        });
    }
  };

  // Categories used before first, then the defaults not used yet.
  const categoryOptions = useMemo(() => {
    const used = new Set(suggestions.categories.map((c) => c.toLocaleLowerCase()));
    const defaults = DEFAULT_CATEGORIES.map((key) => t(`expenses.category_${key}`)).filter(
      (name) => !used.has(name.toLocaleLowerCase()),
    );
    return [...suggestions.categories, ...defaults];
  }, [suggestions.categories, t]);

  // The amount is before tax: the server adds the chosen rate on top, rounded
  // the same way here.
  const taxRate = taxDefs.find((td) => td.id === (form.tax_id || noTaxDef?.id))?.rate ?? 0;
  const amountHint =
    taxRate > 0 && form.amount > 0
      ? t("expenses.amount_hint_total", {
          total: formatCurrency(
            Math.round((form.amount + Math.round(form.amount * taxRate) / 100) * 100) / 100,
            form.currency,
          ),
        })
      : t("expenses.amount_hint");

  // Rebilling updates the expense and writes an invoice, so it needs both.
  const canRebill =
    isEdit &&
    !readOnly &&
    can("invoices", "create") &&
    !!form.is_billable &&
    !!form.customer_id &&
    !billedInvoiceId;

  usePageTrail([
    { label: t("nav.expenses"), href: "/expenses" },
    {
      label: isEdit ? form.vendor || t("expenses.edit_expense") : t("expenses.new_expense"),
    },
  ]);

  return (
    <FormPage
      title={
        readOnly
          ? form.vendor || t("expenses.expense_info")
          : isEdit
            ? t("expenses.edit_expense")
            : t("expenses.new_expense")
      }
      onSubmit={handleSubmit}
      onCancel={() => navigate("/expenses")}
      submitLabel={readOnly ? undefined : t("common.save")}
      submitting={loading}
      dirty={dirty && !rebilling}
    >
      <fieldset disabled={readOnly} className="min-w-0 space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("expenses.expense_info")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <FormField label={t("expenses.vendor")} error={getError("vendor")}>
                <SuggestInput
                  value={form.vendor}
                  onValueChange={(vendor) => setField("vendor", vendor)}
                  suggestions={suggestions.vendors}
                  onBlur={() => onBlur("vendor", form)}
                  maxLength={255}
                  aria-invalid={!!getError("vendor")}
                />
              </FormField>
              <FormField label={t("expenses.date")} error={getError("expense_date")} required>
                <DatePicker
                  value={form.expense_date}
                  presets={["today", "yesterday"]}
                  onChange={(day) => setField("expense_date", day)}
                  onBlur={() => onBlur("expense_date", form)}
                  aria-invalid={!!getError("expense_date")}
                />
              </FormField>
            </div>

            <FormField label={t("expenses.description")}>
              <Textarea
                value={form.description}
                onChange={(e) => setField("description", e.target.value)}
                rows={2}
              />
            </FormField>

            <FormField label={t("expenses.category")}>
              <SuggestInput
                value={form.category}
                onValueChange={(category) => setField("category", category)}
                suggestions={categoryOptions}
                maxLength={100}
              />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("expenses.amount_info")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <FormField
                label={t("expenses.amount")}
                error={getError("amount")}
                hint={amountHint}
                required
              >
                <MoneyInput
                  currency={form.currency}
                  value={form.amount}
                  min={0}
                  onValueChange={(v) => {
                    const newForm = { ...form, amount: v };
                    setForm(newForm);
                    onChange("amount" as any, newForm as any);
                    onBlur("amount", newForm);
                  }}
                  aria-invalid={!!getError("amount")}
                />
              </FormField>
              <FormField label={t("expenses.tax")}>
                <NativeSelect
                  value={form.tax_id || noTaxDef?.id || ""}
                  onChange={(e) => setField("tax_id", e.target.value)}
                >
                  {!noTaxDef && <option value="">{t("expenses.no_tax")}</option>}
                  {taxDefs.map((td: any) => (
                    <option key={td.id} value={td.id}>
                      {taxLabel(td)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField label={t("invoices.currency")}>
                <CurrencyCombobox value={form.currency} onChange={handleCurrencyChange} />
              </FormField>
            </div>

            <ExchangeRateField
              fromCurrency={form.currency}
              baseCurrency={baseCurrency}
              rate={form.exchange_rate}
              onChange={(rate) => setForm((f) => ({ ...f, exchange_rate: rate }))}
              amount={form.amount}
            />

            <FormField label={t("expenses.receipt_reference")}>
              <Input
                value={form.receipt_reference}
                onChange={(e) => setField("receipt_reference", e.target.value)}
                placeholder={t("expenses.receipt_placeholder")}
              />
            </FormField>
          </CardContent>
        </Card>
      </fieldset>

      {/* Not in the fieldset: "View invoice" must stay usable when read-only. */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t("expenses.billing")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label={t("expenses.customer")}>
            <CustomerCombobox
              value={form.customer_id}
              onChange={(id) => {
                // Without a customer there is nobody to bill.
                const next = { ...form, customer_id: id, is_billable: id ? form.is_billable : 0 };
                setForm(next);
                onChange("customer_id" as any, next as any);
              }}
              noneLabel={t("expenses.no_customer")}
              quickAdd
              disabled={readOnly}
            />
          </FormField>

          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Checkbox
                id="is_billable"
                checked={!!form.is_billable}
                onCheckedChange={(checked) => setField("is_billable", checked ? 1 : 0)}
                disabled={readOnly || !form.customer_id}
                aria-describedby={form.customer_id ? undefined : "is_billable_hint"}
              />
              <Label htmlFor="is_billable" className="text-sm font-normal">
                {t("expenses.is_billable")}
              </Label>
            </div>
            {!form.customer_id && !readOnly && (
              <p id="is_billable_hint" className="pl-6 text-xs text-muted-foreground">
                {t("expenses.billable_needs_customer")}
              </p>
            )}
          </div>

          {billedInvoiceId && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigate(`/invoices/${billedInvoiceId}`)}
            >
              <ExternalLink className="h-4 w-4 mr-2" /> {t("expenses.view_invoice")}
            </Button>
          )}
          {canRebill && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={rebilling || dirty}
                onClick={handleRebill}
              >
                {rebilling ? t("common.saving") : t("expenses.rebill")}
              </Button>
              {/* Re-billing uses the saved expense, not the fields as edited. */}
              {dirty && (
                <span className="text-xs text-muted-foreground">
                  {t("expenses.rebill_save_first")}
                </span>
              )}
            </div>
          )}

          <FormField label={t("expenses.notes")}>
            <Textarea
              value={form.notes}
              onChange={(e) => setField("notes", e.target.value)}
              rows={2}
              disabled={readOnly}
            />
          </FormField>
        </CardContent>
      </Card>
    </FormPage>
  );
}
