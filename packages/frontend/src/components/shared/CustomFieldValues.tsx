import type { ReactNode } from "react";
import { useTranslation } from "@/i18n";
import {
  type CustomField,
  type FieldValue,
  type FieldValues,
  fieldLink,
} from "@/lib/custom-fields";
import { formatDate, formatNumber } from "@/lib/utils";

interface CustomFieldValuesProps {
  /** All fields, to know a date from a text that looks like one. */
  fields: CustomField[];
  place: CustomField["place"];
  values: FieldValues | undefined;
  /** The labels the record has them under: a sent document keeps the ones it went out with. */
  labels: Record<string, string> | undefined;
}

/** What a record has in its custom fields, as [key, label, value] to show. */
function useShownValues({
  fields,
  place,
  values = {},
  labels = {},
}: CustomFieldValuesProps): [string, string, ReactNode][] {
  const { t } = useTranslation();
  const show = (key: string, value: FieldValue): ReactNode => {
    if (typeof value === "boolean") return t(value ? "common.yes" : "common.no");
    if (typeof value === "number") return formatNumber(value, { maximumFractionDigits: 20 });
    const type = fields.find((f) => f.place === place && f.key === key)?.type;
    if (type === "date") return formatDate(value);
    const link = type === "url" ? fieldLink(value) : null;
    return link ? (
      <a
        href={link}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-primary hover:underline"
      >
        {value}
      </a>
    ) : (
      value
    );
  };
  return Object.entries(values).map(([key, value]) => [key, labels[key] ?? key, show(key, value)]);
}

/** One row for each, as the details of a customer or a document list them. */
export function CustomFieldRows(props: CustomFieldValuesProps) {
  return useShownValues(props).map(([key, label, value]) => (
    <div key={key} className="flex justify-between gap-4 text-sm">
      <span className="text-muted-foreground wrap-anywhere">{label}</span>
      <span className="text-right whitespace-pre-line wrap-anywhere">{value}</span>
    </div>
  ));
}

/** Under the description of a line, as the documents print them. */
export function LineFieldValues(props: Omit<CustomFieldValuesProps, "place">) {
  const shown = useShownValues({ ...props, place: "line_item" });
  if (shown.length === 0) return null;
  return (
    <div className="mt-0.5 text-xs text-muted-foreground">
      {shown.map(([key, label, value]) => (
        <div key={key} className="wrap-anywhere">
          {label}: {value}
        </div>
      ))}
    </div>
  );
}
