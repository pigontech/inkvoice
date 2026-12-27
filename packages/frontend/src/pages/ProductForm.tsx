import { useEffect, useId, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { taxLabel } from "@/components/invoice-form/types";
import { usePageTrail } from "@/components/layout/page-trail";
import { FormField } from "@/components/shared/FormField";
import { FormPage } from "@/components/shared/FormPage";
import { RecordPending } from "@/components/shared/LoadFailed";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useCan } from "@/hooks/use-can";
import { builtinCategoriesFirst, useCategoryLabel } from "@/hooks/use-category-label";
import { isPositive, maxLength, required, useFormValidation } from "@/hooks/use-form-validation";
import { builtinUnitsFirst, isBuiltinUnit, useUnitLabel } from "@/hooks/use-unit-label";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { markRowHighlight } from "@/lib/highlight-row";
import { listPath } from "@/lib/list-address";
import { pushRecentlyViewed } from "@/lib/recently-viewed";

interface Props {
  onSave: () => void;
}

export default function ProductForm({ onSave }: Props) {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const activeHintId = useId();
  const unitLabel = useUnitLabel();
  const categoryLabel = useCategoryLabel();
  const isEdit = !!id && id !== "new";
  const can = useCan();
  // Without update rights the product opens read-only: same page, no saving.
  const readOnly = isEdit && !can("products", "update");
  // Set when arriving via "Add product" from another page (e.g. the invoice
  // form): pre-fill the name and return to the caller on save.
  const navState = location.state as { returnTo?: string; prefillName?: string } | null;
  // An empty form in place of a product that is not there would be saved over it.
  const [ready, setReady] = useState(!isEdit);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [taxDefs, setTaxDefs] = useState<any[]>([]);
  const [categories, setCategories] = useState<{ name: string }[]>([]);
  const [units, setUnits] = useState<{ name: string; symbol: string | null }[]>([]);
  const [form, setForm] = useState({
    name: navState?.prefillName ?? "",
    description: "",
    sku: "",
    unit_price: 0,
    unit: "piece",
    category: "service",
    tax_id: "",
    is_active: 1,
  });

  const { dirty, markSaved } = useDirty(form);

  const { validateAll, onBlur, onChange, getError } = useFormValidation({
    name: [
      required(t("validation.required", { field: t("products.name") })),
      maxLength(t("validation.max_length", { field: t("products.name"), max: "255" }), 255),
    ],
    description: [
      maxLength(
        t("validation.max_length", { field: t("products.description"), max: "1000" }),
        1000,
      ),
    ],
    sku: [maxLength(t("validation.max_length", { field: t("products.sku"), max: "50" }), 50)],
    unit_price: [
      isPositive(t("validation.must_be_positive_field", { field: t("products.unit_price") })),
    ],
  });

  useEffect(() => {
    api.listTaxDefinitions().then((r) => setTaxDefs(r.data));
    api.listProductCategories().then((r) => setCategories(r.data));
    api.listProductUnits().then((r) => setUnits(r.data));
    if (isEdit) {
      api.getProduct(id).then((r) => {
        const d = r.data;
        const loaded = {
          name: d.name || "",
          description: d.description || "",
          sku: d.sku || "",
          unit_price: d.unit_price ?? 0,
          unit: d.unit || "piece",
          category: d.category || "service",
          tax_id: d.tax_id || "",
          is_active: d.is_active ?? 1,
        };
        setForm(loaded);
        markSaved(loaded);
        setReady(true);
        if (d.name) {
          pushRecentlyViewed({
            type: "product",
            id: id!,
            label: d.name,
            sublabel: d.sku ?? undefined,
          });
        }
      }, setLoadError);
    }
  }, [id, isEdit, markSaved]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateAll(form)) return;
    setLoading(true);
    try {
      const data = { ...form, tax_id: form.tax_id || null };
      if (isEdit) {
        await api.updateProduct(id, data);
        toast.success(t("products.product_updated"));
      } else {
        const res = await api.createProduct(data);
        if (res?.data?.id) markRowHighlight("product", res.data.id);
        toast.success(t("products.product_created"));
      }
      onSave();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  const setField = (field: string, value: any) => {
    const newForm = { ...form, [field]: value };
    setForm(newForm);
    onChange(field as any, newForm as any);
  };

  usePageTrail([
    { label: t("nav.products"), href: "/products/all" },
    {
      label: isEdit ? form.name || t("products.edit_product") : t("products.new_product"),
    },
  ]);

  if (!ready) return <RecordPending error={loadError} />;

  // Built-in categories first, as on the list; a category no longer in the list
  // still shows, so the product keeps it until someone picks another.
  const categoryNames = builtinCategoriesFirst([
    ...categories.map((c) => c.name),
    ...(categories.some((c) => c.name === form.category) ? [] : [form.category]),
  ]);
  return (
    <FormPage
      title={readOnly ? form.name : isEdit ? t("products.edit_product") : t("products.new_product")}
      onSubmit={handleSubmit}
      onCancel={() => navigate(navState?.returnTo || listPath("/products"))}
      submitLabel={readOnly ? undefined : t("common.save")}
      submitting={loading}
      dirty={dirty}
    >
      <fieldset disabled={readOnly} className="min-w-0 space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("products.product_info")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField label={t("products.name")} error={getError("name")} required>
              <Input
                value={form.name}
                onChange={(e) => setField("name", e.target.value)}
                onBlur={() => onBlur("name", form)}
                aria-invalid={!!getError("name")}
              />
            </FormField>

            <FormField label={t("products.description")} error={getError("description")}>
              <Textarea
                value={form.description}
                onChange={(e) => setField("description", e.target.value)}
                onBlur={() => onBlur("description", form)}
                aria-invalid={!!getError("description")}
                rows={2}
              />
            </FormField>

            <div className="grid grid-cols-2 gap-4">
              <FormField label={t("products.sku")} error={getError("sku")}>
                <Input
                  value={form.sku}
                  onChange={(e) => setField("sku", e.target.value)}
                  onBlur={() => onBlur("sku", form)}
                  aria-invalid={!!getError("sku")}
                />
              </FormField>
              <FormField label={t("products.category")}>
                <NativeSelect
                  value={form.category}
                  onChange={(e) => setField("category", e.target.value)}
                >
                  {categoryNames.map((name) => (
                    <option key={name} value={name}>
                      {categoryLabel(name)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="is_active"
                  checked={!!form.is_active}
                  onCheckedChange={(checked) => setForm({ ...form, is_active: checked ? 1 : 0 })}
                  aria-describedby={activeHintId}
                />
                <Label htmlFor="is_active" className="text-sm font-normal">
                  {t("common.active")}
                </Label>
              </div>
              <p id={activeHintId} className="text-xs text-muted-foreground">
                {t("products.active_hint")}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("products.pricing_and_tax")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <FormField label={t("products.unit_price")} error={getError("unit_price")} required>
                <MoneyInput
                  value={form.unit_price}
                  min={0}
                  maxDecimals={6}
                  onValueChange={(v) => {
                    const newForm = { ...form, unit_price: v };
                    setForm(newForm);
                    onChange("unit_price" as any, newForm as any);
                    onBlur("unit_price", newForm);
                  }}
                  aria-invalid={!!getError("unit_price")}
                />
              </FormField>
              <FormField label={t("products.unit")}>
                <NativeSelect value={form.unit} onChange={(e) => setField("unit", e.target.value)}>
                  {builtinUnitsFirst(units.map((u) => u.name)).map((name) => {
                    const unit = units.find((u) => u.name === name);
                    // A built-in unit shows its translated name alone; a unit someone
                    // added also shows its symbol, where that says something more.
                    const showSymbol =
                      !isBuiltinUnit(name) &&
                      unit?.symbol &&
                      unit.symbol.toLowerCase() !== name.toLowerCase();
                    return (
                      <option key={name} value={name}>
                        {showSymbol ? `${name} (${unit?.symbol})` : unitLabel(name)}
                      </option>
                    );
                  })}
                </NativeSelect>
              </FormField>
              <FormField label={t("products.default_tax")}>
                <NativeSelect
                  value={form.tax_id}
                  onChange={(e) => setField("tax_id", e.target.value)}
                >
                  <option value="">{t("products.no_default_tax")}</option>
                  {taxDefs.map((td: any) => (
                    <option key={td.id} value={td.id}>
                      {taxLabel(td)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            </div>
          </CardContent>
        </Card>
      </fieldset>
    </FormPage>
  );
}
