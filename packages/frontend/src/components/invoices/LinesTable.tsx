import { lineTaxRates } from "@/components/invoice-form/types";
import { DocumentText } from "@/components/invoices/DocumentText";
import { LineFieldValues } from "@/components/shared/CustomFieldValues";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY, WRAPPED } from "@/components/shared/PhoneRow";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useUnitLabel } from "@/hooks/use-unit-label";
import { useTranslation } from "@/i18n";
import type { CustomField, FieldValues } from "@/lib/custom-fields";
import { isCounted, isItem, type LineKind, subtotalAmounts } from "@/lib/line-kinds";
import { formatUnitPrice } from "@/lib/unit-price";
import { cn, formatCurrency, formatNumber } from "@/lib/utils";

interface DocumentLine {
  id: string;
  kind?: LineKind;
  description: string;
  quantity: number;
  unit?: string | null;
  unit_price: number;
  tax_rate: number;
  taxes?: { tax_rate: number }[] | null;
  line_total: number;
  custom_fields?: FieldValues;
  custom_field_labels?: Record<string, string>;
  /** An option of a quote, and whether it was taken (0 or 1). */
  is_optional?: number;
  is_selected?: number;
}

interface LinesTableProps {
  lines: DocumentLine[];
  currency: string;
  pricesIncludeTax: boolean;
  /** Whether the descriptions are Markdown. */
  markdown: boolean;
  /** All custom fields, for the ones of the lines. */
  fields?: CustomField[];
  /** Whether a quote's options can still be chosen. */
  isOpen?: boolean;
}

/** The lines of a saved invoice or quote, on its page. */
export function LinesTable({
  lines,
  currency,
  pricesIncludeTax,
  markdown,
  fields = [],
  isOpen = false,
}: LinesTableProps) {
  const { t } = useTranslation();
  const unitLabel = useUnitLabel();
  // On a phone a line is its description, with the rest below it, and its total.
  const columns = useMediaQuery("(max-width: 639px)") ? 2 : 6;
  const quantity = (line: DocumentLine) =>
    formatNumber(line.quantity, { maximumFractionDigits: 10 });
  const subtotals = subtotalAmounts(lines, (line) => line.line_total);

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className={MAIN_COLUMN}>{t("invoices.description")}</TableHead>
          <TableHead className={cn(WIDE_ONLY, "text-right")}>{t("invoices.qty")}</TableHead>
          <TableHead className={WIDE_ONLY}>{t("invoices.unit")}</TableHead>
          <TableHead className={cn(WIDE_ONLY, "text-right")}>{t("invoices.unit_price")}</TableHead>
          <TableHead className={cn(WIDE_ONLY, "text-right")}>{t("invoices.tax")}</TableHead>
          <TableHead className="text-right">{t("common.total")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line, i) => {
          const subtotal = subtotals[i];
          if (!isItem(line)) {
            return (
              <TableRow key={line.id}>
                <TableCell
                  colSpan={subtotal === null ? columns : columns - 1}
                  className={cn(
                    "whitespace-pre-line [overflow-wrap:anywhere]",
                    line.kind === "text" ? "text-muted-foreground" : "font-semibold",
                  )}
                >
                  <DocumentText text={line.description} markdown={markdown} />
                </TableCell>
                {subtotal !== null && (
                  <TableCell className="text-right font-semibold tabular-nums">
                    {formatCurrency(subtotal, currency)}
                  </TableCell>
                )}
              </TableRow>
            );
          }
          return (
            <TableRow key={line.id} className={cn(!isCounted(line) && "text-muted-foreground")}>
              <TableCell
                className={cn(
                  MAIN_COLUMN,
                  WRAPPED,
                  "whitespace-pre-line max-sm:whitespace-pre-line",
                )}
              >
                <DocumentText text={line.description} markdown={markdown} />
                <PhoneLine>
                  {quantity(line)} {line.unit ? unitLabel(line.unit) : ""} ×{" "}
                  {formatUnitPrice(line, currency, pricesIncludeTax)} · {lineTaxRates(line)}
                </PhoneLine>
                {!!line.is_optional && (
                  <div className="text-xs text-muted-foreground">
                    {t(
                      line.is_selected
                        ? "quotes.optional_chosen"
                        : isOpen
                          ? "quotes.optional"
                          : "quotes.optional_not_chosen",
                    )}
                  </div>
                )}
                <LineFieldValues
                  fields={fields}
                  values={line.custom_fields}
                  labels={line.custom_field_labels}
                />
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "text-right tabular-nums")}>
                {quantity(line)}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                {line.unit ? unitLabel(line.unit) : ""}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "text-right tabular-nums")}>
                {formatUnitPrice(line, currency, pricesIncludeTax)}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "text-right tabular-nums")}>
                {lineTaxRates(line)}
              </TableCell>
              <TableCell className="text-right tabular-nums font-medium">
                {formatCurrency(line.line_total, currency)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
