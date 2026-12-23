import { useEffect, useState } from "react";
import { api, type NumberPreview } from "@/api/client";
import { FormField } from "@/components/shared/FormField";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import { isSequence } from "@/lib/number-pattern";

/**
 * The next invoice number of a customer with this name, and what is wrong with
 * `value`, the sequence typed for it (null while untouched). The preview is
 * null when the invoice pattern has no sequence per customer.
 */
export function useNextInvoiceNumber(name: string, value: string | null) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<NumberPreview | null>(null);
  const customer = name.trim();
  const next = value !== null && isSequence(value) ? value : undefined;

  useEffect(() => {
    if (!customer) {
      setPreview(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api
        .previewCustomerNumber(customer, next)
        .then((r) => {
          if (current) setPreview(r.data);
        })
        .catch(() => {
          // The preview stays as it was.
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [customer, next]);

  let error: string | undefined;
  if (preview && value !== null) {
    if (!isSequence(value)) error = t("settings.next_number_invalid");
    else if (preview.min !== null && Number(value) < preview.min) {
      error = t("settings.next_number_min", { min: preview.min });
    }
  }
  return { preview, error };
}

interface NextInvoiceNumberFieldProps {
  preview: NumberPreview;
  error?: string;
  value: string | null;
  onChange: (value: string | null) => void;
}

/** Where a customer's own invoice sequence goes on, with the number it gives. */
export function NextInvoiceNumberField({
  preview,
  error,
  value,
  onChange,
}: NextInvoiceNumberFieldProps) {
  const { t } = useTranslation();

  return (
    <FormField
      label={t("customers.next_invoice_number")}
      hint={t("customers.next_invoice_number_hint")}
      error={error}
    >
      <Input
        inputMode="numeric"
        value={value ?? String(preview.next ?? "")}
        onChange={(e) => onChange(e.target.value.trim())}
        // Left empty, it goes back to the number the customer is at.
        onBlur={() => value === "" && onChange(null)}
      />
      <p className="text-xs text-muted-foreground">
        {t("settings.preview")}{" "}
        <span className="font-medium break-all text-foreground">{preview.number}</span>
      </p>
    </FormField>
  );
}
