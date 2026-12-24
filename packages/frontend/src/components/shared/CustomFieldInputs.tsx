import { useId } from "react";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormField } from "@/components/shared/FormField";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { useTranslation } from "@/i18n";
import { type CustomField, type FieldValues, MAX_FIELD_TEXT, withValue } from "@/lib/custom-fields";
import { cn } from "@/lib/utils";

interface CustomFieldInputsProps {
  /** The fields to ask for, as `formFields` picks them. */
  fields: CustomField[];
  values: FieldValues;
  onChange: (values: FieldValues, key: string) => void;
  /** What is wrong, by key. */
  errors?: Record<string, string | undefined>;
}

/** An input for each custom field, for the grid it is put in. */
export function CustomFieldInputs({
  fields,
  values,
  onChange,
  errors = {},
}: CustomFieldInputsProps) {
  const { t } = useTranslation();
  const id = useId();

  return fields.map((field) => {
    const { key, label, type, required } = field;
    const value = values[key];
    const text = value === undefined ? "" : String(value);
    const error = errors[key];
    const set = (next: string | number | boolean | null) =>
      onChange(withValue(values, key, next), key);

    if (type === "checkbox") {
      const boxId = `${id}-${key}`;
      return (
        <div key={key} className="min-w-0 space-y-1.5 self-end">
          <div className="flex min-h-8 items-center gap-2">
            <Checkbox
              id={boxId}
              checked={value === true}
              onCheckedChange={set}
              aria-invalid={!!error}
              aria-describedby={error ? `${boxId}-error` : undefined}
            />
            <label
              htmlFor={boxId}
              className={cn("min-w-0 text-sm wrap-anywhere", error && "text-destructive")}
            >
              {label}
              {required && (
                <span className="ml-0.5 text-destructive" aria-hidden="true">
                  *
                </span>
              )}
            </label>
          </div>
          {error && (
            <p id={`${boxId}-error`} className="text-xs text-destructive animate-slide-down">
              {error}
            </p>
          )}
        </div>
      );
    }

    return (
      <FormField
        key={key}
        label={label}
        error={error}
        required={required && !field.archived_at}
        hint={field.archived_at ? t("custom_fields.archived") : undefined}
        className="min-w-0"
      >
        {type === "number" ? (
          <NumberInput
            live
            allowNegative
            min={-Number.MAX_VALUE}
            value={typeof value === "number" ? value : ""}
            onValueChange={set}
            onEmpty={() => set(null)}
          />
        ) : type === "date" ? (
          <DatePicker value={text} clearable onChange={set} />
        ) : type === "select" ? (
          <NativeSelect value={text} onChange={(e) => set(e.target.value)}>
            <option value="">{t("common.none")}</option>
            {/* A choice that was taken off the list since. */}
            {text && !field.options.includes(text) && <option value={text}>{text}</option>}
            {field.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <Input
            type={type === "url" ? "url" : "text"}
            value={text}
            maxLength={type === "url" ? undefined : MAX_FIELD_TEXT}
            placeholder={type === "url" ? "https://" : undefined}
            onChange={(e) => set(e.target.value)}
          />
        )}
      </FormField>
    );
  });
}
