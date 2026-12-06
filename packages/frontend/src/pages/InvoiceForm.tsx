import { Info, Send } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { CustomerStep } from "@/components/invoice-form/CustomerStep";
import { DuePicker } from "@/components/invoice-form/DuePicker";
import { MoreOptionsSection, NoteSection } from "@/components/invoice-form/FormSections";
import { FormToolbar, PhoneActionBar } from "@/components/invoice-form/FormToolbar";
import { useFormShortcuts, useLineItems, usePreviousLines } from "@/components/invoice-form/hooks";
import { InvoicePreviewPanel } from "@/components/invoice-form/InvoicePreviewPanel";
import { CATALOG_PAGE, type CatalogProduct } from "@/components/invoice-form/ItemField";
import { LineItemsEditor } from "@/components/invoice-form/LineItemsEditor";
import { StepCard } from "@/components/invoice-form/StepCard";
import { TotalsSummary } from "@/components/invoice-form/TotalsSummary";
import { computeTotals, editablePrices } from "@/components/invoice-form/totals";
import {
  type CustomerDetails,
  genKey,
  type LineItem,
  type TaxDef,
  type TemplateOption,
} from "@/components/invoice-form/types";
import { SendInvoiceDialog } from "@/components/invoices/SendInvoiceDialog";
import { usePageTrail } from "@/components/layout/page-trail";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { CUSTOMER_PAGE, type CustomerOption } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { ExchangeRateField } from "@/components/shared/ExchangeRateField";
import { FormField } from "@/components/shared/FormField";
import { isPresetTerms, paymentTermsToDays } from "@/components/shared/PaymentTermsPicker";
import type { SaveStatus } from "@/components/shared/SaveStatusIndicator";
import { TagInput } from "@/components/shared/TagInput";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { useCan } from "@/hooks/use-can";
import { useTranslation } from "@/i18n";
import { isInvoiceFormEditable } from "@/lib/constants";
import { addDaysIso, serverTime, todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { markRowHighlight } from "@/lib/highlight-row";
import { consumeInvoiceDraft, saveInvoiceDraft } from "@/lib/invoice-draft";
import { einvoiceFormatName, INVOICE_LOCALES, localeName } from "@/lib/locale-names";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface SavedInvoice {
  id: string;
  invoice_number: string;
}

interface Props {
  onSave: (id: string) => void;
}

export default function InvoiceForm({ onSave }: Props) {
  const { id } = useParams();
  const isEdit = !!id && id !== "new";
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const can = useCan();
  const canAddCustomer = can("customers", "create");
  const canSend = can("invoices", "publish");
  const canDelete = can("invoices", "delete");

  // The draft this page created itself (by autosave or Send). Switching to its
  // edit URL must not reload what is already on screen.
  const createdIdRef = useRef<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  // A new invoice keeps its title after the draft has saved itself.
  const [startedNew] = useState(!isEdit);

  const [loading, setLoading] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [customersTotal, setCustomersTotal] = useState(0);
  const [customer, setCustomer] = useState<CustomerDetails | null>(null);
  const [changingCustomer, setChangingCustomer] = useState(false);
  const [editLoaded, setEditLoaded] = useState(false);
  // Customer id to auto-select once the list contains it: set when returning
  // from the customer-create page via "Add customer" (see handleAddCustomer).
  const [pendingCustomerId, setPendingCustomerId] = useState<string | null>(
    () => (location.state as { addedCustomerId?: string } | null)?.addedCustomerId ?? null,
  );
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [taxDefs, setTaxDefs] = useState<TaxDef[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [defaultNotes, setDefaultNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [issueDateOpen, setIssueDateOpen] = useState(false);
  // The due date is picked by hand rather than from a payment-terms preset.
  const [dueCustom, setDueCustom] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sendTarget, setSendTarget] = useState<SavedInvoice | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const itemsTitleId = useId();
  const paymentTitleId = useId();
  const dueLabelId = useId();
  const pricesTaxId = useId();
  const servicePeriodId = useId();
  const cashDiscountId = useId();

  const [form, setForm] = useState({
    customer_id: "",
    invoice_number: "",
    issue_date: todayIso(),
    due_date: "",
    // Date of supply (Leistungsdatum): one date, or a period from start to end.
    service_date: "",
    service_period_start: "",
    service_period_end: "",
    payment_terms: "",
    notes: "",
    currency: "USD",
    exchange_rate: 1,
    locale: "",
    template_id: "",
    discount_type: "" as string,
    discount_value: 0,
    cash_discount_type: "" as string,
    cash_discount_value: 0,
    cash_discount_days: 0,
    prices_include_tax: false,
    tags: [] as string[],
  });
  // Whether the service date is entered as a period instead of one date.
  const [servicePeriod, setServicePeriod] = useState(false);

  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );
  const autoFetchRates = useSettingsStore((s) => s.settings.exchange_rate_auto_fetch === "true");

  const [touched, setTouched] = useState<Set<string>>(new Set());

  const markTouched = useCallback((field: string) => {
    setTouched((prev) => (prev.has(field) ? prev : new Set(prev).add(field)));
  }, []);

  const lines = useLineItems(taxDefs, markTouched);
  const { items, setItems, loadItems } = lines;
  useFormShortcuts(formRef, lines.addItem);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  // True until an edited invoice has loaded, so loading it doesn't trigger autosave.
  const initialLoadRef = useRef(isEdit);

  usePageTrail([
    { label: t("nav.invoices"), href: "/invoices" },
    { label: startedNew ? t("invoices.new_invoice") : t("invoices.edit_invoice") },
  ]);

  const validate = useCallback(
    (f: typeof form, itms: LineItem[]): Record<string, string> => {
      const newErrors: Record<string, string> = {};
      if (!f.customer_id) newErrors.customer_id = t("validation.customer_required");
      if (!f.issue_date) newErrors.issue_date = t("validation.issue_date_required");
      if (f.due_date && f.due_date < f.issue_date)
        newErrors.due_date = t("validation.due_date_after_issue");
      if (!f.service_period_start !== !f.service_period_end)
        newErrors.service_date = t("validation.service_period_incomplete");
      else if (f.service_period_end < f.service_period_start)
        newErrors.service_date = t("validation.service_period_order");
      itms.forEach((item, i) => {
        if (!item.description.trim())
          newErrors[`item_${i}_description`] = t("validation.description_required");
        if (item.quantity <= 0) newErrors[`item_${i}_quantity`] = t("validation.must_be_positive");
        if (item.unit_price < 0)
          newErrors[`item_${i}_unit_price`] = t("validation.must_be_non_negative");
      });
      return newErrors;
    },
    [t],
  );

  // Eager live validation: surface errors immediately for fields the user has interacted with,
  // and surface every error after first submit attempt.
  useEffect(() => {
    const all = validate(form, items);
    if (hasSubmitted) {
      setErrors(all);
      return;
    }
    const filtered: Record<string, string> = {};
    for (const [key, msg] of Object.entries(all)) {
      if (touched.has(key)) filtered[key] = msg;
    }
    setErrors(filtered);
  }, [form, items, hasSubmitted, touched, validate]);

  const fetchCustomers = useCallback(async () => {
    try {
      const r = await api.listCustomers({ limit: String(CUSTOMER_PAGE) });
      setCustomers(r.data.items);
      setCustomersTotal(r.data.total ?? 0);
    } catch {
      // Keep the list we have; the combobox still works with it.
    }
  }, []);

  // Lists the form picks from, loaded once.
  useEffect(() => {
    fetchCustomers();
    api
      .listProducts({ limit: String(CATALOG_PAGE), active: "true" })
      .then((r) => setProducts(r.data.items));
    api.listTaxDefinitions().then((r) => setTaxDefs(r.data as TaxDef[]));
    api.listTags().then((r) => setTagSuggestions(r.data.map((tag: { name: string }) => tag.name)));
    api
      .listTemplates()
      .then((r) => setTemplates(r.data))
      .catch(() => {
        // The template picker just shows the default.
      });
  }, [fetchCustomers]);

  // The invoice itself: account defaults for a new one, the stored one when editing.
  useEffect(() => {
    if (!isEdit) {
      // Restore an in-progress draft if we're coming back from "Add customer";
      // otherwise seed the new invoice from account defaults. (Skipping the
      // defaults fetch when restoring avoids clobbering the user's draft.)
      const draft = consumeInvoiceDraft();
      if (draft) {
        // Defaults first: a draft saved by an older version lacks newer fields.
        const draftForm = draft.form as typeof form;
        setForm((f) => ({ ...f, ...draftForm }));
        setServicePeriod(!!(draftForm.service_period_start || draftForm.service_period_end));
        setDueCustom(!!draftForm.payment_terms && !isPresetTerms(draftForm.payment_terms));
        setItems((draft.items as LineItem[]).map((it) => ({ ...it, _key: genKey() })));
      } else {
        api.getSettings().then((r) => {
          const terms = r.data.default_payment_terms || "";
          setDefaultNotes(r.data.default_notes || "");
          setDueCustom(!!terms && !isPresetTerms(terms));
          setForm((f) => {
            // New invoices get a due date derived from the default terms too.
            const days = paymentTermsToDays(terms);
            return {
              ...f,
              payment_terms: terms,
              due_date:
                !f.due_date && days !== null && f.issue_date
                  ? addDaysIso(f.issue_date, days)
                  : f.due_date,
              notes: r.data.default_notes || "",
              currency: r.data.currency || "USD",
              prices_include_tax: r.data.prices_include_tax === "true",
            };
          });
        });
      }
      return;
    }

    if (id === createdIdRef.current) {
      // This page just created the draft; what's on screen is current.
      setEditLoaded(true);
      return;
    }

    initialLoadRef.current = true;
    setEditLoaded(false);
    api.getInvoice(id!).then((r) => {
      const inv = r.data;
      if (!isInvoiceFormEditable(inv.status)) {
        toast.error(t("invoices.invoice_not_editable"));
        navigate(`/invoices/${id}`, { replace: true });
        return;
      }
      setForm({
        customer_id: inv.customer_id,
        invoice_number: inv.invoice_number,
        issue_date: inv.issue_date,
        due_date: inv.due_date || "",
        service_date: inv.service_date || "",
        service_period_start: inv.service_period_start || "",
        service_period_end: inv.service_period_end || "",
        payment_terms: inv.payment_terms || "",
        notes: inv.notes || "",
        currency: inv.currency,
        exchange_rate: inv.exchange_rate ?? 1,
        locale: inv.locale || "",
        template_id: inv.template_id || "",
        discount_type: inv.discount_type || "",
        discount_value: inv.discount_value || 0,
        cash_discount_type: inv.cash_discount_type || "",
        cash_discount_value: inv.cash_discount_value || 0,
        cash_discount_days: inv.cash_discount_days || 0,
        prices_include_tax: !!inv.prices_include_tax,
        tags: inv.tags || [],
      });
      setServicePeriod(!!(inv.service_period_start || inv.service_period_end));
      setDueCustom(
        !isPresetTerms(inv.payment_terms || "") && !!(inv.payment_terms || inv.due_date),
      );
      loadItems(editablePrices(inv.items, !!inv.prices_include_tax));
      if (inv.updated_at) {
        setLastSavedAt(serverTime(inv.updated_at));
        setSaveStatus("saved");
      }
      // Re-arm autosave after fresh load. Wait one tick so the form/items state updates first.
      setTimeout(() => {
        initialLoadRef.current = false;
      }, 0);
      setEditLoaded(true);
    });
  }, [id, isEdit, navigate, t, setItems, loadItems]);

  // Details of the chosen customer: what the invoice inherits, credit and PEPPOL warnings.
  useEffect(() => {
    const customerId = form.customer_id;
    if (!customerId) {
      setCustomer(null);
      return;
    }
    let cancelled = false;
    api
      .getCustomer(customerId)
      .then((r) => {
        if (!cancelled) setCustomer(r.data);
      })
      .catch(() => {
        // The summary falls back to the name from the list.
      });
    return () => {
      cancelled = true;
    };
  }, [form.customer_id]);

  // Serialize the form + line items into the API payload shape.
  const buildPayload = useCallback(
    () => ({
      ...form,
      // A new invoice has no number yet: the backend gives it a draft number.
      invoice_number: isEdit ? form.invoice_number : undefined,
      service_date: form.service_date || null,
      service_period_start: form.service_period_start || null,
      service_period_end: form.service_period_end || null,
      locale: form.locale || null,
      template_id: form.template_id || null,
      discount_type: form.discount_type || null,
      cash_discount_type: form.cash_discount_type || null,
      cash_discount_value: form.cash_discount_value,
      cash_discount_days: form.cash_discount_days,
      items: items.map(({ _key, ...item }, i) => ({
        ...item,
        sort_order: i,
        product_id: item.product_id || null,
        tax_id: item.tax_id || null,
      })),
    }),
    [form, items, isEdit],
  );

  // The invoice's id once it exists on the server.
  const savedIdRef = useRef<string | null>(isEdit ? (id ?? null) : null);
  useEffect(() => {
    if (isEdit && id) savedIdRef.current = id;
  }, [isEdit, id]);
  const createRef = useRef<Promise<SavedInvoice> | null>(null);

  /**
   * Saves what is on screen: creates the draft the first time, then updates it.
   * A create already in flight is awaited, so autosave and a click can't make
   * two invoices. `switchUrl` moves a new draft to its edit URL.
   */
  const save = useCallback(
    async (switchUrl: boolean): Promise<SavedInvoice> => {
      const payload = buildPayload();
      if (!savedIdRef.current && createRef.current) await createRef.current.catch(() => null);
      if (savedIdRef.current) {
        const savedId = savedIdRef.current;
        const r = await api.updateInvoice(savedId, payload);
        return { id: savedId, invoice_number: r.data?.invoice_number ?? form.invoice_number };
      }
      const pending = api.createInvoice(payload).then((r) => {
        const created: SavedInvoice = { id: r.data.id, invoice_number: r.data.invoice_number };
        savedIdRef.current = created.id;
        createdIdRef.current = created.id;
        setCreatedId(created.id);
        markRowHighlight("invoice", created.id);
        if (switchUrl) navigate(`/invoices/${created.id}/edit`, { replace: true });
        return created;
      });
      createRef.current = pending;
      try {
        return await pending;
      } finally {
        createRef.current = null;
      }
    },
    [buildPayload, navigate, form.invoice_number],
  );

  // Autosave, new and edited invoices alike: 1.5 s after the last change, once
  // the invoice is valid. A new invoice becomes a draft at that point.
  useEffect(() => {
    if (initialLoadRef.current) return;
    if (Object.keys(validate(form, items)).length > 0) return;
    const timer = setTimeout(async () => {
      setSaveStatus("saving");
      try {
        await save(true);
        setLastSavedAt(Date.now());
        setSaveStatus("saved");
        setPreviewKey((k) => k + 1);
      } catch {
        setSaveStatus("error");
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [form, items, validate, save]);

  const [previous, setPrevious] = usePreviousLines("invoice", form.customer_id, savedIdRef);

  // Switching between one service date and a period carries the date over.
  const toggleServicePeriod = () => {
    const toPeriod = !servicePeriod;
    setServicePeriod(toPeriod);
    setForm((f) =>
      toPeriod
        ? { ...f, service_date: "", service_period_start: f.service_date, service_period_end: "" }
        : {
            ...f,
            service_date: f.service_period_start || f.service_period_end,
            service_period_start: "",
            service_period_end: "",
          },
    );
  };

  const totals = computeTotals(
    items,
    form.prices_include_tax,
    form.discount_type,
    form.discount_value,
  );
  const money = (amount: number) => formatCurrency(amount, form.currency);

  // Currency change resets the rate to 1 for the base currency, and (when
  // auto-fetch is enabled) pulls a live rate for foreign currencies. The guard
  // `f.currency === code` avoids a stale async response clobbering a newer pick.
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

  const handleCustomerChange = (customerId: string, picked?: CustomerOption | null) => {
    markTouched("customer_id");
    const cust = picked ?? customers.find((c: any) => c.id === customerId);
    setForm((f) => ({ ...f, customer_id: customerId }));
    if (cust?.currency) handleCurrencyChange(cust.currency);
    setChangingCustomer(false);
  };

  // "Add customer": detour to the customer-create page without losing work.
  // A new invoice without a draft yet snapshots its state; otherwise pending
  // edits are saved first (autosave is debounced, so a click could drop them).
  // We come back here via Customers' return-flow with addedCustomerId in state.
  const handleAddCustomer = async (prefillName?: string) => {
    let returnTo = location.pathname + location.search;
    if (!savedIdRef.current) {
      saveInvoiceDraft(form, items);
    } else {
      returnTo = `/invoices/${savedIdRef.current}/edit`;
      if (Object.keys(validate(form, items)).length === 0) {
        setSaveStatus("saving");
        try {
          await save(false);
          setLastSavedAt(Date.now());
          setSaveStatus("saved");
        } catch {
          setSaveStatus("error");
        }
      }
    }
    navigate("/customers/new", {
      state: { returnTo, prefillName: prefillName || undefined },
    });
  };

  // Auto-select the customer just created via "Add customer", once the
  // refreshed list contains it (and, in edit mode, after the invoice loads so
  // the server fetch can't clobber the selection).
  useEffect(() => {
    if (!pendingCustomerId) return;
    if (isEdit && !editLoaded) return;
    if (!customers.some((c: any) => c.id === pendingCustomerId)) return;
    handleCustomerChange(pendingCustomerId);
    setPendingCustomerId(null);
    // Drop the nav state so a later manual reload doesn't re-apply it.
    window.history.replaceState({}, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCustomerId, customers, isEdit, editLoaded]);

  const applyTermsPreset = (terms: string) => {
    const days = paymentTermsToDays(terms);
    setDueCustom(false);
    markTouched("due_date");
    setForm((f) => ({
      ...f,
      payment_terms: terms,
      due_date: days !== null && f.issue_date ? addDaysIso(f.issue_date, days) : f.due_date,
    }));
  };

  const chooseCustomDue = () => {
    setDueCustom(true);
    // A preset no longer describes a hand-picked date; custom text stays.
    setForm((f) => ({
      ...f,
      payment_terms: isPresetTerms(f.payment_terms) ? "" : f.payment_terms,
    }));
  };

  const handleIssueDateChange = (issueDate: string) => {
    markTouched("issue_date");
    setForm((f) => {
      // Keep an auto-derived due date in sync with the issue date; never touch
      // a manually overridden one.
      const days = paymentTermsToDays(f.payment_terms);
      const wasDerived =
        days !== null &&
        (!f.due_date || (!!f.issue_date && f.due_date === addDaysIso(f.issue_date, days)));
      return {
        ...f,
        issue_date: issueDate,
        due_date:
          wasDerived && issueDate && days !== null ? addDaysIso(issueDate, days) : f.due_date,
      };
    });
  };

  /** Validates everything and points at the first problem. */
  const checkValid = (): boolean => {
    setHasSubmitted(true);
    const errs = validate(form, items);
    setErrors(errs);
    if (Object.keys(errs).length === 0) return true;
    if (errs.service_date) setMoreOpen(true);
    if (errs.issue_date) setIssueDateOpen(true);
    requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
    return false;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkValid()) return;
    setLoading(true);
    try {
      const saved = await save(false);
      toast.success(startedNew ? t("invoices.invoice_created") : t("invoices.invoice_updated"));
      onSave(saved.id);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  const handleSend = async () => {
    if (!checkValid()) return;
    setLoading(true);
    try {
      const saved = await save(true);
      setLastSavedAt(Date.now());
      setSaveStatus("saved");
      setSendTarget(saved);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  const handleDiscard = async () => {
    // A draft still being created goes to the trash too.
    if (createRef.current) await createRef.current.catch(() => null);
    const draftId = createdIdRef.current;
    if (draftId) {
      try {
        await api.deleteInvoice(draftId);
        toast.success(t("invoice_form.draft_discarded"));
      } catch (err: unknown) {
        toast.error(formatApiError(err, t));
        return;
      }
    }
    navigate("/invoices/all");
  };

  const availableCredit = Math.max(0, Number(customer?.available_credit) || 0);
  const peppolUnreachable = !!customer?.einvoice_receiver_id && customer?.peppol_reachable === 0;
  const customerTemplate = templates.find((tp) => tp.id === customer?.default_template_id);
  const defaultTemplate = templates.find((tp) => !!tp.is_default);
  const customerChips = [
    customer?.currency,
    customer?.language ? localeName(customer.language) : null,
    customer?.einvoice_format ? einvoiceFormatName(customer.einvoice_format) : null,
    customerTemplate?.name,
  ].filter((chip): chip is string => !!chip);

  const previewId = isEdit ? (id ?? null) : createdId;
  const itemsDone = items.every((it) => it.description.trim() && it.quantity > 0);
  const isDraftNumber = !form.invoice_number || form.invoice_number.startsWith("DRAFT-");

  const moreSummary = (() => {
    const parts: string[] = [];
    if (!isDraftNumber) parts.push(form.invoice_number);
    if (form.service_period_start && form.service_period_end) {
      parts.push(
        t("invoices.service_period_range", {
          start: formatDate(form.service_period_start),
          end: formatDate(form.service_period_end),
        }),
      );
    } else if (form.service_date) {
      parts.push(`${t("invoices.service_date")} ${formatDate(form.service_date)}`);
    }
    if (form.currency.toUpperCase() !== baseCurrency.toUpperCase()) parts.push(form.currency);
    if (form.locale) parts.push(localeName(form.locale));
    const template = templates.find((tp) => tp.id === form.template_id);
    if (template) parts.push(template.name);
    if (form.tags.length > 0) parts.push(form.tags.join(", "));
    if (form.cash_discount_type) parts.push(t("invoices.cash_discount"));
    return parts.length > 0 ? parts.join(" · ") : t("invoice_form.more_options_hint");
  })();

  const issueLabel =
    form.issue_date === todayIso()
      ? t("invoice_form.issued_today")
      : t("invoice_form.issued_on", { date: formatDate(form.issue_date) });

  const actionButtons = (compact: boolean) => (
    <>
      {!compact && startedNew && (!createdId || canDelete) && (
        <Button type="button" variant="ghost" onClick={handleDiscard} disabled={loading}>
          {t("invoice_form.discard")}
        </Button>
      )}
      <Button
        type="submit"
        variant="outline"
        size={compact ? "lg" : "default"}
        disabled={loading}
        title={`${t("invoice_form.save_draft")} (Ctrl+S)`}
      >
        {t("invoice_form.save_draft")}
      </Button>
      {canSend && (
        <Button
          type="button"
          size={compact ? "lg" : "default"}
          onClick={handleSend}
          disabled={loading}
        >
          <Send className="h-4 w-4" />
          {compact ? t("invoices.send") : t("invoice_form.send_invoice")}
        </Button>
      )}
    </>
  );

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="@container/page" noValidate>
      <FormToolbar
        title={startedNew ? t("invoices.new_invoice") : t("invoices.edit_invoice")}
        statusLabel={t("invoices.status_draft")}
        saveStatus={saveStatus}
        lastSavedAt={lastSavedAt}
        total={money(totals.total)}
        onPreview={() => setPreviewOpen(true)}
        actions={actionButtons(false)}
      />

      <div className="grid items-start gap-6 @min-[1080px]/page:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <div className="min-w-0 max-w-[880px] space-y-4">
          {/* 1. Customer */}
          <CustomerStep
            step={1}
            customers={customers}
            customersTotal={customersTotal}
            customerId={form.customer_id}
            customer={customer}
            changing={changingCustomer}
            onChangingChange={setChangingCustomer}
            onSelect={handleCustomerChange}
            onAddNew={canAddCustomer ? handleAddCustomer : undefined}
            onOpen={fetchCustomers}
            error={errors.customer_id}
            chips={customerChips}
          >
            {(availableCredit > 0 || peppolUnreachable) && (
              <div className="mt-3 space-y-2">
                {availableCredit > 0 && (
                  <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
                    <Info className="h-4 w-4 shrink-0" />
                    {t("record_payment.available_credit", {
                      amount: formatCurrency(availableCredit, form.currency),
                    })}
                  </div>
                )}
                {peppolUnreachable && (
                  <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
                    <Info className="h-4 w-4 shrink-0" />
                    {t("peppol.invoice_form_unreachable")}
                  </div>
                )}
              </div>
            )}
          </CustomerStep>

          {/* 2. Items */}
          <StepCard
            step={2}
            done={itemsDone}
            title={t("invoice_form.step_items")}
            titleId={itemsTitleId}
            aside={
              <>
                <Switch
                  id={pricesTaxId}
                  checked={form.prices_include_tax}
                  onCheckedChange={(checked) =>
                    setForm((f) => ({ ...f, prices_include_tax: checked }))
                  }
                />
                <Label htmlFor={pricesTaxId} className="text-xs font-normal text-muted-foreground">
                  {t("invoices.prices_include_tax")}
                </Label>
              </>
            }
          >
            <LineItemsEditor
              kind="invoice"
              lines={lines}
              products={products}
              taxDefs={taxDefs}
              currency={form.currency}
              errors={errors}
              previous={previous}
              onApplyPrevious={() => {
                if (previous) {
                  lines.appendLines(editablePrices(previous.items, form.prices_include_tax));
                }
                setPrevious(null);
              }}
            />
            <TotalsSummary
              totals={totals}
              currency={form.currency}
              taxDefs={taxDefs}
              discountType={form.discount_type}
              discountValue={form.discount_value}
              onDiscountChange={(type, value) =>
                setForm((f) => ({ ...f, discount_type: type, discount_value: value }))
              }
              baseCurrency={baseCurrency}
              exchangeRate={form.exchange_rate}
            />
          </StepCard>

          {/* 3. Payment */}
          <StepCard
            step={3}
            done={!!form.due_date}
            title={t("invoice_form.step_payment")}
            titleId={paymentTitleId}
          >
            <div className="space-y-2">
              <span id={dueLabelId} className="block text-sm font-medium">
                {t("invoice_form.due")}
              </span>
              <DuePicker
                terms={form.payment_terms}
                custom={dueCustom}
                onPreset={applyTermsPreset}
                onCustom={chooseCustomDue}
                labelledBy={dueLabelId}
              />
              {dueCustom && (
                <div className="grid gap-3 pt-1 sm:grid-cols-2">
                  <FormField label={t("invoices.due_date")} error={errors.due_date}>
                    <DatePicker
                      value={form.due_date}
                      min={form.issue_date || undefined}
                      clearable
                      onChange={(due) => {
                        markTouched("due_date");
                        setForm((f) => ({ ...f, due_date: due }));
                      }}
                      aria-invalid={!!errors.due_date}
                    />
                  </FormField>
                  <FormField label={t("invoice_form.terms_text")}>
                    <Input
                      value={form.payment_terms}
                      placeholder={t("invoice_form.terms_text_placeholder")}
                      onChange={(e) => setForm((f) => ({ ...f, payment_terms: e.target.value }))}
                    />
                  </FormField>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {form.due_date ? (
                  <>
                    {t("invoice_form.due")}{" "}
                    <strong className="font-semibold text-foreground">
                      {formatDate(form.due_date)}
                    </strong>
                  </>
                ) : (
                  t("invoice_form.no_due_date")
                )}
                {" · "}
                {issueLabel}
                {!issueDateOpen && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline"
                      onClick={() => setIssueDateOpen(true)}
                    >
                      {t("invoice_form.change_issue_date")}
                    </button>
                  </>
                )}
              </p>
              {!dueCustom && errors.due_date && (
                <p className="text-xs text-destructive">{errors.due_date}</p>
              )}
              {issueDateOpen && (
                <FormField
                  label={t("invoices.issue_date")}
                  error={errors.issue_date}
                  required
                  className="max-w-[16rem]"
                >
                  <DatePicker
                    value={form.issue_date}
                    presets={["today"]}
                    onChange={handleIssueDateChange}
                    onBlur={() => markTouched("issue_date")}
                    aria-invalid={!!errors.issue_date}
                  />
                </FormField>
              )}
            </div>
          </StepCard>

          <NoteSection
            value={form.notes}
            onChange={(notes) => setForm((f) => ({ ...f, notes }))}
            hint={
              defaultNotes && form.notes === defaultNotes
                ? t("invoice_form.note_default_hint")
                : undefined
            }
          />

          <MoreOptionsSection open={moreOpen} onOpenChange={setMoreOpen} summary={moreSummary}>
            <FormField
              label={t("invoices.invoice_number")}
              hint={isDraftNumber ? t("invoice_form.number_hint") : undefined}
            >
              <Input
                value={isDraftNumber ? "" : form.invoice_number}
                placeholder={isDraftNumber ? t("invoices.auto_number_on_send") : undefined}
                disabled={isDraftNumber}
                onChange={(e) => setForm((f) => ({ ...f, invoice_number: e.target.value }))}
                className={cn(isDraftNumber && "text-muted-foreground")}
              />
            </FormField>
            <FormField
              label={servicePeriod ? t("invoices.service_period") : t("invoices.service_date")}
              error={errors.service_date}
              hint={t("invoices.service_date_hint")}
              group
            >
              <div className="space-y-1.5">
                {servicePeriod ? (
                  <div className="grid grid-cols-2 gap-2">
                    {(["service_period_start", "service_period_end"] as const).map((key) => (
                      <div key={key} className="space-y-1">
                        <Label
                          htmlFor={`${servicePeriodId}-${key}`}
                          className="text-xs text-muted-foreground"
                        >
                          {t(`invoices.${key}`)}
                        </Label>
                        <DatePicker
                          id={`${servicePeriodId}-${key}`}
                          value={form[key]}
                          min={
                            key === "service_period_end"
                              ? form.service_period_start || undefined
                              : undefined
                          }
                          clearable
                          onChange={(day) => {
                            markTouched("service_date");
                            setForm((f) => ({ ...f, [key]: day }));
                          }}
                          aria-invalid={!!errors.service_date}
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <DatePicker
                    aria-label={t("invoices.service_date")}
                    value={form.service_date}
                    clearable
                    onChange={(day) => setForm((f) => ({ ...f, service_date: day }))}
                  />
                )}
                <button
                  type="button"
                  className="text-xs text-primary hover:underline"
                  onClick={toggleServicePeriod}
                >
                  {servicePeriod
                    ? t("invoices.service_use_date")
                    : t("invoices.service_use_period")}
                </button>
              </div>
            </FormField>
            <FormField label={t("invoices.currency")}>
              <CurrencyCombobox value={form.currency} onChange={handleCurrencyChange} />
            </FormField>
            <ExchangeRateField
              fromCurrency={form.currency}
              baseCurrency={baseCurrency}
              rate={form.exchange_rate}
              onChange={(rate) => setForm((f) => ({ ...f, exchange_rate: rate }))}
              amount={totals.total}
            />
            <FormField label={t("invoice_form.language")}>
              <select
                value={form.locale}
                onChange={(e) => setForm((f) => ({ ...f, locale: e.target.value }))}
                className="form-select"
              >
                <option value="">
                  {customer?.language
                    ? t("invoice_form.language_from_customer", {
                        language: localeName(customer.language),
                      })
                    : t("invoice_form.language_default")}
                </option>
                {INVOICE_LOCALES.map((code) => (
                  <option key={code} value={code}>
                    {localeName(code)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("invoice_form.template")}>
              <select
                value={form.template_id}
                onChange={(e) => setForm((f) => ({ ...f, template_id: e.target.value }))}
                className="form-select"
              >
                <option value="">
                  {customerTemplate
                    ? t("invoice_form.template_from_customer", { name: customerTemplate.name })
                    : t("invoice_form.template_default", {
                        name: defaultTemplate?.name ?? "",
                      })}
                </option>
                {templates.map((tp) => (
                  <option key={tp.id} value={tp.id}>
                    {tp.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("tags.title")} hint={t("tags.hint")} className="md:col-span-2">
              <TagInput
                value={form.tags}
                onChange={(tags) => setForm((f) => ({ ...f, tags }))}
                suggestions={tagSuggestions}
                placeholder={t("tags.placeholder")}
                ariaLabel={t("tags.title")}
              />
            </FormField>
            <div className="space-y-2 md:col-span-2">
              <span className="block text-sm font-medium">{t("invoices.cash_discount")}</span>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-36">
                  <Label
                    htmlFor={`${cashDiscountId}-type`}
                    className="text-xs text-muted-foreground"
                  >
                    {t("invoices.cash_discount_type")}
                  </Label>
                  <select
                    id={`${cashDiscountId}-type`}
                    value={form.cash_discount_type}
                    onChange={(e) => setForm((f) => ({ ...f, cash_discount_type: e.target.value }))}
                    className="form-select"
                  >
                    <option value="">{t("common.none")}</option>
                    <option value="percentage">%</option>
                    <option value="amount">{t("common.fixed")}</option>
                  </select>
                </div>
                {form.cash_discount_type && (
                  <>
                    <div className="w-32">
                      <Label
                        htmlFor={`${cashDiscountId}-value`}
                        className="text-xs text-muted-foreground"
                      >
                        {t("invoices.cash_discount_value")}
                      </Label>
                      <NumberInput
                        id={`${cashDiscountId}-value`}
                        value={form.cash_discount_value}
                        min={0}
                        decimals={2}
                        onValueChange={(v) => setForm((f) => ({ ...f, cash_discount_value: v }))}
                      />
                    </div>
                    <div className="w-32">
                      <Label
                        htmlFor={`${cashDiscountId}-days`}
                        className="text-xs text-muted-foreground"
                      >
                        {t("invoices.cash_discount_days")}
                      </Label>
                      <NumberInput
                        id={`${cashDiscountId}-days`}
                        value={form.cash_discount_days}
                        min={0}
                        integer
                        onValueChange={(v) => setForm((f) => ({ ...f, cash_discount_days: v }))}
                      />
                    </div>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">{t("invoices.cash_discount_hint")}</p>
            </div>
          </MoreOptionsSection>
        </div>

        {/* Live preview beside the form when there is room */}
        <aside
          aria-label={t("invoice_form.preview")}
          className="sticky top-[52px] hidden max-h-[calc(100vh-170px)] overflow-y-auto @min-[1080px]/page:block"
        >
          <h2 className="mb-2 text-sm font-semibold">{t("invoice_form.preview")}</h2>
          <InvoicePreviewPanel documentId={previewId} refreshKey={previewKey} />
        </aside>
      </div>

      <PhoneActionBar total={money(totals.total)}>{actionButtons(true)}</PhoneActionBar>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t("invoice_form.preview")}</DialogTitle>
          </DialogHeader>
          <InvoicePreviewPanel documentId={previewId} refreshKey={previewKey} />
        </DialogContent>
      </Dialog>

      {sendTarget && (
        <SendInvoiceDialog
          open
          onOpenChange={(open) => {
            if (!open) setSendTarget(null);
          }}
          invoiceId={sendTarget.id}
          customerEmail={customer?.email ?? null}
          invoiceNumber={sendTarget.invoice_number}
          onSuccess={() => navigate(`/invoices/${sendTarget.id}`)}
        />
      )}
    </form>
  );
}
