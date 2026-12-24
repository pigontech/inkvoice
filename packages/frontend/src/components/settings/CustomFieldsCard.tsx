import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import {
  type CustomField,
  type CustomFieldInput,
  FIELD_PLACES,
  FIELD_TYPES,
  type FieldPlace,
  type FieldType,
  MAX_FIELD_LABEL,
  MAX_FIELDS,
} from "@/lib/custom-fields";
import { formatApiError } from "@/lib/format-api-error";

/** The fields a business adds to its customers, documents and lines. Each change is saved at once. */
export function CustomFieldsCard() {
  const { t } = useTranslation();
  const [fields, setFields] = useState<CustomField[] | null>(null);
  const [adding, setAdding] = useState<FieldPlace | null>(null);
  const [editing, setEditing] = useState<CustomField | null>(null);
  const [deleting, setDeleting] = useState<CustomField | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setFields((await api.listCustomFields()).data);
    } catch (err) {
      toast.error(formatApiError(err, t));
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  /** Does one change and shows the list as the server has it then. */
  const change = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      if (done) toast.success(done);
      await load();
      return true;
    } catch (err) {
      toast.error(formatApiError(err, t));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const move = (shown: CustomField[], index: number, by: -1 | 1) => {
    const ids = shown.map((f) => f.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    change(() => api.orderCustomFields(shown[index].place, ids));
  };

  const setArchived = (field: CustomField, archived: boolean) =>
    change(
      () => api.updateCustomField(field.id, { archived }),
      t(archived ? "custom_fields.archived_done" : "custom_fields.restored_done"),
    );

  const row = (field: CustomField, inUse: CustomField[], index: number) => {
    const marks = [
      t(`custom_fields.type_${field.type}`),
      field.required && t("custom_fields.required"),
      field.show_on_documents && t("custom_fields.on_documents"),
    ].filter(Boolean);
    const icon = (label: string, Icon: typeof Pencil, onClick: () => void, disabled = false) => (
      <Button
        size="icon-sm"
        variant="ghost"
        onClick={onClick}
        disabled={busy || disabled}
        aria-label={`${label}: ${field.label}`}
        title={label}
      >
        <Icon className="h-3.5 w-3.5" />
      </Button>
    );
    return (
      <li
        key={field.id}
        className="flex items-center justify-between gap-3 rounded-md border border-border bg-background/50 p-3"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium wrap-anywhere">{field.label}</span>
            {field.archived_at && <Badge variant="secondary">{t("custom_fields.archived")}</Badge>}
          </div>
          <div className="text-xs text-muted-foreground">{marks.join(" · ")}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!field.archived_at && inUse.length > 1 && (
            <>
              {icon(t("custom_fields.move_up"), ArrowUp, () => move(inUse, index, -1), !index)}
              {icon(
                t("custom_fields.move_down"),
                ArrowDown,
                () => move(inUse, index, 1),
                index === inUse.length - 1,
              )}
            </>
          )}
          {icon(t("common.edit"), Pencil, () => setEditing(field))}
          {field.archived_at
            ? icon(t("custom_fields.restore"), ArchiveRestore, () => setArchived(field, false))
            : icon(t("custom_fields.archive"), Archive, () => setArchived(field, true))}
          {icon(t("common.delete"), Trash2, () => setDeleting(field))}
        </div>
      </li>
    );
  };

  return (
    <>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-sm">{t("custom_fields.title")}</CardTitle>
          <CardDescription>{t("custom_fields.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {FIELD_PLACES.map((place) => {
            const own = (fields ?? []).filter((f) => f.place === place);
            const inUse = own.filter((f) => !f.archived_at);
            const archived = own.filter((f) => f.archived_at);
            return (
              <section key={place} className="space-y-2" aria-label={t(`custom_fields.${place}`)}>
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-medium">{t(`custom_fields.${place}`)}</h3>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setAdding(place)}
                    disabled={!fields || busy || inUse.length >= MAX_FIELDS}
                    title={
                      inUse.length >= MAX_FIELDS
                        ? t("custom_fields.too_many", { limit: MAX_FIELDS })
                        : undefined
                    }
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" /> {t("custom_fields.add")}
                  </Button>
                </div>
                {fields && own.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t("custom_fields.empty")}</p>
                )}
                {own.length > 0 && (
                  <ul className="space-y-2">
                    {inUse.map((field, i) => row(field, inUse, i))}
                    {archived.map((field, i) => row(field, inUse, i))}
                  </ul>
                )}
              </section>
            );
          })}
        </CardContent>
      </Card>

      {(adding || editing) && (
        <CustomFieldDialog
          field={editing}
          place={editing?.place ?? adding ?? "document"}
          onClose={() => {
            setAdding(null);
            setEditing(null);
          }}
          onSave={(type, data) =>
            change(
              () =>
                editing
                  ? api.updateCustomField(editing.id, data)
                  : api.createCustomField({ ...data, place: adding ?? "document", type }),
              t(editing ? "custom_fields.saved_done" : "custom_fields.added_done"),
            )
          }
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("custom_fields.delete_title", { label: deleting?.label ?? "" })}
        description={t("custom_fields.delete_body")}
        variant="destructive"
        confirmLabel={t("common.delete")}
        loading={busy}
        onConfirm={async () => {
          if (!deleting) return;
          await change(() => api.deleteCustomField(deleting.id), t("custom_fields.deleted_done"));
          setDeleting(null);
        }}
      />
    </>
  );
}

function CustomFieldDialog({
  field,
  place,
  onClose,
  onSave,
}: {
  /** The one to change; a new one otherwise. */
  field: CustomField | null;
  place: FieldPlace;
  onClose: () => void;
  onSave: (type: FieldType, data: CustomFieldInput & { label: string }) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    label: field?.label ?? "",
    type: field?.type ?? ("text" as FieldType),
    options: field?.options.join("\n") ?? "",
    required: field?.required ?? false,
    // What a customer's field says is often for the business alone.
    show: field?.show_on_documents ?? place !== "customer",
  });
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const { dirty } = useDirty(form);
  const options = form.options
    .split("\n")
    .map((option) => option.trim())
    .filter(Boolean);
  const labelError = !form.label.trim()
    ? t("validation.required", { field: t("custom_fields.label") })
    : undefined;
  const optionsError =
    form.type === "select" && options.length === 0 ? t("custom_fields.choice_required") : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (labelError || optionsError) return;
    setSaving(true);
    const saved = await onSave(form.type, {
      label: form.label.trim(),
      options: form.type === "select" ? options : undefined,
      required: form.required,
      show_on_documents: form.show,
    });
    setSaving(false);
    if (saved) onClose();
  };

  const box = (name: "required" | "show", label: string, hint: string) => (
    <div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={form[name]}
          onCheckedChange={(checked) => setForm((f) => ({ ...f, [name]: checked }))}
        />
        {label}
      </label>
      <p className="mt-1 pl-6 text-xs text-muted-foreground">{hint}</p>
    </div>
  );

  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && !saving && onClose()}
      dirty={dirty && !saving}
    >
      <DialogContent>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {t(field ? "custom_fields.edit_title" : "custom_fields.new_title")}
              {": "}
              {t(`custom_fields.${place}`)}
            </DialogTitle>
          </DialogHeader>
          <FormField
            label={t("custom_fields.label")}
            required
            error={submitted ? labelError : undefined}
            hint={
              field
                ? `${t("custom_fields.label_hint")} ${t("custom_fields.key_hint", { key: field.key })}`
                : undefined
            }
          >
            <Input
              autoFocus
              value={form.label}
              maxLength={MAX_FIELD_LABEL}
              onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
            />
          </FormField>
          <FormField
            label={t("custom_fields.type")}
            hint={field ? undefined : t("custom_fields.type_hint")}
          >
            <NativeSelect
              value={form.type}
              disabled={!!field}
              onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as FieldType }))}
            >
              {FIELD_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`custom_fields.type_${type}`)}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          {form.type === "select" && (
            <FormField
              label={t("custom_fields.choices")}
              hint={t("custom_fields.choices_hint")}
              required
              error={submitted ? optionsError : undefined}
            >
              <Textarea
                rows={5}
                value={form.options}
                onChange={(e) => setForm((f) => ({ ...f, options: e.target.value }))}
              />
            </FormField>
          )}
          {box("required", t("custom_fields.required"), t("custom_fields.required_hint"))}
          {box("show", t("custom_fields.show"), t("custom_fields.show_hint"))}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </FormDialog>
  );
}
