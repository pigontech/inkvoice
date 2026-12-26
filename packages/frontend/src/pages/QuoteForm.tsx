import { Send } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { ChoiceChips } from "@/components/invoice-form/ChoiceChips";
import { CustomerStep } from "@/components/invoice-form/CustomerStep";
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
import { SendInvoiceDialog } from "@/components/invoices/SendInvoiceDialog";
import { usePageTrail } from "@/components/layout/page-trail";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { CUSTOMER_PAGE, type CustomerOption } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormField } from "@/components/shared/FormField";
import { RecordPending } from "@/components/shared/LoadFailed";
import type { SaveStatus } from "@/components/shared/SaveStatusIndicator";
import { TagInput } from "@/components/shared/TagInput";
import { DiscardChangesDialog } from "@/components/shared/UnsavedChangesPrompt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { isTypingNumber } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { useCan } from "@/hooks/use-can";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { useOwnForm } from "@/hooks/use-own-form";
import { useStillHere } from "@/hooks/use-still-here";
import { useTranslation } from "@/i18n";
import { type FieldValues, invalidFields, missingFields } from "@/lib/custom-fields";
import { addDaysIso, serverTime, todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { markRowHighlight } from "@/lib/highlight-row";
import { consumeInvoiceDraft, saveInvoiceDraft } from "@/lib/invoice-draft";
import { INVOICE_LOCALES, localeName } from "@/lib/locale-names";
import { type QuoteKind, quoteFormPath, quoteWords } from "@/lib/quote-kind";
import { defaultQuoteValidityDays, QUOTE_VALIDITY_DAYS } from "@/lib/quote-validity";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface SavedQuote {
  id: string;
  quote_number: string;
}

const NO_END = "none";
const CUSTOM = "custom";

/** The preset a validity date matches, if any. */
function validityPreset(issueDate: string, validUntil: string): number | undefined {
  if (!issueDate || !validUntil) return undefined;
  return QUOTE_VALIDITY_DAYS.find((days) => addDaysIso(issueDate, days) === validUntil);
}

/**
 * The form for quotes and pro forma invoices. The address says which of them a
 * new one is, so going from one to the other starts over; what is saved knows
 * its kind.
 */
export default function QuoteFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const asked: QuoteKind = params.get("kind") === "proforma" ? "proforma" : "quote";
  const [started, setStarted] = useState(asked);
  if (!id && started !== asked) setStarted(asked);
  const { key, onCreated } = useOwnForm(id);
  return <QuoteForm key={`${started} ${key}`} startKind={started} onCreated={onCreated} />;
}

interface Props {
  startKind: QuoteKind;
  onCreated: (id: string) => void;
}

function QuoteForm({ startKind, onCreated }: Props) {
  const [kind, setKind] = useState(startKind);
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const isHere = useStillHere();
  const location = useLocation();
  const { t } = useTranslation();
  const words = useMemo(() => quoteWords(kind, t), [kind, t]);
  const can = useCan();
  const canAddCustomer = can("customers", "create");
  const canSend = can("invoices", "publish");
  const canDelete = can("invoices", "delete");

  // The draft this page created itself (by autosave or Send). Switching to its
  // edit URL must not reload what is already on screen.
  const createdIdRef = useRef<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  // A new quote keeps its title after the draft has saved itself.
  const [startedNew] = useState(!isEdit);

  const [loading, setLoading] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [customersTotal, setCustomersTotal] = useState(0);
  const [customer, setCustomer] = useState<CustomerDetails | null>(null);
  const [changingCustomer, setChangingCustomer] = useState(false);
  // What the form starts with: the stored quote, or the defaults of a new one.
  const [loaded, setLoaded] = useState(false);
  const [taxesRead, setTaxesRead] = useState(false);
  // It goes on with what was typed before "Add customer".
  const [restored, setRestored] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  // Customer id to select once the list contains it: set when coming back
  // from the customer-create page via "Add customer" (see handleAddCustomer).
  const [pendingCustomerId, setPendingCustomerId] = useState<string | null>(
    () => (location.state as { addedCustomerId?: string } | null)?.addedCustomerId ?? null,
  );
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [taxDefs, setTaxDefs] = useState<TaxDef[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  // The number the quote has on the server, or the one a new quote will get.
  const [savedNumber, setSavedNumber] = useState("");
  const [nextNumber, setNextNumber] = useState("");
  // A number the server refused because another quote has it.
  const [numberTaken, setNumberTaken] = useState<string | null>(null);
  const [servicePeriod, setServicePeriod] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [hasTriedToSend, setHasTriedToSend] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [issueDateOpen, setIssueDateOpen] = useState(false);
  // "Pick a date" was chosen: the date field stays open, even for a preset date.
  const [validCustom, setValidCustom] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sendTarget, setSendTarget] = useState<SavedQuote | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The note a new quote started with, from Settings.
  const [defaultNotes, setDefaultNotes] = useState("");
  const formRef = useRef<HTMLFormElement>(null);

  const itemsTitleId = useId();
  const validityTitleId = useId();
  const validForId = useId();
  const pricesTaxId = useId();

  const [form, setForm] = useState({
    customer_id: "",
    issue_date: todayIso(),
    valid_until: "",
    // Empty: a new quote takes the next number, a saved one keeps its own.
    quote_number: "",
    service_date: "",
    service_period_start: "",
    service_period_end: "",
    notes: "",
    currency: "USD",
    locale: "",
    template_id: "",
    discount_type: "" as string,
    discount_value: 0,
    prices_include_tax: false,
    tags: [] as string[],
    custom_fields: {} as FieldValues,
  });

  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );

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

  // What the server has, or what a new quote started with.
  const savedRef = useRef({ form, items: [] as LineItem[] });
  /** Fills in what nobody typed, so that leaving the form then loses nothing. */
  const prefill = useCallback((change: (f: typeof form) => typeof form) => {
    savedRef.current = { ...savedRef.current, form: change(savedRef.current.form) };
    setForm(change);
  }, []);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  usePageTrail([
    { label: t("nav.quotes"), href: "/quotes/all" },
    { label: startedNew ? words("quotes.new_quote") : words("quotes.edit_quote") },
  ]);

  const validate = useCallback(
    (f: typeof form, itms: LineItem[]): Record<string, string> => {
      const newErrors: Record<string, string> = {};
      if (!f.customer_id) newErrors.customer_id = t("validation.customer_required");
      if (!f.issue_date) newErrors.issue_date = t("validation.issue_date_required");
      if (f.valid_until && f.issue_date && f.valid_until < f.issue_date)
        newErrors.valid_until = words("quote_form.valid_until_before_issue");
      const serviceError = serviceDatesError(f, t);
      if (serviceError) newErrors.service_date = serviceError;
      if (numberTaken && f.quote_number.trim() === numberTaken)
        newErrors.quote_number = words("quote_form.number_taken");
      return {
        ...newErrors,
        ...lineErrors(itms, t),
        ...fieldErrors(invalidFields, fieldsRef.current, f.custom_fields, itms, t),
      };
    },
    [t, words, numberTaken],
  );

  // Required custom fields that are empty: sending asks for them, while a draft
  // can always be saved without.
  const missing = useCallback(
    (f: typeof form, itms: LineItem[]) =>
      fieldErrors(missingFields, customFields, f.custom_fields, itms, t),
    [t, customFields],
  );

  // Errors show for fields already touched, and for all of them after a save attempt.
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

  // The number a new quote will get, which can hold the customer's initials.
  useEffect(() => {
    if (isEdit) return;
    let stale = false;
    api
      .getNextQuoteNumber(form.customer_id, kind)
      .then((r) => !stale && setNextNumber(r.data.number))
      .catch(() => {
        // The field just has no example number.
      });
    return () => {
      stale = true;
    };
  }, [isEdit, form.customer_id, kind]);

  // Read through a ref where the quote is loaded: another language is no reason to
  // load it again, over what is typed.
  const tRef = useRef(t);
  tRef.current = t;
  // The quote itself: account defaults for a new one, the stored one when editing.
  useEffect(() => {
    if (!isEdit) {
      // Coming back from "Add customer" restores what was typed; otherwise the
      // new quote starts in the account currency.
      const draft = consumeInvoiceDraft(startKind);
      if (draft) {
        setRestored(true);
        // Defaults first: a draft saved by an older version lacks newer fields.
        const draftForm = draft.form as typeof form;
        prefill((f) => ({ ...f, ...(draft.start as typeof form) }));
        setForm((f) => ({ ...f, ...draftForm }));
        setServicePeriod(!!(draftForm.service_period_start || draftForm.service_period_end));
        setItems((draft.items as LineItem[]).map((it) => ({ ...it, _key: genKey() })));
      } else {
        api.getWorkspaceDefaults().then((r) => {
          const pricesIncludeTax = r.data.prices_include_tax === "true";
          // The defaults of quotes speak of an offer, which a pro forma is not.
          const isQuote = startKind === "quote";
          const notes = (isQuote && r.data.default_quote_notes) || "";
          const days = isQuote
            ? defaultQuoteValidityDays(r.data.default_quote_validity_days)
            : null;
          setDefaultNotes(notes);
          // A customer picked meanwhile has set the currency already, and
          // anything typed meanwhile stays.
          prefill((f) => ({
            ...f,
            currency: f.customer_id ? f.currency : r.data.currency || "USD",
            prices_include_tax: pricesIncludeTax,
            notes: f.notes || notes,
            valid_until:
              f.valid_until || days === null
                ? f.valid_until
                : addDaysIso(f.issue_date || todayIso(), days),
          }));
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
    api
      .getQuote(id!)
      .then((r) => {
        if (!isHere()) return;
        const q = r.data;
        if (q.deleted_at || q.status !== "draft") {
          toast.error(
            q.deleted_at
              ? tRef.current("common.error_in_trash")
              : quoteWords(q.kind, tRef.current)("quote_form.not_editable"),
          );
          navigate(`/quotes/${id}`, { replace: true });
          return;
        }
        setKind(q.kind);
        const loaded = {
          customer_id: q.customer_id,
          issue_date: q.issue_date,
          valid_until: q.valid_until || "",
          quote_number: q.quote_number,
          service_date: q.service_date || "",
          service_period_start: q.service_period_start || "",
          service_period_end: q.service_period_end || "",
          notes: q.notes || "",
          currency: q.currency,
          locale: q.locale || "",
          template_id: q.template_id || "",
          discount_type: q.discount_type || "",
          discount_value: q.discount_value || 0,
          prices_include_tax: !!q.prices_include_tax,
          tags: q.tags || [],
          custom_fields: q.custom_fields ?? {},
        };
        setForm(loaded);
        setSavedNumber(q.quote_number);
        setServicePeriod(!!(q.service_period_start || q.service_period_end));
        // Lines are stored net; a tax-inclusive quote shows its gross prices.
        const lines = loadItems(editablePrices(q.items, !!q.prices_include_tax));
        savedRef.current = { form: loaded, items: lines };
        if (q.updated_at) {
          setLastSavedAt(serverTime(q.updated_at));
          setSaveStatus("saved");
        }
        setLoaded(true);
      })
      .catch((err: unknown) => {
        if (!isHere()) return;
        toast.error(formatApiError(err, tRef.current));
        navigate("/quotes/all", { replace: true });
      });
  }, [id, isEdit, isHere, startKind, navigate, setItems, loadItems, prefill]);

  // Details of the chosen customer: what the quote inherits from it.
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

  const buildPayload = useCallback(
    () => ({
      kind,
      customer_id: form.customer_id,
      issue_date: form.issue_date,
      valid_until: form.valid_until || null,
      quote_number: form.quote_number.trim() || undefined,
      service_date: form.service_date || null,
      service_period_start: form.service_period_start || null,
      service_period_end: form.service_period_end || null,
      notes: form.notes || null,
      currency: form.currency,
      locale: form.locale || null,
      template_id: form.template_id || null,
      discount_type: form.discount_type || null,
      discount_value: form.discount_value,
      prices_include_tax: form.prices_include_tax,
      tags: form.tags,
      custom_fields: form.custom_fields,
      items: items.map(({ _key, _productUnit, ...item }, i) => ({
        ...item,
        sort_order: i,
        product_id: item.product_id || null,
        tax_id: item.tax_id || null,
      })),
    }),
    [kind, form, items],
  );

  // The quote's id once it exists on the server.
  const savedIdRef = useRef<string | null>(isEdit ? (id ?? null) : null);
  useEffect(() => {
    if (isEdit && id) savedIdRef.current = id;
  }, [isEdit, id]);
  const createRef = useRef<Promise<SavedQuote> | null>(null);

  /**
   * Saves what is on screen: creates the draft the first time, then updates it.
   * A create already in flight is awaited, so autosave and a click can't make
   * two quotes. `switchUrl` moves a new draft to its edit URL.
   */
  const save = useCallback(
    async (switchUrl: boolean): Promise<SavedQuote> => {
      const payload = buildPayload();
      const sent = { form, items };
      if (!savedIdRef.current && createRef.current) await createRef.current.catch(() => null);
      // A number another quote has is shown on its field, not as a toast.
      const refused = (err: unknown) => {
        if (err instanceof ApiError && err.status === 409 && err.errors?.quote_number) {
          setNumberTaken(payload.quote_number ?? null);
          setMoreOpen(true);
        }
        throw err;
      };
      if (savedIdRef.current) {
        const savedId = savedIdRef.current;
        const r = await api.updateQuote(savedId, payload).catch(refused);
        savedRef.current = sent;
        setSavedNumber(r.data.quote_number);
        return { id: savedId, quote_number: r.data?.quote_number ?? "" };
      }
      const pending = api.createQuote(payload).then((r) => {
        const created: SavedQuote = { id: r.data.id, quote_number: r.data.quote_number };
        setSavedNumber(created.quote_number);
        savedIdRef.current = created.id;
        savedRef.current = sent;
        createdIdRef.current = created.id;
        setCreatedId(created.id);
        onCreated(created.id);
        markRowHighlight("quote", created.id);
        if (switchUrl && isHere()) {
          navigate(quoteFormPath(kind, created.id), { replace: true });
        }
        return created;
      });
      createRef.current = pending;
      try {
        return await pending.catch(refused);
      } finally {
        createRef.current = null;
      }
    },
    [buildPayload, isHere, navigate, onCreated, kind, form, items],
  );

  // Whether the autosave still has something to save.
  const unsavedRef = useRef(false);
  // Autosave, new and edited quotes alike: 1.5 s after the last change, once
  // the quote is valid. A new quote becomes a draft at that point. A number that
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
      // empty form from before the quote was there says nothing about that.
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
    isOwn: (to) => to.pathname === `/quotes/${savedIdRef.current}/edit`,
  });

  // The preview shows what is saved, so a change of a moment ago doesn't wait for its turn.
  const openPreview = () => {
    setPreviewOpen(true);
    if (unsavedRef.current) autosave();
  };

  const [previous, setPrevious] = usePreviousLines(kind, form.customer_id, savedIdRef);

  const handleCustomerChange = (customerId: string, picked?: CustomerOption | null) => {
    markTouched("customer_id");
    const cust = picked ?? customers.find((c: any) => c.id === customerId);
    setForm((f) => ({ ...f, customer_id: customerId, currency: cust?.currency || f.currency }));
    setChangingCustomer(false);
  };

  // "Add customer": detour to the customer-create page without losing work.
  // A quote without a draft yet snapshots its state; otherwise pending edits
  // are saved first (autosave is debounced, so a click could drop them).
  const handleAddCustomer = async (prefillName?: string) => {
    let returnTo = location.pathname + location.search;
    if (createRef.current) await createRef.current.catch(() => null);
    if (!savedIdRef.current) {
      saveInvoiceDraft(form, items, savedRef.current.form, undefined, kind);
      letGo();
    } else {
      returnTo = quoteFormPath(kind, savedIdRef.current);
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

  // Select the customer just created via "Add customer" once the refreshed
  // list contains it (when editing, after the quote has loaded).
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

  const presetDays = validityPreset(form.issue_date, form.valid_until);
  const isCustomValidity = validCustom || (!!form.valid_until && presetDays === undefined);
  const validityChoice = isCustomValidity
    ? CUSTOM
    : presetDays !== undefined
      ? String(presetDays)
      : NO_END;
  const validityChoices = [
    { value: NO_END, label: t("quote_form.no_end_date") },
    ...QUOTE_VALIDITY_DAYS.map((days) => ({
      value: String(days),
      label: t("quote_form.valid_days", { days }),
    })),
    { value: CUSTOM, label: t("invoice_form.pick_date") },
  ];

  const chooseValidity = (choice: string) => {
    markTouched("valid_until");
    if (choice === CUSTOM) {
      setValidCustom(true);
      return;
    }
    setValidCustom(false);
    setForm((f) => ({
      ...f,
      valid_until: choice === NO_END ? "" : addDaysIso(f.issue_date || todayIso(), Number(choice)),
    }));
  };

  const handleIssueDateChange = (issueDate: string) => {
    markTouched("issue_date");
    setForm((f) => {
      // A preset validity moves with the issue date; a picked date stays.
      const days = validCustom ? undefined : validityPreset(f.issue_date, f.valid_until);
      return {
        ...f,
        issue_date: issueDate,
        valid_until: days !== undefined && issueDate ? addDaysIso(issueDate, days) : f.valid_until,
      };
    });
  };

  /** Moves focus to the first field with an error, once it has rendered. */
  const focusFirstInvalid = () => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      }),
    );
  };

  /** Validates everything, for sending also the required fields, and points at the first problem. */
  const checkValid = (toSend = false): boolean => {
    setHasSubmitted(true);
    if (toSend) setHasTriedToSend(true);
    const errs = { ...validate(form, items), ...(toSend ? missing(form, items) : {}) };
    setErrors(errs);
    if (Object.keys(errs).length === 0) return true;
    if (errs.issue_date) setIssueDateOpen(true);
    if (errs.quote_number || errs.service_date) setMoreOpen(true);
    focusFirstInvalid();
    return false;
  };

  /** A failed save: a taken number is shown on its field, anything else as a toast. */
  const saveFailed = (err: unknown) => {
    if (err instanceof ApiError && err.status === 409 && err.errors?.quote_number) {
      focusFirstInvalid();
      return;
    }
    toast.error(formatApiError(err, t));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkValid()) return;
    setLoading(true);
    try {
      const saved = await save(false);
      toast.success(startedNew ? words("quotes.quote_created") : words("quotes.quote_updated"));
      navigate(`/quotes/${saved.id}`);
    } catch (err: unknown) {
      saveFailed(err);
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
      saveFailed(err);
    } finally {
      setLoading(false);
    }
  };

  // Deleted quotes can't be restored, so a saved draft is only discarded after a confirm.
  const handleDiscard = async () => {
    if (createRef.current) await createRef.current.catch(() => null);
    if (createdIdRef.current) setConfirmDiscard(true);
    else {
      letGo();
      navigate("/quotes/all");
    }
  };

  const discardDraft = async () => {
    const draftId = createdIdRef.current;
    if (!draftId) return;
    setLoading(true);
    try {
      await api.deleteQuote(draftId);
      toast.success(t("quote_form.draft_discarded"));
      letGo();
      navigate("/quotes/all");
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
      setConfirmDiscard(false);
    }
  };

  // Without them it would start in USD and with 0 % for every product.
  if (!restored && !(loaded && taxesRead)) return <RecordPending error={loadError} />;

  const totals = computeTotals(
    items,
    form.prices_include_tax,
    form.discount_type,
    form.discount_value,
  );
  const withAllOptions = items.some((item) => item.is_optional)
    ? computeTotals(
        items.map((item) => ({ ...item, is_selected: item.is_optional })),
        form.prices_include_tax,
        form.discount_type,
        form.discount_value,
      ).total
    : undefined;
  const money = (amount: number) => formatCurrency(amount, form.currency);

  const customerTemplate = templates.find((tp) => tp.id === customer?.default_template_id);
  const defaultTemplate = templates.find((tp) => !!tp.is_default);
  const customerChips = [
    customer?.currency,
    customer?.language ? localeName(customer.language) : null,
    customerTemplate?.name,
  ].filter((chip): chip is string => !!chip);

  const previewId = isEdit ? (id ?? null) : createdId;
  const itemsDone =
    Object.keys({
      ...lineErrors(items, t),
      ...fieldErrors(missingFields, customFields, {}, items, t),
    }).length === 0;
  const validityDone =
    !!form.issue_date && !errors.valid_until && !(validityChoice === CUSTOM && !form.valid_until);

  const moreSummary = (() => {
    const parts: string[] = [];
    if (form.quote_number.trim()) parts.push(form.quote_number.trim());
    const serviceDates = serviceDatesSummary(form, t);
    if (serviceDates) parts.push(serviceDates);
    if (form.currency.toUpperCase() !== baseCurrency.toUpperCase()) parts.push(form.currency);
    if (form.locale) parts.push(localeName(form.locale));
    const template = templates.find((tp) => tp.id === form.template_id);
    if (template) parts.push(template.name);
    if (form.tags.length > 0) parts.push(form.tags.join(", "));
    return parts.length > 0 ? parts.join(" · ") : words("quote_form.more_options_hint");
  })();

  // Empty, the field shows the number the quote has or will get.
  const shownNumber = savedNumber || nextNumber;
  const numberHint = form.quote_number.trim()
    ? undefined
    : savedNumber
      ? t("quote_form.number_hint_keep", { number: savedNumber })
      : t("quote_form.number_hint_next");

  const issueLabel =
    form.issue_date === todayIso()
      ? words("quote_form.issued_today")
      : words("quote_form.issued_on", { date: formatDate(form.issue_date) });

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
          {compact ? t("invoices.send") : words("quote_form.send_quote")}
        </Button>
      )}
    </>
  );

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="@container/page" noValidate>
      <FormToolbar
        title={startedNew ? words("quotes.new_quote") : words("quotes.edit_quote")}
        statusLabel={t("quotes.status_draft")}
        saveStatus={saveStatus}
        lastSavedAt={lastSavedAt}
        total={money(totals.total)}
        onPreview={openPreview}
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
          />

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
              kind={kind}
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
              withAllOptions={withAllOptions}
              onDiscountChange={(type, value) =>
                setForm((f) => ({ ...f, discount_type: type, discount_value: value }))
              }
            />
          </StepCard>

          {/* 3. Validity */}
          <StepCard
            step={3}
            done={validityDone}
            title={t("quote_form.step_validity")}
            titleId={validityTitleId}
          >
            <div className="space-y-2">
              <span id={validForId} className="block text-sm font-medium">
                {t("quote_form.valid_for")}
              </span>
              <ChoiceChips
                choices={validityChoices}
                value={validityChoice}
                onChange={chooseValidity}
                labelledBy={validForId}
              />
              {validityChoice === CUSTOM && (
                <FormField
                  label={t("quotes.valid_until")}
                  error={errors.valid_until}
                  className="max-w-[16rem] pt-1"
                >
                  <DatePicker
                    value={form.valid_until}
                    min={form.issue_date || undefined}
                    clearable
                    onChange={(day) => {
                      markTouched("valid_until");
                      setForm((f) => ({ ...f, valid_until: day }));
                    }}
                    aria-invalid={!!errors.valid_until}
                  />
                </FormField>
              )}
              <p className="text-xs text-muted-foreground">
                {form.valid_until ? (
                  <>
                    {t("quote_form.valid_until")}{" "}
                    <strong className="font-semibold text-foreground">
                      {formatDate(form.valid_until)}
                    </strong>
                  </>
                ) : (
                  words("quote_form.open_ended")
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
                      {words("quote_form.change_issue_date")}
                    </button>
                  </>
                )}
              </p>
              {validityChoice !== CUSTOM && errors.valid_until && (
                <p className="text-xs text-destructive">{errors.valid_until}</p>
              )}
              {issueDateOpen && (
                <FormField
                  label={t("quotes.issue_date")}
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
                ? t("quote_form.note_default_hint")
                : undefined
            }
          />

          <MoreOptionsSection open={moreOpen} onOpenChange={setMoreOpen} summary={moreSummary}>
            <FormField
              label={words("quotes.quote_number")}
              error={errors.quote_number}
              hint={numberHint}
            >
              <Input
                value={form.quote_number}
                placeholder={shownNumber || undefined}
                maxLength={50}
                autoComplete="off"
                onChange={(e) => {
                  markTouched("quote_number");
                  setForm((f) => ({ ...f, quote_number: e.target.value }));
                }}
              />
            </FormField>
            <ServiceDateField
              value={form}
              onChange={(dates) => setForm((f) => ({ ...f, ...dates }))}
              period={servicePeriod}
              onPeriodChange={setServicePeriod}
              error={errors.service_date}
              hint={t("quote_form.service_date_hint")}
              onTouch={() => markTouched("service_date")}
            />
            <FormField label={t("invoices.currency")}>
              <CurrencyCombobox
                value={form.currency}
                onChange={(currency) => setForm((f) => ({ ...f, currency }))}
              />
            </FormField>
            <FormField label={words("quote_form.language")}>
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
                    : t("invoice_form.template_default", { name: defaultTemplate?.name ?? "" })}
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
          </MoreOptionsSection>
        </div>

        {/* Live preview beside the form when there is room */}
        <aside
          aria-label={t("invoice_form.preview")}
          className="sticky top-[52px] hidden max-h-[calc(100vh-170px)] overflow-y-auto @min-[1080px]/page:block"
        >
          <h2 className="mb-2 text-sm font-semibold">{t("invoice_form.preview")}</h2>
          <InvoicePreviewPanel kind={kind} documentId={previewId} refreshKey={previewKey} />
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
          <InvoicePreviewPanel kind={kind} documentId={previewId} refreshKey={previewKey} />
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
          invoiceNumber={sendTarget.quote_number}
          onSuccess={() => navigate(`/quotes/${sendTarget.id}`)}
          type={kind}
        />
      )}

      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title={t("quote_form.discard_title")}
        description={words("quote_form.discard_description")}
        confirmLabel={t("invoice_form.discard")}
        variant="destructive"
        onConfirm={discardDraft}
        loading={loading}
      />
    </form>
  );
}
