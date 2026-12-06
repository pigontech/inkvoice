import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import type { CustomerOption } from "@/components/shared/CustomerCombobox";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { isEmail, maxLength, required, useFormValidation } from "@/hooks/use-form-validation";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";

interface NewCustomerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-fills the name, such as the text typed into a customer search. */
  initialName?: string;
  onCreated: (customer: CustomerOption) => void;
}

/**
 * Adds a customer by name and email without leaving the form or dialog it was
 * opened from. The rest of the customer's details can follow on their page.
 */
export function NewCustomerDialog({
  open,
  onOpenChange,
  initialName = "",
  onCreated,
}: NewCustomerDialogProps) {
  const { t } = useTranslation();
  const [form, setForm] = useState({ name: "", email: "" });
  const [saving, setSaving] = useState(false);
  const { validateAll, onBlur, onChange, getError, clearErrors } = useFormValidation({
    name: [
      required(t("validation.required", { field: t("customers.name") })),
      maxLength(t("validation.max_length", { field: t("customers.name"), max: "255" }), 255),
    ],
    email: [isEmail(t("validation.invalid_email", { field: t("customers.email") }))],
  });

  useEffect(() => {
    if (!open) return;
    setForm({ name: initialName, email: "" });
    clearErrors();
  }, [open, initialName, clearErrors]);

  const trimmed = { name: form.name.trim(), email: form.email.trim() };
  const dirty = trimmed.name !== initialName.trim() || trimmed.email !== "";

  const set = (field: "name" | "email", value: string) => {
    const next = { ...form, [field]: value };
    setForm(next);
    onChange(field, { name: next.name.trim(), email: next.email.trim() });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // The dialog renders in a portal, but React still bubbles its events to
    // the form the picker sits in, which must not submit as well.
    e.stopPropagation();
    if (!validateAll(trimmed)) return;
    setSaving(true);
    try {
      const res = await api.createCustomer({ name: trimmed.name, email: trimmed.email });
      const c = res.data;
      toast.success(t("customers.customer_created"));
      onCreated({ id: c.id, name: c.name, email: c.email ?? null, currency: c.currency ?? null });
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => !saving && onOpenChange(o)}
      dirty={dirty && !saving}
    >
      <DialogContent>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("customer_picker.new_title")}</DialogTitle>
            <DialogDescription>{t("customer_picker.new_hint")}</DialogDescription>
          </DialogHeader>
          <FormField label={t("customers.name")} error={getError("name")} required>
            <Input
              autoFocus
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              onBlur={() => onBlur("name", trimmed)}
            />
          </FormField>
          <FormField label={t("customers.email")} error={getError("email")}>
            <Input
              type="email"
              value={form.email}
              onChange={(e) => set("email", e.target.value)}
              onBlur={() => onBlur("email", trimmed)}
            />
          </FormField>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {t("customer_picker.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </FormDialog>
  );
}
