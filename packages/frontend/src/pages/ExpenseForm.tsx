import { ExternalLink, Repeat as RepeatIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ExpenseReceiptField } from "@/components/expenses/ExpenseReceiptField";
import { MileageFields } from "@/components/expenses/MileageFields";
import { type Repeat, RepeatFields } from "@/components/expenses/RepeatFields";
import { plainZeroTax, taxLabel } from "@/components/invoice-form/types";
import { usePageTrail } from "@/components/layout/page-trail";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { CustomerCombobox } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { ExchangeRateField } from "@/components/shared/ExchangeRateField";
import { FormField } from "@/components/shared/FormField";
import { FormPage } from "@/components/shared/FormPage";
import { RecordPending } from "@/components/shared/LoadFailed";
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
import { useFrequencyLabel } from "@/hooks/use-frequency-label";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { advanceRunDate, savedRun, todayIso, toLocalIsoDate } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { markRowHighlight } from "@/lib/highlight-row";
import { formatMileage, type Mileage, mileageAmount } from "@/lib/mileage";
import { receiptFileProblem } from "@/lib/receipt-file";
import { nameKey } from "@/lib/search-text";
import { cn, formatCurrency, formatDate, round2 } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface Props {
  /** Saved; `path` is where to go when that is not the list of expenses. */
  onSave: (path?: string) => void;
  /** Told which expense a new form has made, before the page moves on to it. */
  onCreated?: (id: string) => void;
  /** Edits the schedule of an expense that comes back, instead of an expense. */
  schedule?: boolean;
}

const SCHEDULES = "/expenses/recurring";
const dayOf = (iso: string) => Number(iso.slice(8, 10));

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

/** What another page starts a new expense with, passed as the `draft` of the location's state. */
export interface ExpenseDraft {
  fields: {
    vendor?: string;
    description?: string;
    expense_date?: string;
    currency?: string;
  };
  /** What was paid, with the tax in it. */
  total: number;
  /** The page to open once it is saved. The id of the expense is added at the end. */
  returnTo: string;
}

export default function ExpenseForm({ onSave, onCreated, schedule = false }: Props) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const frequencyLabel = useFrequencyLabel();
  const [searchParams] = useSearchParams();
  const defaultCurrency = useSettingsStore((s) => s.settings.currency) || "USD";
  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );
  const settings = useSettingsStore((s) => s.settings);
  // What a mileage expense starts with. The rate is in the business currency.
  const mileageDefaults = (currency: string) => ({
    distance_unit: settings.mileage_unit || "km",
    distance_rate: currency === defaultCurrency ? Number(settings.mileage_rate) || 0 : 0,
  });
  const isEdit = !!id && id !== "new";
  const location = useLocation();
  const draft = isEdit ? undefined : (location.state as { draft?: ExpenseDraft } | null)?.draft;
  const can = useCan();
  // Without update rights the expense opens read-only: same page, no saving.
  const readOnly = isEdit && !can("expenses", "update");
  // An empty form in place of an expense that is not there would be saved over it.
  const [ready, setReady] = useState(!isEdit);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [rebilling, setRebilling] = useState(false);
  const [taxDefs, setTaxDefs] = useState<any[]>([]);
  const noTaxDef = plainZeroTax(taxDefs);
  const [billedInvoiceId, setBilledInvoiceId] = useState<string | null>(null);
  const [saved, setSaved] = useState<{
    amount: number;
    tax_id: string;
    tax_rate: number;
    total: number;
  } | null>(null);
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
    /** Distance times rate instead of an amount. */
    mileage: false,
    distance: 0,
    distance_unit: "km",
    distance_rate: 0,
    tax_id: "",
    currency: defaultCurrency,
    exchange_rate: 1,
    receipt_reference: "",
    customer_id: "",
    is_billable: 0,
    notes: "",
    ...draft?.fields,
    ...(draft && { amount: draft.total }),
  });

  const { dirty: formDirty, markSaved } = useDirty(form);
  // How the expense comes back: a choice to make here, or the schedule's own.
  const wantsRepeat = !isEdit && searchParams.has("repeat");
  const [repeats, setRepeats] = useState(wantsRepeat || schedule);
  const [repeat, setRepeat] = useState<Repeat>({
    frequency: "monthly",
    interval_value: 1,
    end_date: "",
  });
  const { dirty: repeatDirty, markSaved: markRepeatSaved } = useDirty({ repeats, repeat });
  const dirty = formDirty || repeatDirty;
  // The schedule this expense belongs to.
  const [recurring, setRecurring] = useState<{
    id: string;
    frequency: string;
    interval_value: number;
    next_run_date: string;
    status: string;
  } | null>(null);
  // The date a schedule was loaded with, and the day of the month it started on.
  const [run, setRun] = useState<{ date: string; day: number } | null>(null);
  const runDay = run && run.date === form.expense_date ? run.day : dayOf(form.expense_date);
  const next =
    schedule || !form.expense_date
      ? form.expense_date
      : advanceRunDate(form.expense_date, repeat.frequency, repeat.interval_value, runDay);
  // The expense as loaded, so a receipt change can move the saved state with it.
  const savedForm = useRef(form);
  // The receipt file the server holds, and one chosen for an expense not saved yet.
  const [receipt, setReceipt] = useState<{ file_name: string; size: number } | null>(null);
  const [pendingReceipt, setPendingReceipt] = useState<File | null>(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [removeReceiptOpen, setRemoveReceiptOpen] = useState(false);

  const amount = form.mileage ? mileageAmount(form) : form.amount;
  const aboveZero = (field: string, mileage: boolean) => (value: unknown) =>
    form.mileage === mileage && typeof value === "number" && value <= 0
      ? t("validation.above_zero_field", { field })
      : undefined;
  const { validateAll, onBlur, onChange, getError } = useFormValidation({
    vendor: [
      maxLength(t("validation.max_length", { field: t("expenses.vendor"), max: "255" }), 255),
    ],
    expense_date: [required(t("validation.required", { field: t("expenses.date") }))],
    amount: [aboveZero(t("expenses.amount"), false)],
    distance: [aboveZero(t("expenses.distance"), true)],
    distance_rate: [
      aboveZero(t("expenses.distance_rate", { unit: form.distance_unit }), true),
      // 0.01 km at 0.10 is no amount.
      (_rate, f) => {
        const typed = f as unknown as Mileage;
        return typed.distance > 0
          ? aboveZero(t("expenses.amount"), true)(mileageAmount(typed))
          : undefined;
      },
    ],
  });

  // A foreign currency starts with the rate the server knows for it: today's or
  // the one used last. Until it answers, another currency can be picked or a
  // rate typed in, and those stay.
  const suggestRate = useCallback(async (currency: string) => {
    // Without an answer it stays 1, and the field says what that means.
    const rate = await api.getSuggestedRate(currency).then(
      (r) => r.data.rate,
      () => null,
    );
    if (rate === null) return null;
    setForm((f) =>
      f.currency === currency && f.exchange_rate === 1 ? { ...f, exchange_rate: rate } : f,
    );
    return rate;
  }, []);

  useEffect(() => {
    api.listTaxDefinitions().then((r) => setTaxDefs(r.data));
    api
      .getExpenseSuggestions()
      .then((r) => setSuggestions(r.data))
      .catch(() => {
        // The defaults are still offered.
      });
    if (isEdit) {
      const load: Promise<{ data: any }> = schedule
        ? api.getRecurringExpense(id).then(({ data }) => {
            const loaded = {
              frequency: data.frequency,
              interval_value: data.interval_value,
              end_date: data.end_date || "",
            };
            setRepeat(loaded);
            markRepeatSaved({ repeats: true, repeat: loaded });
            setRun(savedRun(data));
            return { data: { ...data, expense_date: data.next_run_date } };
          })
        : api.getExpense(id);
      load.then((r) => {
        const d = r.data;
        setBilledInvoiceId(d.billed_invoice_id || null);
        const { amount, tax_id, tax_rate, total } = d;
        setSaved({ amount, tax_id: tax_id || "", tax_rate, total });
        setRecurring(d.recurring ?? null);
        const loaded = {
          vendor: d.vendor || "",
          category: d.category || "",
          description: d.description || "",
          expense_date: d.expense_date || toLocalIsoDate(new Date()),
          amount: d.amount ?? 0,
          mileage: !!d.distance,
          distance: d.distance ?? 0,
          distance_unit: d.distance_unit || "km",
          distance_rate: d.distance_rate ?? 0,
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
        savedForm.current = loaded;
        markSaved(loaded);
        setReceipt(d.receipt ?? null);
        setReady(true);
      }, setLoadError);
    } else if (form.currency !== baseCurrency) {
      // The form starts with it, so it is no change to save.
      suggestRate(form.currency).then((rate) => {
        if (rate !== null) markSaved({ ...savedForm.current, exchange_rate: rate });
      });
    }
    // The currency intentionally only seeds the initial new-expense form.
    // biome-ignore lint/correctness/useExhaustiveDependencies: seed-once on mount/id
  }, [id, isEdit, schedule, markSaved, markRepeatSaved, suggestRate]);

  /** Repeats the saved expense, when that was asked for. Says so, and gives false, when it fails. */
  const saveRepeat = async (expenseId: string): Promise<boolean> => {
    try {
      const { data } = await api.repeatExpense({
        expense_id: expenseId,
        ...repeat,
        end_date: repeat.end_date || null,
      });
      toast.success(
        data.status === "active" && data.next_run_date > todayIso()
          ? t("expenses.repeat_saved", { date: formatDate(data.next_run_date) })
          : t("recurring.schedule_created"),
      );
      return true;
    } catch (err: unknown) {
      toast.error(t("expenses.repeat_failed", { error: formatApiError(err, t) }));
      return false;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateAll(form)) return;
    // The field says what is wrong.
    if (repeats && repeat.end_date && repeat.end_date < next) return;
    setLoading(true);
    try {
      const { mileage, distance, distance_unit, distance_rate, ...fields } = form;
      const data = {
        ...fields,
        // The server works the amount out. A schedule has no distance, only an amount.
        ...(mileage && { amount: undefined, distance, distance_unit, distance_rate }),
        ...(!mileage && !schedule && { distance: null }),
        ...(paid && { total: paid }),
        tax_id: form.tax_id || null,
        customer_id: form.customer_id || null,
      };
      if (schedule && id) {
        // Its date is the next one's; the rate and the receipt come with each expense.
        const { expense_date, exchange_rate: _rate, receipt_reference: _receipt, ...rest } = data;
        await api.updateRecurringExpense(id, {
          ...rest,
          ...repeat,
          end_date: repeat.end_date || null,
          next_run_date: expense_date,
        });
        toast.success(t("recurring.schedule_updated"));
        onSave(SCHEDULES);
        return;
      }
      if (isEdit) {
        await api.updateExpense(id, data);
        toast.success(t("expenses.expense_updated"));
        if (repeats && !(await saveRepeat(id))) {
          markSaved(form);
          return;
        }
      } else {
        const res = await api.createExpense(data);
        const newId: string | undefined = res?.data?.id;
        if (newId) {
          markRowHighlight("expense", newId);
          onCreated?.(newId);
        }
        if (newId && pendingReceipt) {
          try {
            await api.uploadExpenseReceipt(newId, pendingReceipt);
          } catch (err: unknown) {
            // The expense is saved: open it, so the file can be attached there.
            toast.error(t("expenses.receipt_upload_failed", { error: formatApiError(err, t) }));
            setPendingReceipt(null);
            if (repeats) await saveRepeat(newId);
            navigate(`/expenses/${newId}`, { replace: true });
            return;
          }
        }
        toast.success(t("expenses.expense_created"));
        if (newId && repeats && !(await saveRepeat(newId))) {
          navigate(`/expenses/${newId}`, { replace: true });
          return;
        }
        if (newId && draft) {
          onSave(`${draft.returnTo}${newId}`);
          return;
        }
      }
      onSave(wantsRepeat && repeats ? SCHEDULES : undefined);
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

  // Attaching a file points the reference at it and removing the file clears
  // that again, both on the server at once, so neither is an unsaved change.
  // A reference being typed stays as typed.
  const applyReceipt = (expense: any) => {
    setReceipt(expense.receipt ?? null);
    const reference: string = expense.receipt_reference || "";
    const untouched = form.receipt_reference === savedForm.current.receipt_reference;
    savedForm.current = { ...savedForm.current, receipt_reference: reference };
    markSaved(savedForm.current);
    if (untouched) setForm((f) => ({ ...f, receipt_reference: reference }));
  };

  const handlePickReceipt = async (file: File) => {
    const problem = receiptFileProblem(file);
    if (problem) {
      toast.error(t(`expenses.receipt_${problem}`));
      return;
    }
    // A new expense has nowhere to keep the file yet: it goes up with the save.
    if (!isEdit) {
      setPendingReceipt(file);
      return;
    }
    setReceiptBusy(true);
    try {
      const res = await api.uploadExpenseReceipt(id, file);
      applyReceipt(res.data);
      toast.success(t("expenses.receipt_uploaded"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setReceiptBusy(false);
    }
  };

  const handleRemoveReceipt = async () => {
    if (!id) return;
    setReceiptBusy(true);
    try {
      const res = await api.deleteExpenseReceipt(id);
      applyReceipt(res.data);
      setRemoveReceiptOpen(false);
      toast.success(t("expenses.receipt_removed"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setReceiptBusy(false);
    }
  };

  // Switched on it starts with the defaults, switched off it keeps the amount.
  const toggleMileage = (on: boolean) => {
    const defaults = mileageDefaults(form.currency);
    setForm({
      ...form,
      mileage: on,
      amount: amount || form.amount,
      ...(on && {
        category: form.category || t("expenses.category_travel"),
        distance_unit: form.distance ? form.distance_unit : defaults.distance_unit,
        distance_rate: form.distance_rate || defaults.distance_rate,
      }),
    });
  };

  const setField = (field: string, value: any) => {
    const newForm = { ...form, [field]: value };
    setForm(newForm);
    onChange(field as any, newForm as any);
  };

  // Every currency has a rate of its own, so the old one never stays.
  const handleCurrencyChange = (code: string) => {
    if (code === form.currency) return;
    setForm((f) => ({ ...f, currency: code, exchange_rate: 1 }));
    if (code.toUpperCase() !== baseCurrency.toUpperCase()) suggestRate(code);
  };

  // Categories used before first, then the defaults not used yet.
  const categoryOptions = useMemo(() => {
    const used = new Set(suggestions.categories.map(nameKey));
    const defaults = DEFAULT_CATEGORIES.map((key) => t(`expenses.category_${key}`)).filter(
      (name) => !used.has(nameKey(name)),
    );
    return [...suggestions.categories, ...defaults];
  }, [suggestions.categories, t]);

  // The amount is before tax: the server adds the chosen rate on top, rounded
  // the same way here.
  const taxRate = taxDefs.find((td) => td.id === (form.tax_id || noTaxDef?.id))?.rate ?? 0;
  const netOf = (rate: number) => round2((draft?.total ?? 0) / (1 + rate / 100));
  /** What a draft says was paid, unless the amount was changed. The tax makes up for the rounding. */
  const paid =
    draft && !form.mileage && form.amount === netOf(taxRate) ? round2(draft.total) : undefined;
  // An expense keeps the total it was saved with, too.
  const kept =
    saved?.amount === amount &&
    saved.tax_id === form.tax_id &&
    saved.tax_rate === taxRate &&
    saved.total;
  const total =
    taxRate > 0 && amount > 0
      ? formatCurrency(
          paid || kept || round2(amount + round2((amount * taxRate) / 100)),
          form.currency,
        )
      : null;
  /** Picks a tax, and takes it out of what a draft says was paid. */
  const pickTax = (taxId: string) => {
    const rate = taxDefs.find((td) => td.id === taxId)?.rate ?? 0;
    setForm({ ...form, tax_id: taxId, ...(paid && { amount: netOf(rate) }) });
  };
  const amountHint = total ? t("expenses.amount_hint_total", { total }) : t("expenses.amount_hint");

  // Rebilling updates the expense and writes an invoice, so it needs both.
  const canRebill =
    isEdit &&
    !schedule &&
    !readOnly &&
    can("invoices", "create") &&
    !!form.is_billable &&
    !!form.customer_id &&
    !billedInvoiceId;

  const editTitle = schedule ? t("recurring.edit_schedule") : t("expenses.edit_expense");
  usePageTrail([
    { label: t("nav.expenses"), href: "/expenses" },
    ...(schedule ? [{ label: t("expenses.tab_recurring"), href: SCHEDULES }] : []),
    { label: isEdit ? form.vendor || editTitle : t("expenses.new_expense") },
  ]);

  if (!ready) return <RecordPending error={loadError} />;

  return (
    <FormPage
      title={
        readOnly
          ? form.vendor || t("expenses.expense_info")
          : isEdit
            ? editTitle
            : t("expenses.new_expense")
      }
      onSubmit={handleSubmit}
      onCancel={() => navigate(schedule || wantsRepeat ? SCHEDULES : "/expenses")}
      submitLabel={readOnly ? undefined : t("common.save")}
      submitting={loading}
      dirty={(dirty || !!pendingReceipt) && !rebilling}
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
              <FormField
                label={schedule ? t("expenses.next_expense") : t("expenses.date")}
                error={getError("expense_date")}
                required
              >
                <DatePicker
                  value={form.expense_date}
                  presets={schedule ? undefined : ["today", "yesterday"]}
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
                placeholder={form.mileage ? t("expenses.mileage_description") : undefined}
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
            {!schedule && (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="is_mileage"
                  checked={form.mileage}
                  onCheckedChange={(checked) => toggleMileage(!!checked)}
                  disabled={readOnly}
                />
                <Label htmlFor="is_mileage" className="text-sm font-normal">
                  {t("expenses.mileage")}
                </Label>
              </div>
            )}
            {form.mileage && (
              <MileageFields
                value={form}
                currency={form.currency}
                onChange={(change) => {
                  const newForm = { ...form, ...change };
                  setForm(newForm);
                  for (const field of Object.keys(change)) onChange(field as any, newForm as any);
                }}
                errors={{
                  distance: getError("distance"),
                  distance_rate: getError("distance_rate"),
                }}
              />
            )}
            <div
              className={cn(
                "grid grid-cols-1 gap-4",
                form.mileage ? "sm:grid-cols-2" : "sm:grid-cols-3",
              )}
            >
              {!form.mileage && (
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
                    live
                    onValueChange={(v) => {
                      const newForm = { ...form, amount: v };
                      setForm(newForm);
                      onChange("amount" as any, newForm as any);
                      onBlur("amount", newForm);
                    }}
                    aria-invalid={!!getError("amount")}
                  />
                </FormField>
              )}
              <FormField label={t("expenses.tax")}>
                <NativeSelect
                  value={form.tax_id || noTaxDef?.id || ""}
                  onChange={(e) => pickTax(e.target.value)}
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

            {form.mileage && amount > 0 && (
              <p
                className="rounded-md bg-muted/60 px-3 py-2 text-sm tabular-nums"
                aria-live="polite"
              >
                {t(total ? "expenses.mileage_amount_total" : "expenses.mileage_amount", {
                  mileage: formatMileage(form, form.currency),
                  amount: formatCurrency(amount, form.currency),
                  ...(total && { total }),
                })}
              </p>
            )}

            {!schedule && (
              <ExchangeRateField
                fromCurrency={form.currency}
                baseCurrency={baseCurrency}
                rate={form.exchange_rate}
                onChange={(rate) => setForm((f) => ({ ...f, exchange_rate: rate }))}
                amount={amount}
              />
            )}
          </CardContent>
        </Card>
      </fieldset>

      {(schedule || recurring || can("expenses", "create")) && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("expenses.repeat")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {recurring ? (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <RepeatIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
                <span>{frequencyLabel(recurring)}</span>
                <span className="text-muted-foreground">
                  {recurring.status === "active"
                    ? `${t("expenses.next_expense")}: ${formatDate(recurring.next_run_date)}`
                    : t(`recurring.status_${recurring.status}`)}
                </span>
                <Link
                  to={recurring.status === "completed" ? SCHEDULES : `${SCHEDULES}/${recurring.id}`}
                  className="font-medium text-primary hover:underline"
                >
                  {t("expenses.open_schedule")}
                </Link>
              </p>
            ) : (
              !schedule && (
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="repeat_expense"
                      checked={repeats}
                      onCheckedChange={(checked) => setRepeats(!!checked)}
                      disabled={readOnly}
                      aria-describedby="repeat_expense_hint"
                    />
                    <Label htmlFor="repeat_expense" className="text-sm font-normal">
                      {t("expenses.repeat_this")}
                    </Label>
                  </div>
                  <p id="repeat_expense_hint" className="pl-6 text-xs text-muted-foreground">
                    {t(form.mileage ? "expenses.repeat_mileage_hint" : "expenses.repeat_hint")}
                  </p>
                </div>
              )
            )}
            {!recurring && repeats && (
              <fieldset disabled={readOnly} className="min-w-0 space-y-4">
                <RepeatFields value={repeat} onChange={setRepeat} next={next} runDay={runDay} />
              </fieldset>
            )}
          </CardContent>
        </Card>
      )}

      {/* Not in the fieldset: the receipt and "View invoice" must stay usable when read-only. */}
      {/* A receipt belongs to one expense, so a schedule has none. */}
      {!schedule && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("expenses.receipt")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField
              label={t("expenses.receipt_file")}
              hint={pendingReceipt ? t("expenses.receipt_pending") : undefined}
              group
            >
              <ExpenseReceiptField
                file={
                  receipt
                    ? { name: receipt.file_name, size: receipt.size }
                    : pendingReceipt
                      ? { name: pendingReceipt.name, size: pendingReceipt.size }
                      : null
                }
                viewUrl={receipt && id ? api.expenseReceiptUrl(id) : undefined}
                downloadUrl={receipt && id ? api.expenseReceiptUrl(id, true) : undefined}
                canEdit={!readOnly}
                busy={receiptBusy}
                onPick={handlePickReceipt}
                onRemove={() => (receipt ? setRemoveReceiptOpen(true) : setPendingReceipt(null))}
              />
            </FormField>
            <FormField label={t("expenses.receipt_reference")}>
              <Input
                value={form.receipt_reference}
                onChange={(e) => setField("receipt_reference", e.target.value)}
                placeholder={t("expenses.receipt_placeholder")}
                disabled={readOnly}
              />
            </FormField>
          </CardContent>
        </Card>
      )}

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

      <ConfirmDialog
        open={removeReceiptOpen}
        onOpenChange={setRemoveReceiptOpen}
        title={t("expenses.receipt_remove_title")}
        description={t("expenses.receipt_remove_description")}
        variant="destructive"
        confirmLabel={t("expenses.receipt_remove")}
        onConfirm={handleRemoveReceipt}
        loading={receiptBusy}
      />
    </FormPage>
  );
}
