import { Banknote, Clock, Copy, FileText, Loader2, SearchCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import {
  NextInvoiceNumberField,
  useNextInvoiceNumber,
} from "@/components/customers/NextInvoiceNumberField";
import { DisputedBadge, invoiceStatusKey } from "@/components/invoices/InvoiceStatus";
import { usePageTrail } from "@/components/layout/page-trail";
import { CountryCombobox } from "@/components/shared/CountryCombobox";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { CustomFieldInputs } from "@/components/shared/CustomFieldInputs";
import { FormField } from "@/components/shared/FormField";
import { FormPage } from "@/components/shared/FormPage";
import { RecipientsField } from "@/components/shared/RecipientsField";
import { SchemeSelect } from "@/components/shared/SchemeSelect";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { TagInput } from "@/components/shared/TagInput";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { isEmail, maxLength, required, useFormValidation } from "@/hooks/use-form-validation";
import { usePlural } from "@/hooks/use-plural";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { type FieldValues, formFields, invalidFields, missingFields } from "@/lib/custom-fields";
import { MAX_EXTRA_EMAILS, parseAddressList, pickedAddresses } from "@/lib/email-list";
import { formatApiError } from "@/lib/format-api-error";
import { markRowHighlight } from "@/lib/highlight-row";
import { findScheme, schemeOptions, takeApart } from "@/lib/peppol-schemes";
import { pushRecentlyViewed } from "@/lib/recently-viewed";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface Props {
  onSave: () => void;
}

export default function CustomerForm({ onSave }: Props) {
  const { t, language } = useTranslation();
  const plural = usePlural();
  const einvoiceEnabled = useSettingsStore((s) => s.settings.einvoice_enabled === "true");
  const peppolEnabled = useSettingsStore((s) => s.settings.peppol_enabled === "true");
  const franceEnabled = useSettingsStore((s) => s.settings.france_enabled === "true");
  const companyCountry = useSettingsStore((s) => s.settings.company_country || "");
  // Revenue and outstanding are summed across currencies in the base currency.
  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  // Set when arriving via "Add customer" from another page (e.g. the invoice
  // form): pre-fill the name and return to the caller on cancel/save.
  const navState = location.state as { returnTo?: string; prefillName?: string } | null;
  const isEdit = !!id && id !== "new";
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<{
    invoice_count: number;
    credit_note_count: number;
    total_revenue: number;
    outstanding: number;
    last_invoice_date: string | null;
  } | null>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [templates, setTemplates] = useState<{ id: string; name: string }[]>([]);
  const [portal, setPortal] = useState<{ enabled: boolean; token: string | null }>({
    enabled: false,
    token: null,
  });
  const [portalBusy, setPortalBusy] = useState(false);
  const [peppolChecking, setPeppolChecking] = useState(false);
  const [peppolResult, setPeppolResult] = useState<{
    ok: "reachable" | "unreachable" | "conflict" | "error";
    detail: string;
  } | null>(null);
  const [checkingFrance, setCheckingFrance] = useState(false);
  const [franceReachable, setFranceReachable] = useState<boolean | null>(null);
  const [franceResult, setFranceResult] = useState<string | null>(null);
  async function checkFrance() {
    if (!form.siren) return;
    setCheckingFrance(true);
    setFranceResult(null);
    try {
      const res = await api.franceLookup(form.siren, isEdit ? id : undefined);
      if (res.success) {
        setFranceReachable(res.data.exists);
        setFranceResult(
          res.data.exists ? t("customers.france_reachable") : t("customers.france_unreachable"),
        );
      } else {
        setFranceResult(t("customers.france_check_error"));
      }
    } catch (err) {
      setFranceResult(formatApiError(err, t));
    } finally {
      setCheckingFrance(false);
    }
  }
  const [form, setForm] = useState({
    name: navState?.prefillName ?? "",
    contact_person: "",
    email: "",
    extra_emails: "",
    phone: "",
    address_line1: "",
    address_line2: "",
    city: "",
    state: "",
    postal_code: "",
    country: "",
    tax_id: "",
    tax_number: "",
    einvoice_format: "",
    leitweg_id: "",
    einvoice_receiver_id: "",
    einvoice_receiver_scheme: "",
    siren: "",
    siret: "",
    france_reachable: 0,
    notes: "",
    language: "",
    default_template_id: "",
    currency: "",
    statement_auto: true,
    statement_to: "",
    // The sequence typed for the next invoice; null leaves it as it is.
    invoice_number_next: null as string | null,
    tags: [] as string[],
    custom_fields: {} as FieldValues,
  });
  const nextNumber = useNextInvoiceNumber(form.name, form.invoice_number_next);

  const { dirty, markSaved } = useDirty(form);

  const customFields = useCustomFields();
  const ownFields = formFields(customFields, "customer", form.custom_fields);
  const fieldErrors = {
    ...invalidFields(customFields, "customer", form.custom_fields, t),
    ...missingFields(customFields, "customer", form.custom_fields, t),
  };
  // Shown from the first try to save on.
  const [showFieldErrors, setShowFieldErrors] = useState(false);

  // A country's own e-invoice fields show for customers in that country, or
  // the business's country while the customer has none. A field that holds a
  // value always shows, so nothing that goes into an e-invoice is hidden.
  const national = (form.country || companyCountry).toUpperCase();
  const receiverSchemes = useMemo(
    () => schemeOptions(national, language, t, { authorities: true }),
    [national, language, t],
  );
  const showGerman = national === "DE" || !!form.tax_number || !!form.leitweg_id;
  const showFrench = national === "FR" || !!form.siren || !!form.siret;

  const { validateAll, onBlur, onChange, getError } = useFormValidation({
    name: [
      required(t("validation.required", { field: t("customers.name") })),
      maxLength(t("validation.max_length", { field: t("customers.name"), max: "255" }), 255),
    ],
    contact_person: [
      maxLength(
        t("validation.max_length", { field: t("customers.contact_person"), max: "255" }),
        255,
      ),
    ],
    email: [isEmail(t("validation.invalid_email", { field: t("customers.email") }))],
    extra_emails: [
      (value: string) => {
        const list = parseAddressList(value);
        if (!list) return t("send_dialog.cc_invalid");
        if (list.length > MAX_EXTRA_EMAILS) {
          return t("send_dialog.cc_too_many", { count: MAX_EXTRA_EMAILS });
        }
      },
    ],
    phone: [maxLength(t("validation.max_length", { field: t("customers.phone"), max: "50" }), 50)],
    country: [],
    notes: [
      maxLength(t("validation.max_length", { field: t("invoices.notes"), max: "2000" }), 2000),
    ],
  });

  useEffect(() => {
    api.listTemplates().then((r) => setTemplates(r.data));
    api.listTags().then((r) => setTagSuggestions(r.data.map((t) => t.name)));
  }, []);

  useEffect(() => {
    if (isEdit) {
      api.getCustomer(id).then((r) => {
        const d = r.data;
        const loaded = {
          name: d.name || "",
          contact_person: d.contact_person || "",
          email: d.email || "",
          extra_emails: d.extra_emails || "",
          phone: d.phone || "",
          address_line1: d.address_line1 || "",
          address_line2: d.address_line2 || "",
          city: d.city || "",
          state: d.state || "",
          postal_code: d.postal_code || "",
          country: d.country || "",
          tax_id: d.tax_id || "",
          tax_number: d.tax_number || "",
          einvoice_format: d.einvoice_format || "",
          leitweg_id: d.leitweg_id || "",
          einvoice_receiver_id: d.einvoice_receiver_id || "",
          // Older entries can have the scheme's name, such as DE:VAT.
          einvoice_receiver_scheme:
            findScheme(d.einvoice_receiver_scheme || "")?.code ??
            (d.einvoice_receiver_scheme || ""),
          siren: d.siren || "",
          siret: d.siret || "",
          france_reachable: d.france_reachable ?? 0,
          notes: d.notes || "",
          language: d.language || "",
          default_template_id: d.default_template_id || "",
          currency: d.currency || "",
          statement_auto: d.statement_auto !== 0,
          statement_to: d.statement_to || "",
          invoice_number_next: null,
          tags: d.tags || [],
          custom_fields: d.custom_fields ?? {},
        };
        setForm(loaded);
        markSaved(loaded);
        setFranceReachable(d.france_reachable === 1);
        setStats({
          invoice_count: d.invoice_count,
          credit_note_count: d.credit_note_count,
          total_revenue: d.total_revenue,
          outstanding: d.outstanding,
          last_invoice_date: d.last_invoice_date,
        });
        setPortal({ enabled: !!d.portal_enabled, token: d.portal_token ?? null });
        if (d.name) {
          pushRecentlyViewed({
            type: "customer",
            id: id!,
            label: d.name,
            sublabel: d.email ?? undefined,
          });
        }
      });
      api.listInvoices({ customer_id: id, limit: "50" }).then((r) => {
        setInvoices(r.data.items);
      });
    }
  }, [id, isEdit, markSaved]);

  const statements = pickedAddresses(form.email, form.extra_emails, form.statement_to);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const fieldsOk = Object.keys(fieldErrors).length === 0;
    setShowFieldErrors(!fieldsOk);
    if (!validateAll(form) || nextNumber.error || !fieldsOk) return;
    setLoading(true);
    const statementTo = statements.picked.join(", ");
    const data = {
      ...form,
      statement_to: statementTo === form.email ? null : statementTo,
      invoice_number_next:
        form.invoice_number_next === null ? undefined : Number(form.invoice_number_next),
    };
    try {
      if (isEdit) {
        await api.updateCustomer(id, data);
        toast.success(t("customers.customer_updated"));
      } else {
        const res = await api.createCustomer(data);
        if (res?.data?.id) markRowHighlight("customer", res.data.id);
        toast.success(t("customers.customer_created"));
      }
      onSave();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  const set = (field: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const newForm = { ...form, [field]: e.target.value };
    setForm(newForm);
    onChange(field as any, newForm as any);
  };

  usePageTrail([
    { label: t("nav.customers"), href: "/customers" },
    {
      label: isEdit ? form.name || t("customers.edit_customer") : t("customers.new_customer"),
    },
  ]);

  // Preferences, e-invoicing, notes and portal access sit beside contact and
  // address on a new customer, and under them when editing, where the stats
  // take the right side.
  const sideCards = (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t("customers.preferences")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label={t("customers.language")} hint={t("customers.language_hint")}>
            <NativeSelect
              value={form.language}
              onChange={(e) => setForm({ ...form, language: e.target.value })}
            >
              <option value="">{t("customers.language_default")}</option>
              <option value="en-US">English (US)</option>
              <option value="en-GB">English (UK)</option>
              <option value="tr-TR">Türkçe</option>
              <option value="de-DE">Deutsch</option>
              <option value="fr-FR">Français</option>
              <option value="es-ES">Español</option>
              <option value="it-IT">Italiano</option>
              <option value="pt-PT">Português</option>
              <option value="nl-NL">Nederlands</option>
            </NativeSelect>
          </FormField>

          <FormField
            label={t("customers.default_currency")}
            hint={t("customers.default_currency_hint")}
          >
            <CurrencyCombobox
              value={form.currency}
              onChange={(code) => setForm({ ...form, currency: code })}
              noneLabel={t("customers.default_currency_inherit")}
            />
          </FormField>

          <FormField
            label={t("customers.default_template")}
            hint={t("customers.default_template_hint")}
          >
            <NativeSelect
              value={form.default_template_id}
              onChange={(e) => setForm({ ...form, default_template_id: e.target.value })}
            >
              <option value="">{t("customers.default_template_inherit")}</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          {nextNumber.preview && (
            <NextInvoiceNumberField
              preview={nextNumber.preview}
              error={nextNumber.error}
              value={form.invoice_number_next}
              onChange={(value) => setForm((f) => ({ ...f, invoice_number_next: value }))}
            />
          )}

          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={form.statement_auto}
              onCheckedChange={(checked) => setForm({ ...form, statement_auto: checked === true })}
              className="mt-0.5"
            />
            <span>
              <span className="block">{t("customers.statement_auto")}</span>
              <span className="block text-xs text-muted-foreground">
                {t("customers.statement_auto_hint")}
              </span>
            </span>
          </label>

          {statements.addresses.some((address) => address !== form.email) && (
            <RecipientsField
              legend={t("customers.statement_to")}
              hint={t("customers.statement_to_hint")}
              addresses={statements.addresses}
              value={statements.picked}
              onChange={(picked) => setForm({ ...form, statement_to: picked.join(", ") })}
            />
          )}
        </CardContent>
      </Card>

      {einvoiceEnabled && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("customers.einvoice_section")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField
              label={t("customers.einvoice_format")}
              hint={t("customers.einvoice_format_hint")}
            >
              <NativeSelect
                value={form.einvoice_format}
                onChange={(e) => setForm({ ...form, einvoice_format: e.target.value })}
              >
                <option value="">{t("customers.einvoice_format_inherit")}</option>
                <option value="zugferd">ZUGFeRD 2.2</option>
                <option value="xrechnung">XRechnung (UBL)</option>
                <option value="peppol">PEPPOL BIS 3.0</option>
              </NativeSelect>
            </FormField>
            {showGerman && (
              <>
                <FormField label={t("customers.tax_number")} hint={t("customers.tax_number_hint")}>
                  <Input value={form.tax_number} onChange={set("tax_number")} />
                </FormField>
                <FormField label={t("customers.leitweg_id")} hint={t("customers.leitweg_id_hint")}>
                  <Input value={form.leitweg_id} onChange={set("leitweg_id")} />
                </FormField>
              </>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                label={t("customers.einvoice_receiver_id")}
                hint={t("customers.einvoice_receiver_id_hint")}
              >
                <Input
                  value={form.einvoice_receiver_id}
                  onChange={set("einvoice_receiver_id")}
                  onBlur={() => {
                    const { scheme, id } = takeApart(form.einvoice_receiver_id);
                    if (scheme) {
                      setForm({
                        ...form,
                        einvoice_receiver_id: id,
                        einvoice_receiver_scheme: scheme,
                      });
                    }
                  }}
                />
              </FormField>
              <FormField
                label={t("customers.einvoice_receiver_scheme")}
                hint={t("customers.einvoice_receiver_scheme_hint")}
              >
                <SchemeSelect
                  value={form.einvoice_receiver_scheme}
                  options={receiverSchemes}
                  onChange={(code) => setForm({ ...form, einvoice_receiver_scheme: code })}
                />
              </FormField>
            </div>
            {showFrench && (
              <>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField label={t("customers.siren")} hint={t("customers.siren_hint")}>
                    <Input
                      value={form.siren ?? ""}
                      onChange={(e) => {
                        set("siren")(e);
                        setFranceReachable(null);
                        setFranceResult(null);
                      }}
                      maxLength={9}
                    />
                  </FormField>
                  <FormField label={t("customers.siret")} hint={t("customers.siret_hint")}>
                    <Input value={form.siret ?? ""} onChange={set("siret")} maxLength={14} />
                  </FormField>
                </div>
                {franceEnabled && (
                  <div className="flex items-center justify-between gap-4">
                    <p className="text-sm text-muted-foreground">
                      {franceResult ||
                        (franceReachable === null
                          ? ""
                          : franceReachable
                            ? t("customers.france_reachable")
                            : t("customers.france_unreachable"))}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!form.siren || checkingFrance}
                      onClick={checkFrance}
                    >
                      {t("customers.france_check")}
                    </Button>
                  </div>
                )}
              </>
            )}
            {peppolEnabled && (
              <div className="pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    peppolChecking || !form.einvoice_receiver_id || !form.einvoice_receiver_scheme
                  }
                  onClick={async () => {
                    setPeppolChecking(true);
                    setPeppolResult(null);
                    try {
                      const res = await api.lookupPeppolParticipant(
                        form.einvoice_receiver_scheme,
                        form.einvoice_receiver_id,
                        isEdit ? id : undefined,
                      );
                      const cap = res.data;
                      if (cap.servedElsewhere) {
                        setPeppolResult({
                          ok: "conflict",
                          detail: cap.accessPointName
                            ? t("peppol.lookup_conflict_with", {
                                name: cap.accessPointName,
                              })
                            : t("peppol.lookup_conflict"),
                        });
                      } else if (cap.exists) {
                        setPeppolResult({
                          ok: "reachable",
                          detail: t("peppol.lookup_reachable", {
                            types: cap.documentTypes.join(", ") || "invoice",
                          }),
                        });
                      } else {
                        setPeppolResult({
                          ok: "unreachable",
                          detail: t("peppol.lookup_unreachable"),
                        });
                      }
                    } catch (err) {
                      setPeppolResult({ ok: "error", detail: formatApiError(err, t) });
                    } finally {
                      setPeppolChecking(false);
                    }
                  }}
                >
                  {peppolChecking ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <SearchCheck className="h-4 w-4" />
                  )}
                  {t("peppol.check_button")}
                </Button>
                {peppolResult && (
                  <p
                    className={`mt-2 text-sm ${
                      peppolResult.ok === "reachable" ? "text-success" : "text-warning"
                    }`}
                  >
                    {peppolResult.detail}
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {ownFields.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("custom_fields.title")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <CustomFieldInputs
              fields={ownFields}
              values={form.custom_fields}
              onChange={(custom_fields) => setForm((f) => ({ ...f, custom_fields }))}
              errors={showFieldErrors ? fieldErrors : undefined}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t("customers.additional")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label={t("invoices.notes")} error={getError("notes")}>
            <Textarea
              value={form.notes}
              onChange={set("notes")}
              onBlur={() => onBlur("notes", form)}
              aria-invalid={!!getError("notes")}
              rows={3}
              placeholder={t("customers.notes_placeholder")}
            />
          </FormField>
          <FormField label={t("tags.title")} hint={t("tags.hint")}>
            <TagInput
              value={form.tags}
              onChange={(tags) => setForm((f) => ({ ...f, tags }))}
              suggestions={tagSuggestions}
              placeholder={t("tags.placeholder")}
              ariaLabel={t("tags.title")}
            />
          </FormField>
        </CardContent>
      </Card>

      {isEdit && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("customers.portal_access")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("customers.portal_access_hint")}</p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={portal.enabled ? "outline" : "default"}
                disabled={portalBusy}
                onClick={async () => {
                  setPortalBusy(true);
                  try {
                    if (portal.enabled) {
                      await api.disableCustomerPortal(id!);
                      setPortal({ enabled: false, token: null });
                      toast.success(t("customers.portal_disabled"));
                    } else {
                      const res = await api.enableCustomerPortal(id!);
                      setPortal({ enabled: true, token: res.data.token });
                      if (res.data.email_status === "sent") {
                        toast.success(t("customers.portal_enabled_with_email"));
                      } else {
                        toast.success(t("customers.portal_enabled"));
                      }
                    }
                  } catch (err) {
                    toast.error(formatApiError(err, t));
                  } finally {
                    setPortalBusy(false);
                  }
                }}
              >
                {portal.enabled ? t("customers.disable_portal") : t("customers.enable_portal")}
              </Button>
              {portal.enabled && <Badge variant="secondary">{t("customers.portal_active")}</Badge>}
            </div>
            {portal.enabled && portal.token && (
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={`${window.location.origin}/portal/${portal.token}`}
                  onFocus={(e) => e.currentTarget.select()}
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={t("invoices.copy_link")}
                  onClick={() => {
                    const url = `${window.location.origin}/portal/${portal.token}`;
                    navigator.clipboard.writeText(url);
                    toast.success(t("invoices.link_copied"));
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </>
  );

  return (
    <FormPage
      title={isEdit ? t("customers.edit_customer") : t("customers.new_customer")}
      onSubmit={handleSubmit}
      onCancel={() => navigate(navState?.returnTo || "/customers")}
      submitLabel={t("common.save")}
      submitting={loading}
      width="full"
      dirty={dirty}
    >
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        {/* Left: form fields */}
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t("customers.contact_info")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <FormField
                  label={t("customers.name")}
                  error={getError("name")}
                  hint={t("customers.name_hint")}
                  required
                  className="sm:col-span-2"
                >
                  <Input
                    value={form.name}
                    onChange={set("name")}
                    onBlur={() => onBlur("name", form)}
                    aria-invalid={!!getError("name")}
                  />
                </FormField>
                <FormField label={t("customers.tax_id")}>
                  <Input value={form.tax_id} onChange={set("tax_id")} />
                </FormField>
              </div>

              <FormField
                label={t("customers.contact_person")}
                error={getError("contact_person")}
                hint={t("customers.contact_person_hint")}
              >
                <Input
                  value={form.contact_person}
                  onChange={set("contact_person")}
                  onBlur={() => onBlur("contact_person", form)}
                  aria-invalid={!!getError("contact_person")}
                />
              </FormField>

              <div className="grid grid-cols-2 gap-4">
                <FormField label={t("customers.email")} error={getError("email")}>
                  <Input
                    type="email"
                    value={form.email}
                    onChange={set("email")}
                    onBlur={() => onBlur("email", form)}
                    aria-invalid={!!getError("email")}
                  />
                </FormField>
                <FormField label={t("customers.phone")} error={getError("phone")}>
                  <Input
                    value={form.phone}
                    onChange={set("phone")}
                    onBlur={() => onBlur("phone", form)}
                    aria-invalid={!!getError("phone")}
                  />
                </FormField>
              </div>

              <FormField
                label={t("customers.extra_emails")}
                error={getError("extra_emails")}
                hint={t("customers.extra_emails_hint")}
              >
                <Input
                  type="email"
                  multiple
                  value={form.extra_emails}
                  onChange={set("extra_emails")}
                  onBlur={() => onBlur("extra_emails", form)}
                  aria-invalid={!!getError("extra_emails")}
                  placeholder="accounting@example.com, events@example.com"
                />
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t("customers.address")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField label={t("customers.address_line1")}>
                <Input value={form.address_line1} onChange={set("address_line1")} />
              </FormField>
              <FormField label={t("customers.address_line2")}>
                <Input value={form.address_line2} onChange={set("address_line2")} />
              </FormField>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <FormField label={t("customers.city")}>
                  <Input value={form.city} onChange={set("city")} />
                </FormField>
                <FormField label={t("customers.state")}>
                  <Input value={form.state} onChange={set("state")} />
                </FormField>
                <FormField label={t("customers.postal_code")}>
                  <Input value={form.postal_code} onChange={set("postal_code")} />
                </FormField>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <FormField label={t("customers.country")} error={getError("country")}>
                  <CountryCombobox
                    value={form.country}
                    onChange={(code) => {
                      const newForm = { ...form, country: code };
                      setForm(newForm);
                      onChange("country" as any, newForm as any);
                    }}
                    placeholder={t("customers.select_country")}
                  />
                </FormField>
              </div>
            </CardContent>
          </Card>

          {isEdit && sideCards}
        </div>

        {!isEdit && <div className="space-y-6">{sideCards}</div>}

        {/* Right: Stats + Invoices (edit mode only) */}
        {isEdit && stats && (
          <div className="space-y-6">
            {/* Stat Cards */}
            <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap">
              <Card className="min-w-fit flex-1 basis-36">
                <CardContent className="pt-4 pb-3">
                  <div className="flex items-center gap-2 text-muted-foreground mb-1">
                    <Banknote className="h-3.5 w-3.5" />
                    <span className="text-xs font-medium">{t("dashboard.revenue")}</span>
                  </div>
                  <p className="text-lg font-semibold tabular-nums">
                    {formatCurrency(stats.total_revenue, baseCurrency)}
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
                    {formatCurrency(stats.outstanding, baseCurrency)}
                  </p>
                </CardContent>
              </Card>
              <Card className="min-w-fit flex-1 basis-36">
                <CardContent className="pt-4 pb-3">
                  <div className="flex items-center gap-2 text-muted-foreground mb-1">
                    <FileText className="h-3.5 w-3.5" />
                    <span className="text-xs font-medium">{t("nav.invoices")}</span>
                  </div>
                  <p className="text-lg font-semibold tabular-nums">{stats.invoice_count}</p>
                  {stats.credit_note_count > 0 && (
                    <p className="text-xs text-muted-foreground">
                      {plural("invoices.credit_note_count", stats.credit_note_count)}
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Invoices Table */}
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">{t("nav.invoices")}</CardTitle>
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
        )}
      </div>
    </FormPage>
  );
}
