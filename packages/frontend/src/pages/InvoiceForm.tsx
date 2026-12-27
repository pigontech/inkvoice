import { Info, Send } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { CountryQuestion } from "@/components/invoice-form/CountryQuestion";
import { CustomerStep } from "@/components/invoice-form/CustomerStep";
import { DuePicker } from "@/components/invoice-form/DuePicker";
import {
  DocumentFieldsSection,
  MoreOptionsSection,
  NoteSection,
} from "@/components/invoice-form/FormSections";
import { FormToolbar, PhoneActionBar } from "@/components/invoice-form/FormToolbar";
import {
  useFieldsFromCustomer,
  useFormShortcuts,
  useLeaveForm,
  useLineItems,
  usePreviousLines,
} from "@/components/invoice-form/hooks";
import { InvoicePreviewPanel } from "@/components/invoice-form/InvoicePreviewPanel";
import { CATALOG_PAGE, type CatalogProduct } from "@/components/invoice-form/ItemField";
import { LineItemsEditor } from "@/components/invoice-form/LineItemsEditor";
import {
  ServiceDateField,
  serviceDatesError,
  serviceDatesSummary,
} from "@/components/invoice-form/ServiceDateField";
import { StepCard } from "@/components/invoice-form/StepCard";
import { TotalsSummary } from "@/components/invoice-form/TotalsSummary";
import { computeTotals, editablePrices } from "@/components/invoice-form/totals";
import {
  type CustomerDetails,
  fieldErrors,
  genKey,
  isUnchanged,
  type LineItem,
  lineErrors,
  type TaxDef,
  type TemplateOption,
} from "@/components/invoice-form/types";
import { MarkdownHint } from "@/components/invoices/DocumentText";
import { InvoiceFilesCard } from "@/components/invoices/InvoiceFilesCard";
import { SendInvoiceDialog } from "@/components/invoices/SendInvoiceDialog";
import { usePageTrail } from "@/components/layout/page-trail";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { CUSTOMER_PAGE, type CustomerOption } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { ExchangeRateField } from "@/components/shared/ExchangeRateField";
import { FormField } from "@/components/shared/FormField";
import { RecordPending } from "@/components/shared/LoadFailed";
import { isPresetTerms, paymentTermsToDays } from "@/components/shared/PaymentTermsPicker";
import { RecipientsField } from "@/components/shared/RecipientsField";
import type { SaveStatus } from "@/components/shared/SaveStatusIndicator";
import { TagInput } from "@/components/shared/TagInput";
import { DiscardChangesDialog } from "@/components/shared/UnsavedChangesPrompt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { isTypingNumber, NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { useCan } from "@/hooks/use-can";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { useOwnForm } from "@/hooks/use-own-form";
import { useStillHere } from "@/hooks/use-still-here";
import { useTranslation } from "@/i18n";
import { isInvoiceFormEditable } from "@/lib/constants";
import { type FieldValues, invalidFields, missingFields } from "@/lib/custom-fields";
import { addDaysIso, serverTime, todayIso } from "@/lib/date";
import { parseAddressList } from "@/lib/email-list";
import { formatApiError } from "@/lib/format-api-error";
import { markRowHighlight } from "@/lib/highlight-row";
import { consumeInvoiceDraft, saveInvoiceDraft } from "@/lib/invoice-draft";
import { listPath } from "@/lib/list-address";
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

export default function InvoiceFormPage(props: Props) {
  const { id } = useParams();
  const { key, onCreated } = useOwnForm(id);
  return <InvoiceForm key={key} onCreated={onCreated} {...props} />;
}

function InvoiceForm({ onSave, onCreated }: Props & { onCreated: (id: string) => void }) {
  const { id } = useParams();
  const isEdit = !!id && id !== "new";
  const navigate = useNavigate();
  const isHere = useStillHere();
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
  // What the form starts with: the stored invoice, or the defaults of a new one.
  const [loaded, setLoaded] = useState(false);
  const [taxesRead, setTaxesRead] = useState(false);
  // It goes on with what was typed before "Add customer".
  const [restored, setRestored] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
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
  const [hasTriedToSend, setHasTriedToSend] = useState(false);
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
    // What it bills, for a business in France; "" is what the settings say.
    operation_kind: "",
    // The customer's addresses it goes to; none means the main one.
    email_to: [] as string[],
    tags: [] as string[],
    custom_fields: {} as FieldValues,
  });
  // Whether the service date is entered as a period instead of one date.
  const [servicePeriod, setServicePeriod] = useState(false);

  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );

  const inBelgium = useSettingsStore((s) => s.settings.company_country?.toUpperCase() === "BE");
  const inFrance = useSettingsStore((s) => s.settings.company_country?.toUpperCase() === "FR");
  const usualOperation = useSettingsStore((s) => s.settings.french_operation_kind || "");

  const [touched, setTouched] = useState<Set<string>>(new Set());

  const markTouched = useCallback((field: string) => {
    setTouched((prev) => (prev.has(field) ? prev : new Set(prev).add(field)));
  }, []);

  const customFields = useCustomFields();
  // Read through a ref where the draft saves itself: that they have arrived is no change to save.
  const fieldsRef = useRef(customFields);
  fieldsRef.current = customFields;
  useFieldsFromCustomer(startedNew, customFields, customer, (change) =>
    setForm((f) => ({ ...f, custom_fields: change(f.custom_fields) })),
  );

  const lines = useLineItems(taxDefs, markTouched);
  const { items, setItems, loadItems } = lines;
  useFormShortcuts(formRef, lines.addItem);

  // What the server has, or what a new invoice started with.
  const savedRef = useRef({ form, items: [] as LineItem[] });
  /** Fills in what nobody typed, so that leaving the form then loses nothing. */
  const prefill = useCallback((change: (f: typeof form) => typeof form) => {
    savedRef.current = { ...savedRef.current, form: change(savedRef.current.form) };
    setForm(change);
  }, []);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  usePageTrail([
    { label: t("nav.invoices"), href: listPath("/invoices/all") },
    { label: startedNew ? t("invoices.new_invoice") : t("invoices.edit_invoice") },
  ]);

  const validate = useCallback(
    (f: typeof form, itms: LineItem[]): Record<string, string> => {
      const newErrors: Record<string, string> = {};
      if (!f.customer_id) newErrors.customer_id = t("validation.customer_required");
      if (!f.issue_date) newErrors.issue_date = t("validation.issue_date_required");
      if (f.due_date && f.due_date < f.issue_date)
        newErrors.due_date = t("validation.due_date_after_issue");
      const serviceError = serviceDatesError(f, t);
      if (serviceError) newErrors.service_date = serviceError;
      return {
        ...newErrors,
        ...lineErrors(itms, t),
        ...fieldErrors(invalidFields, fieldsRef.current, f.custom_fields, itms, t),
      };
    },
    [t],
  );

  // Required custom fields that are empty: sending asks for them, while a draft
  // can always be saved without.
  const missing = useCallback(
    (f: typeof form, itms: LineItem[]) =>
      fieldErrors(missingFields, customFields, f.custom_fields, itms, t),
    [t, customFields],
  );

  // Eager live validation: surface errors immediately for fields the user has interacted with,
  // and surface every error after first submit attempt.
  useEffect(() => {
    const all = { ...validate(form, items), ...(hasTriedToSend ? missing(form, items) : {}) };
    if (hasSubmitted) {
      setErrors(all);
      return;
    }
    const filtered: Record<string, string> = {};
    for (const [key, msg] of Object.entries(all)) {
      if (touched.has(key)) filtered[key] = msg;
    }
    setErrors(filtered);
  }, [form, items, hasSubmitted, hasTriedToSend, touched, validate, missing]);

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
    api.listTaxDefinitions().then(
      (r) => {
        setTaxDefs(r.data as TaxDef[]);
        setTaxesRead(true);
      },
      (err: unknown) => {
        // Whoever may not see the taxes works without them.
        if (err instanceof ApiError && err.status === 403) setTaxesRead(true);
        else setLoadError(err);
      },
    );
    api.listTags().then((r) => setTagSuggestions(r.data.map((tag: { name: string }) => tag.name)));
    api
      .listTemplates()
      .then((r) => setTemplates(r.data))
      .catch(() => {
        // The template picker just shows the default.
      });
  }, [fetchCustomers]);

  // A foreign currency starts with the rate the server knows for it: today's or
  // the one used last. Until it answers, another currency can be picked or a
  // rate typed in, and those stay.
  const suggestRate = useCallback(
    (currency: string) => {
      api
        .getSuggestedRate(currency)
        .then(({ data: { rate } }) => {
          if (rate === null) return;
          prefill((f) =>
            f.currency === currency && f.exchange_rate === 1 ? { ...f, exchange_rate: rate } : f,
          );
        })
        .catch(() => {
          // It stays 1, and the field says what that means.
        });
    },
    [prefill],
  );

  // Read through a ref where the invoice is loaded: another language is no reason to
  // load it again, over what is typed.
  const tRef = useRef(t);
  tRef.current = t;
  // The invoice itself: account defaults for a new one, the stored one when editing.
  useEffect(() => {
    if (!isEdit) {
      // Restore an in-progress draft if we're coming back from "Add customer";
      // otherwise seed the new invoice from account defaults. (Skipping the
      // defaults fetch when restoring avoids clobbering the user's draft.)
      const draft = consumeInvoiceDraft();
      if (draft) {
        setRestored(true);
        // Defaults first: a draft saved by an older version lacks newer fields.
        const draftForm = draft.form as typeof form;
        prefill((f) => ({ ...f, ...(draft.start as typeof form) }));
        setForm((f) => ({ ...f, ...draftForm }));
        setServicePeriod(!!(draftForm.service_period_start || draftForm.service_period_end));
        setDueCustom(!!draftForm.payment_terms && !isPresetTerms(draftForm.payment_terms));
        setItems((draft.items as LineItem[]).map((it) => ({ ...it, _key: genKey() })));
      } else {
        api.getWorkspaceDefaults().then((r) => {
          const terms = r.data.default_payment_terms || "";
          setDefaultNotes(r.data.default_notes || "");
          setDueCustom(!!terms && !isPresetTerms(terms));
          prefill((f) => {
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
          const currency = r.data.currency || "USD";
          if (currency !== (r.data.base_currency || currency)) suggestRate(currency);
          setLoaded(true);
        }, setLoadError);
      }
      return;
    }

    if (id === createdIdRef.current) {
      // This page just created the draft; what's on screen is current.
      setLoaded(true);
      return;
    }

    setLoaded(false);
    api.getInvoice(id!).then((r) => {
      if (!isHere()) return;
      const inv = r.data;
      if (inv.deleted_at) {
        toast.error(tRef.current("common.error_in_trash"));
        navigate(`/invoices/${id}`, { replace: true });
        return;
      }
      if (!isInvoiceFormEditable(inv)) {
        toast.error(
          tRef.current(
            inv.type === "credit_note"
              ? "invoices.credit_note_not_editable"
              : "invoices.invoice_not_editable",
          ),
        );
        navigate(`/invoices/${id}`, { replace: true });
        return;
      }
      const loaded = {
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
        operation_kind: inv.operation_kind || "",
        email_to: inv.email_to ? inv.recipients : [],
        tags: inv.tags || [],
        custom_fields: inv.custom_fields ?? {},
      };
      setForm(loaded);
      setServicePeriod(!!(inv.service_period_start || inv.service_period_end));
      setDueCustom(
        !isPresetTerms(inv.payment_terms || "") && !!(inv.payment_terms || inv.due_date),
      );
      const lines = loadItems(editablePrices(inv.items, !!inv.prices_include_tax));
      savedRef.current = { form: loaded, items: lines };
      if (inv.updated_at) {
        setLastSavedAt(serverTime(inv.updated_at));
        setSaveStatus("saved");
      }
      setLoaded(true);
    }, setLoadError);
  }, [id, isEdit, isHere, navigate, setItems, loadItems, suggestRate, prefill]);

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
      email_to: form.email_to.join(", ") || null,
      discount_type: form.discount_type || null,
      cash_discount_type: form.cash_discount_type || null,
      cash_discount_value: form.cash_discount_value,
      cash_discount_days: form.cash_discount_days,
      operation_kind: form.operation_kind || null,
      items: items.map(({ _key, _productUnit, ...item }, i) => ({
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
      const sent = { form, items };
      if (!savedIdRef.current && createRef.current) await createRef.current.catch(() => null);
      if (savedIdRef.current) {
        const savedId = savedIdRef.current;
        const r = await api.updateInvoice(savedId, payload);
        savedRef.current = sent;
        return { id: savedId, invoice_number: r.data?.invoice_number ?? form.invoice_number };
      }
      const pending = api.createInvoice(payload).then((r) => {
        const created: SavedInvoice = { id: r.data.id, invoice_number: r.data.invoice_number };
        savedIdRef.current = created.id;
        savedRef.current = sent;
        createdIdRef.current = created.id;
        setCreatedId(created.id);
        onCreated(created.id);
        markRowHighlight("invoice", created.id);
        if (switchUrl && isHere()) {
          navigate(`/invoices/${created.id}/edit`, { replace: true });
        }
        return created;
      });
      createRef.current = pending;
      try {
        return await pending;
      } finally {
        createRef.current = null;
      }
    },
    [buildPayload, isHere, navigate, onCreated, form, items],
  );

  // Whether the autosave still has something to save.
  const unsavedRef = useRef(false);
  // Autosave, new and edited invoices alike: 1.5 s after the last change, once
  // the invoice is valid. A new invoice becomes a draft at that point. A number that
  // is still being typed waits: leaving its field starts the time again.
  const autosave = useCallback(async (): Promise<boolean> => {
    unsavedRef.current = false;
    setSaveStatus("saving");
    try {
      await save(true);
      setLastSavedAt(Date.now());
      setSaveStatus("saved");
      setPreviewKey((k) => k + 1);
      return true;
    } catch {
      setSaveStatus("error");
      return false;
    }
  }, [save]);
  useEffect(() => {
    unsavedRef.current = false;
    if (isUnchanged({ form, items }, savedRef.current)) return;
    if (Object.keys(validate(form, items)).length > 0) {
      // Nothing is saved while a field is refused, so it doesn't say "Saved". The
      // empty form from before the invoice was there says nothing about that.
      if (loaded) setSaveStatus((status) => (status === "saved" ? "idle" : status));
      return;
    }
    unsavedRef.current = true;
    const timer = setTimeout(() => {
      if (unsavedRef.current && !isTypingNumber()) autosave();
    }, 1500);
    return () => clearTimeout(timer);
  }, [form, items, loaded, validate, autosave]);

  const { question, letGo } = useLeaveForm({
    form,
    items,
    formRef,
    savedRef,
    isValid: () => Object.keys(validate(form, items)).length === 0,
    save: autosave,
    isOwn: (to) => to.pathname === `/invoices/${savedIdRef.current}/edit`,
  });

  // The preview shows what is saved, so a change of a moment ago doesn't wait for its turn.
  const openPreview = () => {
    setPreviewOpen(true);
    if (unsavedRef.current) autosave();
  };

  const [previous, setPrevious] = usePreviousLines("invoice", form.customer_id, savedIdRef);

  const totals = computeTotals(
    items,
    form.prices_include_tax,
    form.discount_type,
    form.discount_value,
  );
  const money = (amount: number) => formatCurrency(amount, form.currency);

  // Every currency has a rate of its own, so the old one never stays.
  const handleCurrencyChange = (code: string) => {
    if (code === form.currency) return;
    setForm((f) => ({ ...f, currency: code, exchange_rate: 1 }));
    if (code.toUpperCase() !== baseCurrency.toUpperCase()) suggestRate(code);
  };

  const handleCustomerChange = (customerId: string, picked?: CustomerOption | null) => {
    markTouched("customer_id");
    const cust = picked ?? customers.find((c: any) => c.id === customerId);
    setForm((f) => ({
      ...f,
      customer_id: customerId,
      email_to: customerId === f.customer_id ? f.email_to : [],
    }));
    if (cust?.currency) handleCurrencyChange(cust.currency);
    setChangingCustomer(false);
  };

  // "Add customer": detour to the customer-create page without losing work.
  // A new invoice without a draft yet snapshots its state; otherwise pending
  // edits are saved first (autosave is debounced, so a click could drop them).
  // We come back here via Customers' return-flow with addedCustomerId in state.
  const handleAddCustomer = async (prefillName?: string) => {
    let returnTo = location.pathname + location.search;
    if (createRef.current) await createRef.current.catch(() => null);
    if (!savedIdRef.current) {
      saveInvoiceDraft(form, items, savedRef.current.form);
      letGo();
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
    if (isEdit && !loaded) return;
    if (!customers.some((c: any) => c.id === pendingCustomerId)) return;
    handleCustomerChange(pendingCustomerId);
    setPendingCustomerId(null);
    // Drop the nav state so a later manual reload doesn't re-apply it.
    window.history.replaceState({}, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCustomerId, customers, isEdit, loaded]);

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

  /** Validates everything, for sending also the required fields, and points at the first problem. */
  const checkValid = (toSend = false): boolean => {
    setHasSubmitted(true);
    if (toSend) setHasTriedToSend(true);
    const errs = { ...validate(form, items), ...(toSend ? missing(form, items) : {}) };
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
    if (!checkValid(true)) return;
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

  /** Files are kept with the draft, so the first one saves it like Send does. */
  const saveDraftForFiles = async (): Promise<string | null> => {
    if (savedIdRef.current) return savedIdRef.current;
    if (!checkValid()) {
      toast.error(t("invoice_files.invoice_first"));
      return null;
    }
    try {
      const saved = await save(true);
      setLastSavedAt(Date.now());
      setSaveStatus("saved");
      return saved.id;
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
      return null;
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
    letGo();
    navigate(listPath("/invoices/all"));
  };

  // Without them it would start in USD, without a due date and with 0 % for every product.
  if (!restored && !(loaded && taxesRead)) return <RecordPending error={loadError} />;

  const mainEmail = customer?.email ? [customer.email] : [];
  const extraEmails = parseAddressList(customer?.extra_emails ?? "") ?? [];
  const recipients = form.email_to.length > 0 ? form.email_to : mainEmail;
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
  const itemsDone =
    Object.keys({
      ...lineErrors(items, t),
      ...fieldErrors(missingFields, customFields, {}, items, t),
    }).length === 0;
  const isDraftNumber = !form.invoice_number || form.invoice_number.startsWith("DRAFT-");

  const moreSummary = (() => {
    const parts: string[] = [];
    if (!isDraftNumber) parts.push(form.invoice_number);
    const serviceDates = serviceDatesSummary(form, t);
    if (serviceDates) parts.push(serviceDates);
    if (form.currency.toUpperCase() !== baseCurrency.toUpperCase()) {
      // The rate is in this section, so the closed one says when it's missing.
      parts.push(form.exchange_rate === 1 ? `${form.currency} 1:1` : form.currency);
    }
    if (form.locale) parts.push(localeName(form.locale));
    const template = templates.find((tp) => tp.id === form.template_id);
    if (template) parts.push(template.name);
    if (form.tags.length > 0) parts.push(form.tags.join(", "));
    if (form.cash_discount_type) parts.push(t("invoices.cash_discount"));
    if (form.operation_kind) parts.push(t(`french_invoices.${form.operation_kind}`));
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
        onPreview={openPreview}
        actions={actionButtons(false)}
      />

      <div className="grid items-start gap-6 @min-[1080px]/page:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <div className="min-w-0 max-w-[880px] space-y-4">
          <CountryQuestion />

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
            {!changingCustomer && extraEmails.length > 0 && (
              <div className="mt-3">
                <RecipientsField
                  legend={t("invoice_form.send_to")}
                  hint={t("invoice_form.send_to_hint")}
                  addresses={[...mainEmail, ...extraEmails]}
                  value={recipients}
                  onChange={(email_to) => setForm((f) => ({ ...f, email_to }))}
                />
              </div>
            )}
            {(availableCredit > 0 || peppolUnreachable) && (
              <div className="mt-3 space-y-2">
                {availableCredit > 0 && (
                  <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
                    <Info className="h-4 w-4 shrink-0" />
                    {t("record_payment.available_credit", {
                      amount: formatCurrency(availableCredit, baseCurrency),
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
              customFields={customFields}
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
                    <MarkdownHint />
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

          <DocumentFieldsSection
            fields={customFields}
            values={form.custom_fields}
            onChange={(custom_fields, key) => {
              markTouched(`field_${key}`);
              setForm((f) => ({ ...f, custom_fields }));
            }}
            errors={errors}
          />

          <NoteSection
            value={form.notes}
            onChange={(notes) => setForm((f) => ({ ...f, notes }))}
            hint={
              defaultNotes && form.notes === defaultNotes
                ? t("invoice_form.note_default_hint")
                : undefined
            }
          />

          <InvoiceFilesCard
            invoiceId={previewId}
            canEdit={can("invoices", "update")}
            saveDraft={saveDraftForFiles}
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
            <ServiceDateField
              value={form}
              onChange={(dates) => setForm((f) => ({ ...f, ...dates }))}
              period={servicePeriod}
              onPeriodChange={setServicePeriod}
              error={errors.service_date}
              onTouch={() => markTouched("service_date")}
            />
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
              <NativeSelect
                value={form.locale}
                onChange={(e) => setForm((f) => ({ ...f, locale: e.target.value }))}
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
              </NativeSelect>
            </FormField>
            <FormField label={t("invoice_form.template")}>
              <NativeSelect
                value={form.template_id}
                onChange={(e) => setForm((f) => ({ ...f, template_id: e.target.value }))}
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
              </NativeSelect>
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
            {inFrance && (usualOperation === "both" || form.operation_kind) && (
              <FormField label={t("french_invoices.operation_here")}>
                <NativeSelect
                  value={form.operation_kind || usualOperation}
                  onChange={(e) => {
                    const kind = e.target.value;
                    setForm((f) => ({
                      ...f,
                      operation_kind: kind === usualOperation ? "" : kind,
                    }));
                  }}
                >
                  <option value="both">{t("french_invoices.both")}</option>
                  <option value="services">{t("french_invoices.services")}</option>
                  <option value="goods">{t("french_invoices.goods")}</option>
                </NativeSelect>
              </FormField>
            )}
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
                  <NativeSelect
                    id={`${cashDiscountId}-type`}
                    value={form.cash_discount_type}
                    onChange={(e) => setForm((f) => ({ ...f, cash_discount_type: e.target.value }))}
                  >
                    <option value="">{t("common.none")}</option>
                    <option value="percentage">%</option>
                    <option value="amount">{t("common.fixed")}</option>
                  </NativeSelect>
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
              {form.cash_discount_type && (
                <p className="text-xs text-muted-foreground">
                  {t(inBelgium ? "invoices.cash_discount_belgium" : "invoices.cash_discount_shown")}
                </p>
              )}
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

      <DiscardChangesDialog
        open={question.asking}
        onStay={question.stay}
        onDiscard={question.leave}
        description={t("common.discard_changes_description")}
      />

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
          customerId={form.customer_id}
          customerEmail={recipients[0] ?? null}
          customerCc={recipients.slice(1).join(", ")}
          invoiceNumber={sendTarget.invoice_number}
          onSuccess={() => navigate(`/invoices/${sendTarget.id}`)}
        />
      )}
    </form>
  );
}
