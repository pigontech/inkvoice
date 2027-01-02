import { Check, Download, Mail, Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { ChoiceChips } from "@/components/invoice-form/ChoiceChips";
import { taxLabel, taxName } from "@/components/invoice-form/types";
import { CountrySlot, hasSlot, Slot } from "@/components/layout/slot-registry";
import { CardFeeCard } from "@/components/settings/CardFeeCard";
import { CustomFieldsCard } from "@/components/settings/CustomFieldsCard";
import { EinvoiceProfileNote } from "@/components/settings/EinvoiceProfileNote";
import { EmailTemplates } from "@/components/settings/EmailTemplates";
import { FrenchInvoicesCard } from "@/components/settings/FrenchInvoicesCard";
import { NumberPatternField } from "@/components/settings/NumberPatternField";
import { PaymentConfirmationsCard } from "@/components/settings/PaymentConfirmationsCard";
import { KeysBadge, SetupBlock } from "@/components/settings/PaymentSetup";
import { PrintedTextField } from "@/components/settings/PrintedTextField";
import { StatementScheduleCard } from "@/components/settings/StatementScheduleCard";
import { ApiTokensCard } from "@/components/shared/ApiTokensCard";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CountryCombobox } from "@/components/shared/CountryCombobox";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { DeviceSessionsCard } from "@/components/shared/DeviceSessionsCard";
import { ExchangeRateDialog } from "@/components/shared/ExchangeRateDialog";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { OutgoingWebhooksCard } from "@/components/shared/OutgoingWebhooksCard";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { PaymentTermsPicker } from "@/components/shared/PaymentTermsPicker";
import { ReminderRulesCard } from "@/components/shared/ReminderRulesCard";
import { SepaSetupNotice } from "@/components/shared/SepaSetupNotice";
import { TokenChips, type TokenTarget } from "@/components/shared/TokenChips";
import { UnsavedChangesBar } from "@/components/shared/UnsavedChangesBar";
import { UnsavedChangesPrompt } from "@/components/shared/UnsavedChangesPrompt";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useChooseLanguage } from "@/hooks/use-account-language";
import { required, useFormValidation } from "@/hooks/use-form-validation";
import { BUILT_IN_PALETTE, PALETTES, parsePalette, setInstallPalette } from "@/hooks/use-palette";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { createT, type Language, languages, useTranslation } from "@/i18n";
import { addressFromFields, bankFromFields, STATE_COUNTRIES } from "@/lib/company-details";
import { taxIdOf } from "@/lib/country-taxes";
import { formatNamedMonth, namesMonth } from "@/lib/date-format";
import { MAX_CC, parseAddressList } from "@/lib/email-list";
import { formatApiError } from "@/lib/format-api-error";
import { DISTANCE_UNITS } from "@/lib/mileage";
import { defaultQuoteValidityDays, QUOTE_VALIDITY_DAYS } from "@/lib/quote-validity";
import { REGION_PRESETS, regionOptions } from "@/lib/region-presets";
import { isOwner } from "@/lib/roles";
import { formatNumber } from "@/lib/utils";
import ProductSettings from "@/pages/ProductSettings";
import { getSettingsTabs } from "@/pages/settings-tab-registry";
import Templates from "@/pages/Templates";
import { useAuthStore } from "@/stores/auth.store";
import { useSettingsStore } from "@/stores/settings.store";
import { extractColors } from "@/utils/color-extractor";

function isLightColor(hex: string): boolean {
  const c = hex.replace("#", "");
  const r = parseInt(c.substring(0, 2), 16);
  const g = parseInt(c.substring(2, 4), 16);
  const b = parseInt(c.substring(4, 6), 16);
  return r * 0.299 + g * 0.587 + b * 0.114 > 160;
}

const BASE_SETTINGS_TABS = [
  "general",
  "business",
  "invoicing",
  "tax",
  "einvoicing",
  "email",
  "payments",
  "reminders",
  "products",
  "templates",
  "api",
  "data",
] as const;
type SettingsTab = string; // Validated dynamically via the tab registry + base set.

/** Backups, restore and wipe: the owners' tab. Admins see the rest. */
const OWNER_TABS = ["data"];

function isSettingsTab(
  value: string | undefined,
  extraTabs: string[] = [],
  owner = true,
): value is SettingsTab {
  if (!value) return false;
  if (!owner && OWNER_TABS.includes(value)) return false;
  return (BASE_SETTINGS_TABS as readonly string[]).includes(value) || extraTabs.includes(value);
}

/** The registered tabs this user sees: owners all of them, Admins those
 *  registered for Admins too. */
function registeredTabs(owner: boolean) {
  return getSettingsTabs().filter((spec) => owner || spec.forAdmins);
}

interface TaxFormState {
  name: string;
  rate: string;
  description: string;
  category_code: string;
  /** Your registration number for the tax, such as a GST or QST number. */
  vendor_tax_id: string;
  /** A tax with its own rate, or one that combines others (such as GST + QST). */
  kind: "single" | "combined";
  component_ids: string[];
}

type TaxCheckFields = Pick<TaxFormState, "name" | "rate" | "kind" | "component_ids">;

const emptyTaxForm: TaxFormState = {
  name: "",
  rate: "",
  description: "",
  category_code: "S",
  vendor_tax_id: "",
  kind: "single",
  component_ids: [],
};

/** A combined tax's rate: the sum of its taxes' rates, as the server works it out. */
function combinedTaxRate(components: { rate: number }[]): number {
  return Math.round(components.reduce((sum, c) => sum + c.rate, 0) * 1e6) / 1e6;
}

export default function Settings() {
  const { language, t } = useTranslation();
  const chooseLanguage = useChooseLanguage();
  const navigate = useNavigate();
  const location = useLocation();
  const { tab: tabParam } = useParams<{ tab: string }>();
  // Detect /settings/templates/* sub-routes (new, :id/edit)
  const isTemplateSubRoute = location.pathname.startsWith("/settings/templates/");
  // Detect /settings/plugins/:pluginId so the tab resolves to plugins.
  const isPluginSubRoute = location.pathname.startsWith("/settings/plugins/");
  const owner = useAuthStore((s) => isOwner(s.user));
  // Registered at bootstrap (before first render), so reading once is safe.
  const extraTabs = useMemo(() => registeredTabs(owner).map((t) => t.id), [owner]);
  const tab: SettingsTab = isTemplateSubRoute
    ? "templates"
    : isPluginSubRoute
      ? "plugins"
      : isSettingsTab(tabParam, extraTabs, owner)
        ? (tabParam as SettingsTab)
        : "general";
  const pricesTaxId = useId();
  const [settings, setSettings] = useState<Record<string, string>>({});
  const isDemo = settings.demo_mode === "true";
  // The settings as last loaded or saved: the save bar shows when they differ.
  const [saved, setSaved] = useState<Record<string, string>>({});
  // Picked here and not saved yet; null follows the language of the app.
  const [pendingLanguage, setPendingLanguage] = useState<Language | null>(null);
  const [loading, setLoading] = useState(false);
  const [reportingRateOpen, setReportingRateOpen] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [bccError, setBccError] = useState("");
  const [logoColors, setLogoColors] = useState<string[]>([]);
  const [taxDefs, setTaxDefs] = useState<any[]>([]);
  const [taxDialogOpen, setTaxDialogOpen] = useState(false);
  const [editingTax, setEditingTax] = useState<any | null>(null);
  const [taxForm, setTaxForm] = useState<TaxFormState>(emptyTaxForm);
  const { dirty: taxDirty, markSaved: markTaxSaved } = useDirty(taxForm);
  // A combined tax (such as GST + QST) has no rate of its own: it is the sum
  // of the taxes it combines.
  const taxCheck = useFormValidation<TaxCheckFields>({
    name: [required(t("validation.required", { field: t("settings.tax_name") }))],
    rate: [
      (value, form) =>
        form.kind === "single" ? required(t("settings.tax_rate_required"))(value) : undefined,
    ],
    component_ids: [
      (value, form) =>
        form.kind === "combined" && value.length < 2
          ? t("settings.tax_components_required")
          : undefined,
    ],
  });
  const taxCheckFields = (form: TaxFormState): TaxCheckFields => ({
    name: form.name.trim(),
    rate: form.rate,
    kind: form.kind,
    component_ids: form.component_ids,
  });
  const updateTaxForm = (next: TaxFormState, field?: keyof TaxCheckFields) => {
    setTaxForm(next);
    if (field) taxCheck.onChange(field, taxCheckFields(next));
  };
  const setTaxField = (
    field: "name" | "rate" | "description" | "category_code" | "vendor_tax_id",
    value: string,
  ) => {
    updateTaxForm(
      { ...taxForm, [field]: value },
      field === "name" || field === "rate" ? field : undefined,
    );
  };
  const toggleTaxComponent = (id: string, on: boolean) => {
    const ids = taxForm.component_ids.filter((c) => c !== id);
    updateTaxForm({ ...taxForm, component_ids: on ? [...ids, id] : ids }, "component_ids");
  };
  const [deletingTaxId, setDeletingTaxId] = useState<string | null>(null);
  const [taxLoading, setTaxLoading] = useState(false);
  const taxKindId = useId();
  // A combined tax is made of taxes with a rate of their own (above 0, which
  // would add nothing).
  const componentChoices = taxDefs.filter(
    (td) =>
      !(td.components?.length > 1) &&
      td.id !== editingTax?.id &&
      (td.rate > 0 || taxForm.component_ids.includes(td.id)),
  );
  const chosenComponents = taxForm.component_ids
    .map((id) => componentChoices.find((td) => td.id === id))
    .filter((td) => !!td);
  const taxIsComponent =
    !!editingTax &&
    taxDefs.some((td) => td.components?.some((c: { id: string }) => c.id === editingTax.id));

  useEffect(() => {
    api.getSettings().then((r) => {
      setSettings(r.data);
      setSaved(r.data);
    });
    api.listTaxDefinitions().then((r) => setTaxDefs(r.data));
  }, []);

  const extractLogoColors = useCallback((logoUrl: string) => {
    if (!logoUrl) {
      setLogoColors([]);
      return;
    }
    extractColors(logoUrl, 5)
      .then(setLogoColors)
      .catch(() => setLogoColors([]));
  }, []);

  useEffect(() => {
    extractLogoColors(settings.company_logo || "");
  }, [settings.company_logo, extractLogoColors]);

  useEffect(() => {
    if (
      tabParam &&
      !isSettingsTab(tabParam, extraTabs, owner) &&
      !isTemplateSubRoute &&
      !isPluginSubRoute
    ) {
      navigate("/settings/general", { replace: true });
    }
  }, [tabParam, navigate, isTemplateSubRoute, isPluginSubRoute, extraTabs, owner]);

  // Until it is saved, reports are still in the currency from before.
  const reportsIn = (from: Record<string, string>) => from.base_currency || from.currency || "USD";

  /** `reportingRate` answers the question that a new reporting currency brings up. */
  const handleSave = async (reportingRate?: number) => {
    const email = settings.company_email || "";
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailError(t("users.email_invalid"));
      return;
    }
    setEmailError("");
    setLoading(true);
    try {
      // "Next number" goes along only when changed here: sent back as loaded,
      // it could hold a sequence another document has taken since.
      const payload = { ...settings };
      for (const key of [
        "invoice_number_next",
        "quote_number_next",
        "proforma_number_next",
        "credit_note_number_next",
      ]) {
        if ((payload[key] ?? "") === (saved[key] ?? "")) delete payload[key];
      }
      if (reportingRate) payload.base_currency_rate = String(reportingRate);
      const res = await api.updateSettings(payload);
      setSettings(res.data);
      setSaved(res.data);
      // The default tax is a mark on the rates, which the table shows.
      if ((res.data.default_tax_id ?? "") !== (saved.default_tax_id ?? "")) {
        api.listTaxDefinitions().then((r) => setTaxDefs(r.data));
      }
      // Show a new install-wide theme right away instead of on the next load.
      setInstallPalette(res.data.default_palette);
      await useSettingsStore.getState().fetchSettings();
      if (pendingLanguage) {
        await chooseLanguage(pendingLanguage);
        setPendingLanguage(null);
      }
      // `t` still speaks the language from before.
      toast.success(createT(pendingLanguage ?? language)("settings.settings_saved"));
    } catch (err: unknown) {
      if (reportingRate) throw err;
      if (err instanceof ApiError && err.code === "BASE_CURRENCY_RATE_MISSING") {
        setReportingRateOpen(true);
        return;
      }
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  const dirty =
    (pendingLanguage !== null && pendingLanguage !== language) ||
    Object.keys({ ...saved, ...settings }).some(
      (key) => (settings[key] ?? "") !== (saved[key] ?? ""),
    );

  const handleDiscard = () => {
    setSettings(saved);
    setPendingLanguage(null);
    setEmailError("");
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await api.uploadLogo(file);
      // The upload is stored right away, so it is not an unsaved change.
      setSettings((s) => ({ ...s, company_logo: res.data.logo }));
      setSaved((s) => ({ ...s, company_logo: res.data.logo }));
      toast.success(t("settings.logo_uploaded"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleWatermarkUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await api.uploadWatermark(file);
      setSettings((s) => ({
        ...s,
        watermark_image: res.data.watermark,
        watermark_enabled: s.watermark_enabled || "true",
      }));
      setSaved((s) => ({ ...s, watermark_image: res.data.watermark }));
      toast.success(t("settings.watermark_uploaded"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setSettings({ ...settings, [key]: e.target.value });

  // Fields that take tokens from a chip row: the number patterns.
  const invoicePatternRef = useRef<HTMLInputElement>(null);
  const quotePatternRef = useRef<HTMLInputElement>(null);
  const proformaPatternRef = useRef<HTMLInputElement>(null);
  const creditPatternRef = useRef<HTMLInputElement>(null);
  const tokenTarget = (key: string, ref: TokenTarget["ref"]): TokenTarget => ({
    ref,
    value: settings[key] || "",
    onChange: (value) => setSettings((s) => ({ ...s, [key]: value })),
  });
  const patternTokens = [
    { token: "{YYYY}", description: t("settings.token_year") },
    { token: "{YY}", description: t("settings.token_short_year") },
    { token: "{MM}", description: t("settings.token_month") },
    { token: "{DD}", description: t("settings.token_day") },
    { token: "{SEQ4}", description: t("settings.token_seq4") },
    { token: "{SEQ}", description: t("settings.token_seq") },
    { token: "{RAND4}", description: t("settings.token_rand4") },
    { token: "{CUSTOMER}", description: t("settings.token_customer") },
  ];
  const stripeConfigured = settings.stripe_configured === "true";
  const paypalConfigured = settings.paypal_configured === "true";
  // An overlay that fills the settings-payments slot holds the gateway keys
  // itself, so the notes about environment variables don't apply there.
  const overlayPayments = hasSlot("settings-payments");
  // Where payment providers send their webhooks: the public address if set.
  const webhookBase = (settings.public_url || window.location.origin).replace(/\/+$/, "");
  // The one-click periods, plus a stored period they don't include.
  const storedValidity = defaultQuoteValidityDays(settings.default_quote_validity_days);
  const quoteValidityChoices: number[] =
    storedValidity === null || (QUOTE_VALIDITY_DAYS as readonly number[]).includes(storedValidity)
      ? [...QUOTE_VALIDITY_DAYS]
      : [...QUOTE_VALIDITY_DAYS, storedValidity].sort((a, b) => a - b);

  const regions = useMemo(
    () => regionOptions(language, settings.locale),
    [language, settings.locale],
  );

  // A state or province only where addresses carry one, or where one is set.
  const showState =
    STATE_COUNTRIES.has((settings.company_country || "").toUpperCase()) || !!settings.company_state;

  const taxId = taxIdOf((settings.company_country || "").toUpperCase());

  const [demoBusy, setDemoBusy] = useState<"sample" | "reset" | null>(null);
  const [demoResetConfirmOpen, setDemoResetConfirmOpen] = useState(false);

  const handleSeedSampleData = async () => {
    setDemoBusy("sample");
    try {
      const res = await api.seedSampleData();
      toast.success(
        t("settings.sample_data_loaded", {
          customers: String(res.data.customers),
          products: String(res.data.products),
          invoices: String(res.data.invoices),
        }),
      );
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setDemoBusy(null);
    }
  };

  const handleResetDemo = async () => {
    setDemoBusy("reset");
    setDemoResetConfirmOpen(false);
    try {
      await api.resetDemoData();
      toast.success(t("settings.demo_data_reset"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setDemoBusy(null);
    }
  };

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [wipeConfirmOpen, setWipeConfirmOpen] = useState(false);
  const [wipeConfirmText, setWipeConfirmText] = useState("");
  const [wipeBusy, setWipeBusy] = useState(false);

  const handleRestore = async () => {
    if (!restoreFile) return;
    setRestoreConfirmOpen(false);
    setRestoreBusy(true);
    try {
      // The file as the body itself: the server writes it to disk as it
      // arrives, where a form would be held in memory whole.
      const res = await fetch(api.restoreUrl(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${api.getAuthToken() ?? ""}`,
          "Content-Type": "application/octet-stream",
        },
        credentials: "include",
        body: restoreFile,
      });
      // A proxy in front with a lower limit answers with a page of its own.
      if (res.status === 413) {
        toast.error(t("settings.restore_too_large"));
        return;
      }
      const body = (await res.json()) as { success: boolean; error?: string };
      if (!res.ok || !body.success) {
        toast.error(body.error || t("settings.restore_error"));
        return;
      }
      toast.success(t("settings.restore_success"));
      // Hard reload — backend has reopened the DB on a different file.
      setTimeout(() => window.location.reload(), 800);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setRestoreBusy(false);
      setRestoreFile(null);
    }
  };

  const handleWipe = async () => {
    if (wipeConfirmText !== "DELETE") return;
    setWipeBusy(true);
    setWipeConfirmOpen(false);
    try {
      const res = await fetch(api.wipeUrl(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${api.getAuthToken() ?? ""}`,
        },
        credentials: "include",
        body: JSON.stringify({ confirm: "DELETE" }),
      });
      const body = (await res.json()) as { success: boolean; error?: string };
      if (!res.ok || !body.success) {
        toast.error(body.error || t("settings.wipe_error"));
        return;
      }
      toast.success(t("settings.wipe_success"));
      setTimeout(() => window.location.reload(), 800);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setWipeBusy(false);
      setWipeConfirmText("");
    }
  };

  const openAddTax = () => {
    setEditingTax(null);
    const initial = emptyTaxForm;
    setTaxForm(initial);
    markTaxSaved(initial);
    taxCheck.clearErrors();
    setTaxDialogOpen(true);
  };

  const openEditTax = (tax: any) => {
    setEditingTax(tax);
    const components: { id: string }[] = tax.components ?? [];
    const initial: TaxFormState = {
      name: tax.name,
      rate: String(tax.rate),
      description: tax.description || "",
      // "AA" was an old preset value; EN 16931 has no such category.
      category_code: !tax.category_code || tax.category_code === "AA" ? "S" : tax.category_code,
      vendor_tax_id: tax.vendor_tax_id || "",
      kind: components.length > 1 ? "combined" : "single",
      component_ids: components.map((c) => c.id),
    };
    setTaxForm(initial);
    markTaxSaved(initial);
    taxCheck.clearErrors();
    setTaxDialogOpen(true);
  };

  const handleSaveTax = async () => {
    if (!taxCheck.validateAll(taxCheckFields(taxForm))) return;
    setTaxLoading(true);
    try {
      const combined = taxForm.kind === "combined";
      const payload = {
        name: taxForm.name.trim(),
        // A combined tax's rate is the sum of its taxes, worked out by the server.
        rate: combined ? undefined : parseFloat(taxForm.rate) || 0,
        // [] turns a combined tax back into one with its own rate.
        component_ids: combined ? taxForm.component_ids : [],
        description: taxForm.description || undefined,
        // Always sent: the API stores "S" when it is missing.
        category_code: taxForm.category_code,
        // A combined tax prints the numbers of its taxes, so it keeps none.
        vendor_tax_id: combined ? "" : taxForm.vendor_tax_id.trim(),
      };
      if (editingTax) {
        await api.updateTaxDefinition(editingTax.id, payload);
        toast.success(t("settings.tax_updated"));
      } else {
        await api.createTaxDefinition(payload);
        toast.success(t("settings.tax_created"));
      }
      const r = await api.listTaxDefinitions();
      setTaxDefs(r.data);
      setTaxDialogOpen(false);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setTaxLoading(false);
    }
  };

  const handleDeleteTax = async () => {
    if (!deletingTaxId) return;
    setTaxLoading(true);
    try {
      await api.deleteTaxDefinition(deletingTaxId);
      toast.success(t("settings.tax_deleted"));
      // A deleted default leaves none, also when it was only picked.
      const gone = (s: Record<string, string>) =>
        s.default_tax_id === deletingTaxId ? { ...s, default_tax_id: "" } : s;
      setSettings(gone);
      setSaved(gone);
      const r = await api.listTaxDefinitions();
      setTaxDefs(r.data);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setTaxLoading(false);
      setDeletingTaxId(null);
    }
  };

  return (
    <div className="flex min-h-full flex-col gap-6">
      <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
        {t("settings.title")}
      </h1>

      {/* The margin keeps the last row clear of the feedback button, which moves up above the bar. */}
      <Tabs
        value={tab}
        onValueChange={(v) => navigate(`/settings/${v}`)}
        className={dirty ? "md:mb-12" : undefined}
      >
        {/* One row at every width: tabs that don't fit go into a "More" menu. */}
        <OverflowTabsList
          value={tab}
          onValueChange={(v) => navigate(`/settings/${v}`)}
          moreLabel={t("common.more")}
          tabs={[
            { value: "general", label: t("settings.tab_general") },
            { value: "business", label: t("settings.tab_business") },
            { value: "invoicing", label: t("settings.tab_invoicing") },
            { value: "tax", label: t("settings.tab_tax") },
            { value: "einvoicing", label: t("settings.tab_einvoicing") },
            { value: "email", label: t("settings.tab_email") },
            { value: "payments", label: t("settings.tab_payments") },
            { value: "reminders", label: t("settings.tab_reminders") },
            { value: "products", label: t("settings.tab_products") },
            { value: "templates", label: t("settings.tab_templates") },
            { value: "api", label: t("settings.tab_api") },
            ...(owner ? [{ value: "data", label: t("settings.tab_data") }] : []),
            ...registeredTabs(owner)
              .filter((tab) => !(tab.hidden?.() ?? false))
              .map((tab) => ({ value: tab.id, label: t(tab.label) })),
          ]}
        />

        <TabsContent value="general" className="max-w-3xl">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.preferences")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={t("settings.language")} hint={t("settings.language_hint")}>
                <NativeSelect
                  value={pendingLanguage ?? language}
                  onChange={(e) => setPendingLanguage(e.target.value as Language)}
                >
                  {(Object.entries(languages) as [Language, string][]).map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField
                label={t("settings.default_theme")}
                hint={t("settings.default_theme_hint")}
              >
                <NativeSelect
                  value={parsePalette(settings.default_palette) ?? BUILT_IN_PALETTE}
                  onChange={(e) => setSettings({ ...settings, default_palette: e.target.value })}
                >
                  {PALETTES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {t(p.labelKey)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.region_section")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={t("settings.locale")} hint={t("settings.locale_hint")}>
                <NativeSelect
                  value={settings.locale || "en-US"}
                  onChange={(e) => {
                    const preset = REGION_PRESETS[e.target.value];
                    setSettings({
                      ...settings,
                      locale: e.target.value,
                      ...(preset?.date ? { date_format: preset.date } : {}),
                      ...(preset?.number ? { number_format: preset.number } : {}),
                    });
                  }}
                >
                  {regions.map((region) => (
                    <option key={region.code} value={region.code}>
                      {region.name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField
                  label={t("settings.date_format")}
                  hint={
                    namesMonth(settings.date_format || "")
                      ? t("settings.date_format_hint", {
                          example: formatNamedMonth(
                            new Date(2026, 11, 31),
                            settings.date_format || "",
                            // English is written as the format says, so it shows another language.
                            language === "en" ? "de" : language,
                          ),
                        })
                      : undefined
                  }
                >
                  <NativeSelect
                    value={settings.date_format || "YYYY-MM-DD"}
                    onChange={(e) => setSettings({ ...settings, date_format: e.target.value })}
                  >
                    <option value="YYYY-MM-DD">YYYY-MM-DD (2026-12-31)</option>
                    <option value="DD.MM.YYYY">DD.MM.YYYY (31.12.2026)</option>
                    <option value="DD/MM/YYYY">DD/MM/YYYY (31/12/2026)</option>
                    <option value="DD-MM-YYYY">DD-MM-YYYY (31-12-2026)</option>
                    <option value="MM/DD/YYYY">MM/DD/YYYY (12/31/2026)</option>
                    <option value="MMM D, YYYY">MMM D, YYYY (Dec 31, 2026)</option>
                    <option value="D MMM YYYY">D MMM YYYY (31 Dec 2026)</option>
                    <option value="MMMM D, YYYY">MMMM D, YYYY (December 31, 2026)</option>
                    <option value="D MMMM YYYY">D MMMM YYYY (31 December 2026)</option>
                  </NativeSelect>
                </FormField>
                <FormField label={t("settings.number_format")}>
                  <NativeSelect
                    value={settings.number_format || "1,000.00"}
                    onChange={(e) => setSettings({ ...settings, number_format: e.target.value })}
                  >
                    <option value="1,000.00">1,000.00</option>
                    <option value="1.000,00">1.000,00</option>
                    <option value="1 000,00">1 000,00</option>
                  </NativeSelect>
                </FormField>
              </div>
              <FormField
                label={t("settings.fiscal_year_start")}
                hint={t("settings.fiscal_year_start_hint")}
              >
                <NativeSelect
                  value={settings.fiscal_year_start_month || "1"}
                  onChange={(e) =>
                    setSettings({ ...settings, fiscal_year_start_month: e.target.value })
                  }
                >
                  {Array.from({ length: 12 }, (_, i) => {
                    const monthName = new Intl.DateTimeFormat(language, {
                      month: "long",
                    }).format(new Date(2000, i, 1));
                    return (
                      <option key={i + 1} value={String(i + 1)}>
                        {monthName}
                      </option>
                    );
                  })}
                </NativeSelect>
              </FormField>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.currencies_section")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label={t("settings.currency")} hint={t("settings.currency_hint")}>
                  <CurrencyCombobox
                    value={settings.currency || "USD"}
                    onChange={(code) => setSettings({ ...settings, currency: code })}
                  />
                </FormField>
                <FormField
                  label={t("settings.base_currency")}
                  hint={t("settings.base_currency_hint")}
                >
                  <CurrencyCombobox
                    value={settings.base_currency || settings.currency || "USD"}
                    onChange={(code) => setSettings({ ...settings, base_currency: code })}
                  />
                </FormField>
              </div>
              <FormField
                label={t("settings.auto_fetch_rates")}
                hint={t("settings.auto_fetch_rates_hint")}
                group
              >
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={settings.exchange_rate_auto_fetch === "true"}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        exchange_rate_auto_fetch: checked ? "true" : "false",
                      })
                    }
                  />
                  <span className="text-sm text-muted-foreground">
                    {t("settings.auto_fetch_rates_label")}
                  </span>
                </label>
              </FormField>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.mileage")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="grid grid-cols-2 gap-4">
                <FormField label={t("settings.mileage_rate")}>
                  <MoneyInput
                    currency={settings.currency}
                    value={settings.mileage_rate || ""}
                    min={0}
                    maxDecimals={4}
                    onEmpty={() => setSettings({ ...settings, mileage_rate: "" })}
                    onValueChange={(v) => setSettings({ ...settings, mileage_rate: String(v) })}
                  />
                </FormField>
                <FormField label={t("settings.mileage_unit")}>
                  <NativeSelect
                    value={settings.mileage_unit || "km"}
                    onChange={(e) => setSettings({ ...settings, mileage_unit: e.target.value })}
                  >
                    {DISTANCE_UNITS.map((unit) => (
                      <option key={unit} value={unit}>
                        {unit}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
              </div>
              <p className="text-xs text-muted-foreground">{t("settings.mileage_hint")}</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="einvoicing" className="max-w-3xl">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.einvoice_section")}</CardTitle>
            </CardHeader>
            <CardContent>
              <FormField
                label={t("settings.einvoice_enabled_label")}
                hint={t("settings.einvoice_enabled_hint")}
                group
              >
                <label className="flex items-center gap-2 h-9">
                  <Checkbox
                    checked={settings.einvoice_enabled === "true"}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        einvoice_enabled: checked ? "true" : "false",
                      })
                    }
                  />
                  <span className="text-sm text-muted-foreground">
                    {t("settings.einvoice_enabled_checkbox")}
                  </span>
                </label>
              </FormField>
              {settings.einvoice_enabled === "true" && (
                <div className="space-y-4 mt-2">
                  <EinvoiceProfileNote
                    settings={settings}
                    onOpenBusiness={() => navigate("/settings/business")}
                  />
                  <FormField
                    label={t("settings.einvoice_format_label")}
                    hint={t("settings.einvoice_format_hint")}
                  >
                    <NativeSelect
                      value={settings.einvoice_format || "zugferd"}
                      onChange={(e) =>
                        setSettings({ ...settings, einvoice_format: e.target.value })
                      }
                    >
                      <option value="zugferd">{t("settings.einvoice_format_zugferd")}</option>
                      <option value="xrechnung">{t("settings.einvoice_format_xrechnung")}</option>
                    </NativeSelect>
                  </FormField>
                  {/* A rule of German law. In France it only shows to be switched off. */}
                  {(settings.company_country?.toUpperCase() !== "FR" ||
                    settings.einvoice_kleinunternehmer === "true") && (
                    <FormField label={t("settings.einvoice_kleinunternehmer_label")} group>
                      <label className="flex items-center gap-2 h-9">
                        <Checkbox
                          checked={settings.einvoice_kleinunternehmer === "true"}
                          onCheckedChange={(checked) =>
                            setSettings({
                              ...settings,
                              einvoice_kleinunternehmer: checked ? "true" : "false",
                            })
                          }
                        />
                        <span className="text-sm text-muted-foreground">
                          {t("settings.einvoice_kleinunternehmer_checkbox")}
                        </span>
                      </label>
                    </FormField>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
          {settings.company_country?.toUpperCase() === "FR" && (
            <FrenchInvoicesCard
              settings={settings}
              onChange={(values) => setSettings({ ...settings, ...values })}
            />
          )}
        </TabsContent>

        {/* Backups, restore and wipe stay with owners. */}
        {owner && (
          <TabsContent value="data" className="max-w-3xl">
            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="text-sm">{t("settings.data_backup")}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground mb-4">
                  {t("settings.backup_description")}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => window.open(api.backupUrl(), "_blank")}>
                    <Download className="h-4 w-4 mr-2" /> {t("settings.download_backup_json")}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => window.open(api.sqliteBackupUrl(), "_blank")}
                  >
                    <Download className="h-4 w-4 mr-2" /> {t("settings.download_backup_sqlite")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground mt-3">
                  {t("settings.backup_format_hint")}
                </p>
              </CardContent>
            </Card>

            {/* A deployment can disable restore and wipe, and a demo takes no files; the backend then refuses them. */}
            {settings.destructive_db_ops !== "false" && !isDemo && (
              <Card className="mt-4">
                <CardHeader>
                  <CardTitle className="text-sm">{t("settings.restore_section")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground mb-4">
                    {t("settings.restore_description")}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="restore-file-input"
                      type="file"
                      accept=".db,application/octet-stream"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        setRestoreFile(f);
                        if (f) setRestoreConfirmOpen(true);
                        e.target.value = "";
                      }}
                    />
                    <Button
                      variant="outline"
                      disabled={restoreBusy}
                      onClick={() => document.getElementById("restore-file-input")?.click()}
                    >
                      <Upload className="h-4 w-4 mr-2" /> {t("settings.restore_button")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="text-sm">{t("settings.demo_section")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <p className="text-sm text-muted-foreground mb-2">
                    {t("settings.sample_data_description")}
                  </p>
                  <Button
                    variant="outline"
                    onClick={handleSeedSampleData}
                    disabled={demoBusy !== null}
                  >
                    {demoBusy === "sample"
                      ? t("settings.sample_data_loading")
                      : t("settings.load_sample_data")}
                  </Button>
                </div>
                {isDemo && (
                  <div className="pt-4 border-t">
                    <p className="text-sm text-muted-foreground mb-2">
                      {t("settings.demo_reset_description")}
                    </p>
                    <Button
                      variant="destructive"
                      onClick={() => setDemoResetConfirmOpen(true)}
                      disabled={demoBusy !== null}
                    >
                      {t("settings.reset_demo")}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {settings.destructive_db_ops !== "false" && (
              <Card className="mt-4 border-destructive/50">
                <CardHeader>
                  <CardTitle className="text-sm">{t("settings.wipe_section")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground mb-4">
                    {t("settings.wipe_description")}
                  </p>
                  <Button
                    variant="destructive"
                    disabled={wipeBusy}
                    onClick={() => setWipeConfirmOpen(true)}
                  >
                    <Trash2 className="h-4 w-4 mr-2" /> {t("settings.wipe_button")}
                  </Button>
                </CardContent>
              </Card>
            )}

            <ConfirmDialog
              open={demoResetConfirmOpen}
              onOpenChange={setDemoResetConfirmOpen}
              title={t("settings.demo_reset_confirm_title")}
              description={t("settings.demo_reset_confirm_body")}
              variant="destructive"
              confirmLabel={t("settings.reset_demo")}
              onConfirm={handleResetDemo}
              loading={demoBusy === "reset"}
            />

            <ConfirmDialog
              open={restoreConfirmOpen}
              onOpenChange={(o) => {
                setRestoreConfirmOpen(o);
                if (!o) setRestoreFile(null);
              }}
              title={t("settings.restore_confirm_title")}
              description={t("settings.restore_confirm_body")}
              variant="destructive"
              confirmLabel={t("settings.restore_cta")}
              onConfirm={handleRestore}
              loading={restoreBusy}
            />

            <Dialog
              open={wipeConfirmOpen}
              onOpenChange={(o) => {
                setWipeConfirmOpen(o);
                if (!o) setWipeConfirmText("");
              }}
            >
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>{t("settings.wipe_confirm_title")}</DialogTitle>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">{t("settings.wipe_confirm_body")}</p>
                <FormField label={t("settings.wipe_confirm_text")}>
                  <Input
                    autoFocus
                    value={wipeConfirmText}
                    onChange={(e) => setWipeConfirmText(e.target.value)}
                    placeholder="DELETE"
                  />
                </FormField>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setWipeConfirmOpen(false)}>
                    {t("common.cancel")}
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={wipeConfirmText !== "DELETE" || wipeBusy}
                    onClick={handleWipe}
                  >
                    {t("settings.wipe_cta")}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </TabsContent>
        )}

        <TabsContent value="business" className="max-w-3xl">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.company_info")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={t("settings.company_name")}>
                <Input value={settings.company_name || ""} onChange={set("company_name")} />
              </FormField>
              <div className="grid grid-cols-2 gap-4">
                <FormField label={t("settings.email")} error={emailError}>
                  <Input
                    type="email"
                    value={settings.company_email || ""}
                    onChange={(e) => {
                      setSettings({ ...settings, company_email: e.target.value });
                      setEmailError("");
                    }}
                    onBlur={() => {
                      const v = settings.company_email || "";
                      if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))
                        setEmailError(t("users.email_invalid"));
                      else setEmailError("");
                    }}
                    aria-invalid={!!emailError}
                  />
                </FormField>
                <FormField label={t("settings.phone")}>
                  <Input
                    type="tel"
                    value={settings.company_phone || ""}
                    onChange={set("company_phone")}
                  />
                </FormField>
              </div>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.address")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={t("settings.street")}>
                <Input
                  value={settings.company_street || ""}
                  onChange={set("company_street")}
                  autoComplete="address-line1"
                />
              </FormField>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <FormField label={t("settings.postal_code")}>
                  <Input
                    value={settings.company_postal_code || ""}
                    onChange={set("company_postal_code")}
                    autoComplete="postal-code"
                  />
                </FormField>
                <FormField label={t("settings.city")} className="sm:col-span-2">
                  <Input
                    value={settings.company_city || ""}
                    onChange={set("company_city")}
                    autoComplete="address-level2"
                  />
                </FormField>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label={t("settings.country")}>
                  <CountryCombobox
                    value={settings.company_country || ""}
                    onChange={(code) => setSettings({ ...settings, company_country: code })}
                    placeholder={t("settings.select_country")}
                  />
                </FormField>
                {showState && (
                  <FormField label={t("settings.state")}>
                    <Input
                      value={settings.company_state || ""}
                      onChange={set("company_state")}
                      autoComplete="address-level1"
                    />
                  </FormField>
                )}
              </div>
              <CountrySlot country={settings.company_country || ""} />
              <PrintedTextField
                toggleLabel={t("settings.custom_address_toggle")}
                label={t("settings.custom_address")}
                hint={t("settings.custom_address_hint")}
                value={settings.company_address || ""}
                onChange={(text) => setSettings({ ...settings, company_address: text })}
                placeholder={addressFromFields(settings, language)}
                open={!!saved.company_address}
              />
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.tax_registration")}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField
                  label={t("settings.vat_id")}
                  hint={
                    taxId
                      ? t("settings.onboarding_example", { example: taxId.example })
                      : t("settings.vat_id_hint")
                  }
                >
                  <Input
                    value={settings.company_tax_id || ""}
                    onChange={set("company_tax_id")}
                    autoCapitalize="characters"
                  />
                </FormField>
                <FormField label={t("settings.tax_number")} hint={t("settings.tax_number_hint")}>
                  <Input
                    value={settings.company_tax_number || ""}
                    onChange={set("company_tax_number")}
                  />
                </FormField>
              </div>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.bank_account")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField
                  label={t("settings.account_holder")}
                  hint={t("settings.account_holder_hint")}
                >
                  <Input
                    value={settings.company_account_holder || ""}
                    onChange={set("company_account_holder")}
                    placeholder={settings.company_name || ""}
                  />
                </FormField>
                <FormField label={t("settings.bank_name")}>
                  <Input
                    value={settings.company_bank_name || ""}
                    onChange={set("company_bank_name")}
                  />
                </FormField>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label={t("settings.iban")} hint={t("settings.iban_hint")}>
                  <Input
                    value={settings.company_iban || ""}
                    onChange={set("company_iban")}
                    autoCapitalize="characters"
                  />
                </FormField>
                <FormField label={t("settings.bic")}>
                  <Input
                    value={settings.company_bic || ""}
                    onChange={set("company_bic")}
                    autoCapitalize="characters"
                  />
                </FormField>
              </div>
              <PrintedTextField
                toggleLabel={t("settings.custom_bank_toggle")}
                label={t("settings.bank_details")}
                hint={t("settings.bank_details_hint")}
                value={settings.company_bank_details || ""}
                onChange={(text) => setSettings({ ...settings, company_bank_details: text })}
                placeholder={bankFromFields(settings, t("settings.account_holder"))}
                open={!!saved.company_bank_details}
              />
              <FormField label={t("settings.epc_qr_code")} group>
                <label className="inline-flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={settings.pdf_epc_qr_enabled === "true"}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        pdf_epc_qr_enabled: checked ? "true" : "false",
                      })
                    }
                    disabled={!settings.company_iban}
                  />
                  {t("settings.epc_qr_code_enabled")}
                </label>
                <p className="text-xs text-muted-foreground mt-1">
                  {t("settings.epc_qr_code_hint")}
                </p>
              </FormField>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.branding")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={t("settings.logo")} group>
                <div className="flex items-center gap-4 mt-1">
                  {settings.company_logo && (
                    <div className="relative">
                      <img
                        src={settings.company_logo}
                        alt={t("settings.logo")}
                        loading="lazy"
                        className="h-16 w-auto border rounded-lg"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="absolute -top-2 -right-2 h-6 w-6"
                        aria-label={t("a11y.remove_logo")}
                        onClick={() => setSettings({ ...settings, company_logo: "" })}
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                  {isDemo ? (
                    <p className="text-sm text-muted-foreground">
                      {t("common.error_demo_uploads")}
                    </p>
                  ) : (
                    <label className="cursor-pointer">
                      <input
                        type="file"
                        accept="image/*"
                        className="peer sr-only"
                        onChange={handleLogoUpload}
                      />
                      <div className="flex items-center gap-2 px-4 py-2 border rounded-lg text-sm hover:bg-accent transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background">
                        <Upload className="h-4 w-4" /> {t("settings.upload_logo")}
                      </div>
                    </label>
                  )}
                </div>
                {logoColors.length > 0 && (
                  <div className="mt-3">
                    <p className="text-xs text-muted-foreground mb-1.5">
                      {t("settings.suggested_colors")}
                    </p>
                    <div className="flex gap-2">
                      {logoColors.map((color) => {
                        const isSelected = settings.accent_color === color;
                        return (
                          <button
                            key={color}
                            type="button"
                            className="relative h-8 w-8 rounded-full border-2 transition-all hover:scale-110 focus:outline-none focus:ring-2 focus:ring-offset-2"
                            style={{
                              backgroundColor: color,
                              borderColor: isSelected ? color : "transparent",
                            }}
                            title={color}
                            onClick={() => {
                              setSettings({ ...settings, accent_color: color });
                            }}
                          >
                            {isSelected && (
                              <Check
                                className="absolute inset-0 m-auto h-4 w-4"
                                style={{ color: isLightColor(color) ? "#000" : "#fff" }}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </FormField>
              <FormField label={t("settings.watermark")} hint={t("settings.watermark_hint")} group>
                <div className="flex items-center gap-4 mt-1">
                  {settings.watermark_image && (
                    <div className="relative">
                      <img
                        src={settings.watermark_image}
                        alt=""
                        loading="lazy"
                        className="h-16 w-auto border rounded-lg bg-muted"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="absolute -top-2 -right-2 h-6 w-6"
                        aria-label={t("a11y.remove_watermark")}
                        onClick={() => setSettings({ ...settings, watermark_image: "" })}
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                  {isDemo ? (
                    <p className="text-sm text-muted-foreground">
                      {t("common.error_demo_uploads")}
                    </p>
                  ) : (
                    <label className="cursor-pointer">
                      <input
                        type="file"
                        accept="image/*"
                        className="peer sr-only"
                        onChange={handleWatermarkUpload}
                      />
                      <div className="flex items-center gap-2 px-4 py-2 border rounded-lg text-sm hover:bg-accent transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background">
                        <Upload className="h-4 w-4" /> {t("settings.upload_watermark")}
                      </div>
                    </label>
                  )}
                </div>
                {settings.watermark_image && (
                  <label className="mt-3 inline-flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={settings.watermark_enabled === "true"}
                      onCheckedChange={(checked) =>
                        setSettings({
                          ...settings,
                          watermark_enabled: checked ? "true" : "false",
                        })
                      }
                    />
                    {t("settings.watermark_enabled")}
                  </label>
                )}
              </FormField>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.online_invoices")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={t("settings.public_url")} hint={t("settings.public_url_hint")}>
                <Input
                  value={settings.public_url || ""}
                  onChange={set("public_url")}
                  placeholder="https://invoices.example.com"
                  type="url"
                />
              </FormField>

              <FormField label={t("settings.pdf_qr_code")} group>
                <label className="inline-flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={settings.pdf_qr_code_enabled === "true"}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        pdf_qr_code_enabled: checked ? "true" : "false",
                      })
                    }
                    disabled={!settings.public_url}
                  />
                  {t("settings.pdf_qr_code_enabled")}
                </label>
                <p className="text-xs text-muted-foreground mt-1">
                  {t("settings.pdf_qr_code_hint")}
                </p>
              </FormField>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="invoicing" className="max-w-3xl">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.number_patterns")}</CardTitle>
              <CardDescription>{t("settings.next_number_description")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {(
                [
                  [
                    "invoice",
                    "settings.invoice_number_pattern",
                    "INV-{YYYY}-{SEQ4}",
                    invoicePatternRef,
                  ],
                  ["quote", "settings.quote_number_pattern", "QT-{YYYY}-{SEQ4}", quotePatternRef],
                  [
                    "proforma",
                    "settings.proforma_number_pattern",
                    "PRO-{YYYY}-{SEQ4}",
                    proformaPatternRef,
                  ],
                  [
                    "credit_note",
                    "settings.credit_note_number_pattern",
                    "CN-{YYYY}-{SEQ4}",
                    creditPatternRef,
                  ],
                ] as const
              ).map(([kind, labelKey, placeholder, ref]) => (
                <NumberPatternField
                  key={kind}
                  kind={kind}
                  label={t(labelKey)}
                  placeholder={placeholder}
                  pattern={settings[`${kind}_number_pattern`] || ""}
                  onPatternChange={(value) =>
                    setSettings((s) => ({ ...s, [`${kind}_number_pattern`]: value }))
                  }
                  patternRef={ref}
                  next={settings[`${kind}_number_next`] ?? ""}
                  savedNext={saved[`${kind}_number_next`] ?? ""}
                  onNextChange={(value) =>
                    setSettings((s) => ({ ...s, [`${kind}_number_next`]: value }))
                  }
                />
              ))}
              <FormField label={t("settings.pattern_tokens")} hint={t("common.tokens_hint")} group>
                <TokenChips
                  tokens={patternTokens}
                  targets={[
                    tokenTarget("invoice_number_pattern", invoicePatternRef),
                    tokenTarget("quote_number_pattern", quotePatternRef),
                    tokenTarget("proforma_number_pattern", proformaPatternRef),
                    tokenTarget("credit_note_number_pattern", creditPatternRef),
                  ]}
                />
              </FormField>
            </CardContent>
          </Card>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">{t("settings.invoice_defaults")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <FormField label={t("settings.default_payment_terms")}>
                  <PaymentTermsPicker
                    value={settings.default_payment_terms || ""}
                    onChange={(value) => setSettings({ ...settings, default_payment_terms: value })}
                  />
                </FormField>
                <FormField label={t("settings.default_notes")}>
                  <Textarea
                    value={settings.default_notes || ""}
                    onChange={set("default_notes")}
                    rows={3}
                  />
                </FormField>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm">{t("settings.quote_defaults")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <FormField label={t("quote_form.valid_for")}>
                  <NativeSelect
                    value={settings.default_quote_validity_days || ""}
                    onChange={(e) =>
                      setSettings({ ...settings, default_quote_validity_days: e.target.value })
                    }
                  >
                    <option value="">{t("quote_form.no_end_date")}</option>
                    {quoteValidityChoices.map((days) => (
                      <option key={days} value={String(days)}>
                        {t("quote_form.valid_days", { days })}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <FormField label={t("settings.default_notes")}>
                  <Textarea
                    value={settings.default_quote_notes || ""}
                    onChange={set("default_quote_notes")}
                    rows={3}
                  />
                </FormField>
              </CardContent>
            </Card>
          </div>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.markdown")}</CardTitle>
            </CardHeader>
            <CardContent>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={settings.markdown_enabled === "true"}
                  onCheckedChange={(checked) =>
                    setSettings({ ...settings, markdown_enabled: checked ? "true" : "false" })
                  }
                />
                {t("settings.markdown_enabled")}
              </label>
              <p className="mt-1 text-xs text-muted-foreground">{t("settings.markdown_hint")}</p>
            </CardContent>
          </Card>

          <CustomFieldsCard />
        </TabsContent>

        <TabsContent value="tax" className="max-w-3xl">
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.tax_settings")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormField label={t("settings.tax_label")} hint={t("settings.tax_label_hint")}>
                  <Input
                    value={settings.tax_label || ""}
                    onChange={set("tax_label")}
                    placeholder={t("settings.tax_label_placeholder")}
                  />
                </FormField>
                <FormField label={t("settings.default_tax")} hint={t("settings.default_tax_hint")}>
                  <NativeSelect
                    value={settings.default_tax_id || ""}
                    onChange={(e) => setSettings({ ...settings, default_tax_id: e.target.value })}
                  >
                    <option value="">{t("common.none")}</option>
                    {taxDefs.map((td) => (
                      <option key={td.id} value={td.id}>
                        {taxLabel(td)}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
              </div>
              <div className="flex items-start gap-3">
                <Switch
                  id={pricesTaxId}
                  checked={settings.prices_include_tax === "true"}
                  onCheckedChange={(checked) =>
                    setSettings({ ...settings, prices_include_tax: checked ? "true" : "false" })
                  }
                  aria-describedby={`${pricesTaxId}-hint`}
                  className="mt-0.5"
                />
                <div className="space-y-0.5">
                  <Label htmlFor={pricesTaxId}>{t("settings.prices_include_tax")}</Label>
                  <p id={`${pricesTaxId}-hint`} className="text-xs text-muted-foreground">
                    {t("settings.prices_include_tax_hint")}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">{t("settings.tax_definitions")}</CardTitle>
                <Button variant="outline" size="sm" onClick={openAddTax}>
                  <Plus className="h-4 w-4 mr-1" /> {t("settings.add_tax")}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {taxDefs.length === 0 ? (
                <p className="text-center text-sm text-muted-foreground py-6">
                  {t("settings.no_tax_definitions")}
                </p>
              ) : (
                <div className="border rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/50">
                        <th className="text-left px-4 py-2 font-medium">
                          {t("settings.tax_name")}
                        </th>
                        <th className="text-left px-4 py-2 font-medium">
                          {t("settings.tax_rate")}
                        </th>
                        <th className="text-left px-4 py-2 font-medium">
                          {t("settings.tax_description")}
                        </th>
                        <th className="relative text-right px-4 py-2 font-medium">
                          <span className="sr-only">{t("common.actions")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {taxDefs.map((td) => (
                        <tr key={td.id} className="border-b last:border-b-0">
                          <td className="px-4 py-2">
                            <span className="inline-flex flex-wrap items-center gap-1.5">
                              {taxName(td.name)}
                              {!!td.is_default && (
                                <Badge className="border-brand-tint bg-brand-soft text-foreground">
                                  {t("settings.tax_default_badge")}
                                </Badge>
                              )}
                            </span>
                          </td>
                          <td className="px-4 py-2">
                            {formatNumber(td.rate)}%
                            {td.components?.length > 1 && (
                              <span className="block text-xs text-muted-foreground">
                                {td.components
                                  .map(
                                    (c: { name: string; rate: number }) =>
                                      `${c.name} ${formatNumber(c.rate)}%`,
                                  )
                                  .join(" + ")}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-muted-foreground">
                            {/* The row of a new installation says the same in English. */}
                            {(td.name !== "No Tax" && td.description) || "—"}
                          </td>
                          <td className="px-4 py-2 text-right">
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                onClick={() => openEditTax(td)}
                                aria-label={t("common.edit")}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                onClick={() => setDeletingTaxId(td.id)}
                                aria-label={t("common.delete")}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <FormDialog
            open={taxDialogOpen}
            onOpenChange={setTaxDialogOpen}
            dirty={taxDirty && !taxLoading}
          >
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>
                  {editingTax ? t("settings.edit_tax") : t("settings.add_tax")}
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <FormField
                  label={t("settings.tax_name")}
                  error={taxCheck.getError("name")}
                  required
                >
                  <Input
                    value={taxForm.name}
                    onChange={(e) => setTaxField("name", e.target.value)}
                    placeholder={t("settings.tax_label_placeholder")}
                  />
                </FormField>
                {/* A tax that is part of a combined tax can't combine others. */}
                {!taxIsComponent && (
                  <div className="space-y-1.5">
                    <Label id={taxKindId}>{t("settings.tax_kind")}</Label>
                    <div>
                      <ChoiceChips
                        labelledBy={taxKindId}
                        value={taxForm.kind}
                        onChange={(kind) =>
                          updateTaxForm(
                            { ...taxForm, kind: kind as TaxFormState["kind"] },
                            "component_ids",
                          )
                        }
                        choices={[
                          { value: "single", label: t("settings.tax_kind_single") },
                          { value: "combined", label: t("settings.tax_kind_combined") },
                        ]}
                      />
                    </div>
                  </div>
                )}
                {taxForm.kind === "single" ? (
                  <FormField
                    label={t("settings.tax_rate")}
                    error={taxCheck.getError("rate")}
                    required
                  >
                    <NumberInput
                      value={taxForm.rate}
                      min={0}
                      max={100}
                      maxDecimals={3}
                      onValueChange={(v) => setTaxField("rate", String(v))}
                      onEmpty={() => setTaxField("rate", "")}
                    />
                  </FormField>
                ) : (
                  <FormField
                    label={t("settings.tax_components")}
                    hint={t("settings.tax_components_hint")}
                    error={taxCheck.getError("component_ids")}
                    required
                    group
                  >
                    {componentChoices.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        {t("settings.tax_no_single_taxes")}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {componentChoices.map((td) => (
                          <label key={td.id} className="flex items-center gap-2 text-sm">
                            <Checkbox
                              checked={taxForm.component_ids.includes(td.id)}
                              onCheckedChange={(checked) => toggleTaxComponent(td.id, !!checked)}
                            />
                            {taxLabel(td)}
                          </label>
                        ))}
                        {chosenComponents.length > 1 && (
                          <p className="text-sm font-medium">
                            {t("settings.tax_combined_rate", {
                              rate: `${combinedTaxRate(chosenComponents)}%`,
                            })}
                          </p>
                        )}
                      </div>
                    )}
                  </FormField>
                )}
                {taxForm.kind === "single" && (
                  <FormField
                    label={t("settings.tax_registration_number")}
                    hint={t("settings.tax_registration_number_hint")}
                  >
                    <Input
                      value={taxForm.vendor_tax_id}
                      maxLength={100}
                      onChange={(e) => setTaxField("vendor_tax_id", e.target.value)}
                    />
                  </FormField>
                )}
                <FormField label={t("settings.tax_description")}>
                  <Input
                    value={taxForm.description}
                    onChange={(e) => setTaxField("description", e.target.value)}
                  />
                </FormField>
                {settings.einvoice_enabled === "true" && taxForm.kind === "combined" && (
                  <p className="text-xs text-muted-foreground">
                    {t("settings.tax_combined_einvoice_hint")}
                  </p>
                )}
                {/* Each tax of a combined tax keeps its own category. */}
                {settings.einvoice_enabled === "true" && taxForm.kind === "single" && (
                  <FormField
                    label={t("settings.tax_category")}
                    hint={t("settings.tax_category_hint")}
                  >
                    <NativeSelect
                      value={taxForm.category_code}
                      onChange={(e) => setTaxField("category_code", e.target.value)}
                    >
                      {(["S", "Z", "E", "AE", "K", "G", "O"] as const).map((code) => (
                        <option key={code} value={code}>
                          {t(`settings.tax_category_${code.toLowerCase()}` as never)}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                )}
              </div>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setTaxDialogOpen(false)}
                  disabled={taxLoading}
                >
                  {t("common.cancel")}
                </Button>
                <Button onClick={handleSaveTax} disabled={taxLoading}>
                  {taxLoading ? t("common.saving") : t("common.save")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </FormDialog>

          <ConfirmDialog
            open={!!deletingTaxId}
            onOpenChange={(open) => {
              if (!open) setDeletingTaxId(null);
            }}
            title={t("settings.delete_tax_title")}
            description={t("settings.confirm_delete_tax")}
            variant="destructive"
            confirmLabel={t("common.delete")}
            onConfirm={handleDeleteTax}
            loading={taxLoading}
          />
        </TabsContent>

        <TabsContent value="email" className="max-w-3xl">
          {/* Overlay-provided mail server setup. It owns the SMTP status and the
              test email, so the environment-variable hint and the test control
              below only show without it. */}
          <Slot name="settings-email" />
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2">
                <Mail className="h-4 w-4" /> {t("settings.email_config")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {!hasSlot("settings-email") && (
                <>
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">{t("settings.smtp_status")}</span>
                    {settings.email_configured === "true" ? (
                      <span className="text-success font-medium">
                        {t("settings.smtp_configured")}
                      </span>
                    ) : (
                      <span className="text-warning font-medium">
                        {t("settings.smtp_not_configured")}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{t("settings.smtp_info")}</p>
                </>
              )}
              <FormField label={t("settings.from_name")} hint={t("settings.from_name_hint")}>
                <Input
                  value={settings.email_from_name || ""}
                  onChange={set("email_from_name")}
                  placeholder={t("settings.from_name_placeholder")}
                />
              </FormField>
              <FormField label={t("settings.reply_to")}>
                <Input
                  type="email"
                  value={settings.email_reply_to || ""}
                  onChange={set("email_reply_to")}
                  placeholder="reply@example.com"
                />
              </FormField>
              <FormField label={t("settings.bcc")} hint={t("settings.bcc_hint")} error={bccError}>
                <Input
                  type="email"
                  multiple
                  value={settings.email_bcc || ""}
                  onChange={(e) => {
                    setSettings({ ...settings, email_bcc: e.target.value });
                    setBccError("");
                  }}
                  onBlur={() => {
                    const list = parseAddressList(settings.email_bcc || "");
                    if (!list) setBccError(t("send_dialog.bcc_invalid"));
                    else if (list.length > MAX_CC)
                      setBccError(t("send_dialog.bcc_too_many", { count: MAX_CC }));
                  }}
                  placeholder="archive@example.com, books@example.com"
                />
              </FormField>
              <FormField label={t("settings.email_footer")}>
                <Textarea
                  value={settings.email_footer_text || ""}
                  onChange={set("email_footer_text")}
                  rows={2}
                  placeholder={t("settings.email_footer_placeholder")}
                />
              </FormField>
              <div className="pt-2 border-t">
                <EmailTemplates
                  settings={settings}
                  onChange={(key, value) => setSettings((s) => ({ ...s, [key]: value }))}
                />
              </div>
              {settings.email_configured === "true" && !hasSlot("settings-email") && (
                <div className="pt-2 border-t">
                  <p className="text-sm font-medium mb-2">{t("settings.test_connection")}</p>
                  <div className="flex gap-2">
                    <Input
                      type="email"
                      placeholder="test@example.com"
                      id="test-email-input"
                      className="max-w-xs"
                    />
                    <Button
                      variant="outline"
                      onClick={async () => {
                        const input = document.getElementById(
                          "test-email-input",
                        ) as HTMLInputElement;
                        if (!input?.value) return;
                        try {
                          await api.testEmail(input.value);
                          toast.success(t("settings.test_email_sent"));
                        } catch (err: unknown) {
                          toast.error(formatApiError(err, t));
                        }
                      }}
                    >
                      {t("settings.send_test")}
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.notifications_title")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={settings.notify_on_invoice_view === "true"}
                  onCheckedChange={(checked) =>
                    setSettings({
                      ...settings,
                      notify_on_invoice_view: checked ? "true" : "false",
                    })
                  }
                />
                {t("settings.notify_on_invoice_view")}
              </label>
              <p className="text-xs text-muted-foreground">
                {t("settings.notify_on_invoice_view_hint")}
              </p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={settings.notify_on_quote_answer !== "false"}
                  onCheckedChange={(checked) =>
                    setSettings({
                      ...settings,
                      notify_on_quote_answer: checked ? "true" : "false",
                    })
                  }
                />
                {t("settings.notify_on_quote_answer")}
              </label>
              <p className="text-xs text-muted-foreground">
                {t("settings.notify_on_quote_answer_hint")}
              </p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={settings.notify_on_customer_message !== "false"}
                  onCheckedChange={(checked) =>
                    setSettings({
                      ...settings,
                      notify_on_customer_message: checked ? "true" : "false",
                    })
                  }
                />
                {t("settings.notify_on_customer_message")}
              </label>
              <p className="text-xs text-muted-foreground">
                {t("settings.notify_on_customer_message_hint")}
              </p>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="payments" className="max-w-3xl">
          {/* Overlay-provided payment integrations (e.g. platform Connect). */}
          <Slot name="settings-payments" />
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.stripe_title")}</CardTitle>
              {!overlayPayments && (
                <CardAction>
                  <KeysBadge configured={stripeConfigured} />
                </CardAction>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              {!overlayPayments && (
                <p className="text-sm text-muted-foreground">{t("settings.stripe_info")}</p>
              )}
              <label className="flex items-center gap-2 text-sm has-disabled:opacity-60">
                <Checkbox
                  checked={settings.stripe_enabled === "true"}
                  // Without keys it can only be switched off.
                  disabled={!stripeConfigured && settings.stripe_enabled !== "true"}
                  onCheckedChange={(checked) =>
                    setSettings({
                      ...settings,
                      stripe_enabled: checked ? "true" : "false",
                    })
                  }
                />
                {t("settings.stripe_enable")}
              </label>
              <label className="flex items-start gap-2 text-sm has-disabled:opacity-60">
                <Checkbox
                  checked={settings.stripe_sepa_enabled === "true"}
                  disabled={!stripeConfigured && settings.stripe_sepa_enabled !== "true"}
                  onCheckedChange={(checked) =>
                    setSettings({
                      ...settings,
                      stripe_sepa_enabled: checked ? "true" : "false",
                    })
                  }
                  className="mt-0.5"
                />
                <span>
                  <span className="block">{t("settings.stripe_sepa_enable")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("settings.stripe_sepa_hint")}
                  </span>
                </span>
              </label>
              <SepaSetupNotice enabled={settings.stripe_sepa_enabled === "true"} />
              <SetupBlock
                open={!stripeConfigured}
                envVars={
                  overlayPayments
                    ? undefined
                    : ["STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET"]
                }
                webhookUrl={overlayPayments ? undefined : `${webhookBase}/api/v1/webhooks/stripe`}
                events={[
                  "checkout.session.completed",
                  "checkout.session.async_payment_succeeded",
                  "checkout.session.async_payment_failed",
                  "payment_intent.succeeded",
                  "payment_intent.payment_failed",
                ]}
                docsHref={
                  overlayPayments ? undefined : "https://docs.inkvoice.app/features/payments#stripe"
                }
              />
            </CardContent>
          </Card>
          {!overlayPayments && (
            <CardFeeCard
              settings={settings}
              saved={saved}
              onChange={(values) => setSettings((s) => ({ ...s, ...values }))}
            />
          )}
          {/* Without its own keys an overlay can't take PayPal, so the card would be a dead switch. */}
          {(!overlayPayments || paypalConfigured) && (
            <Card className="mt-4">
              <CardHeader>
                <CardTitle className="text-sm">{t("settings.paypal_title")}</CardTitle>
                <CardAction>
                  <KeysBadge configured={paypalConfigured} />
                </CardAction>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">{t("settings.paypal_info")}</p>
                <label className="flex items-center gap-2 text-sm has-disabled:opacity-60">
                  <Checkbox
                    checked={settings.paypal_enabled === "true"}
                    disabled={!paypalConfigured && settings.paypal_enabled !== "true"}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        paypal_enabled: checked ? "true" : "false",
                      })
                    }
                  />
                  {t("settings.paypal_enable")}
                </label>
                <SetupBlock
                  open={!paypalConfigured}
                  envVars={["PAYPAL_CLIENT_ID", "PAYPAL_SECRET", "PAYPAL_WEBHOOK_ID", "PAYPAL_ENV"]}
                  webhookUrl={`${webhookBase}/api/v1/webhooks/paypal`}
                  events={["CHECKOUT.ORDER.APPROVED"]}
                  docsHref="https://docs.inkvoice.app/features/payments#paypal"
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>
        <TabsContent value="reminders" className="max-w-3xl">
          <ReminderRulesCard
            formats={{
              currency: settings.currency,
              number_format: settings.number_format,
              date_format: settings.date_format,
            }}
          />

          <StatementScheduleCard
            settings={settings}
            saved={saved}
            onChange={(values) => setSettings({ ...settings, ...values })}
          />

          <PaymentConfirmationsCard
            settings={settings}
            onChange={(values) => setSettings({ ...settings, ...values })}
          />

          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-sm">{t("settings.late_fees")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={settings.late_fee_enabled === "true"}
                  onCheckedChange={(checked) =>
                    setSettings({
                      ...settings,
                      late_fee_enabled: checked ? "true" : "false",
                    })
                  }
                />
                {t("settings.enable_late_fees")}
              </label>
              {settings.late_fee_enabled === "true" && (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <FormField label={t("settings.fee_type")}>
                      <NativeSelect
                        value={settings.late_fee_type || "percentage"}
                        onChange={(e) =>
                          setSettings({ ...settings, late_fee_type: e.target.value })
                        }
                      >
                        <option value="percentage">{t("settings.fee_type_percentage")}</option>
                        <option value="fixed">{t("settings.fee_type_fixed")}</option>
                      </NativeSelect>
                    </FormField>
                    <FormField label={t("settings.fee_value")}>
                      <NumberInput
                        value={settings.late_fee_value || ""}
                        min={0}
                        decimals={2}
                        onValueChange={(v) =>
                          setSettings({ ...settings, late_fee_value: String(v) })
                        }
                      />
                    </FormField>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <FormField label={t("settings.grace_period")}>
                      <NumberInput
                        value={settings.late_fee_grace_days || ""}
                        min={0}
                        integer
                        onValueChange={(v) =>
                          setSettings({ ...settings, late_fee_grace_days: String(v) })
                        }
                      />
                    </FormField>
                    <FormField label={t("settings.fee_frequency")}>
                      <NativeSelect
                        value={settings.late_fee_frequency || "once"}
                        onChange={(e) =>
                          setSettings({ ...settings, late_fee_frequency: e.target.value })
                        }
                      >
                        <option value="once">{t("settings.fee_once")}</option>
                        <option value="monthly">{t("settings.fee_monthly")}</option>
                      </NativeSelect>
                    </FormField>
                  </div>
                  <p className="text-xs text-muted-foreground">{t("settings.late_fees_hint")}</p>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="products">
          <div className="mt-4">
            <ProductSettings />
          </div>
        </TabsContent>
        <TabsContent value="templates">
          <div className="mt-4">
            <Templates />
          </div>
        </TabsContent>
        <TabsContent value="api" className="max-w-3xl">
          <ApiTokensCard />
          <OutgoingWebhooksCard />
          <DeviceSessionsCard />
        </TabsContent>

        {registeredTabs(owner)
          .filter((spec) => !(spec.hidden?.() ?? false))
          .map((spec) => (
            <TabsContent key={spec.id} value={spec.id} className="space-y-4">
              {spec.content}
            </TabsContent>
          ))}
      </Tabs>

      <UnsavedChangesBar
        className="mt-auto"
        show={dirty}
        saving={loading}
        onDiscard={handleDiscard}
        onSave={() => handleSave()}
      />
      <ExchangeRateDialog
        open={reportingRateOpen}
        onOpenChange={setReportingRateOpen}
        title={t("settings.base_currency_change_title", { currency: reportsIn(settings) })}
        description={t("settings.base_currency_change_hint", { from: reportsIn(saved) })}
        currency={reportsIn(saved)}
        baseCurrency={reportsIn(settings)}
        rate={0}
        changing
        onSave={handleSave}
      />
      {/* The tabs share one set of fields, so moving between them keeps the changes. */}
      <UnsavedChangesPrompt
        when={dirty && !loading}
        allow={(to) => to.pathname === "/settings" || to.pathname.startsWith("/settings/")}
      />
    </div>
  );
}
