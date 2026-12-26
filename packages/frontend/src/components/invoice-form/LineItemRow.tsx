import { type CatalogProduct, ItemField } from "@/components/invoice-form/ItemField";
import { LineShell } from "@/components/invoice-form/LineShell";
import {
  LINE_UNITS,
  type LineItem,
  plainZeroTax,
  type TaxDef,
  taxLabel,
} from "@/components/invoice-form/types";
import { CustomFieldInputs } from "@/components/shared/CustomFieldInputs";
import { FitAmount } from "@/components/shared/FitAmount";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { isBuiltinUnit, useUnitLabel } from "@/hooks/use-unit-label";
import { useTranslation } from "@/i18n";
import { type CustomField, type FieldValues, formFields } from "@/lib/custom-fields";
import { formatCurrency } from "@/lib/utils";

/**
 * Line layout, driven by the width of the items card (container `items`):
 * narrow puts the item on its own line, then quantity and price, then tax and
 * amount; from 640px it is one spreadsheet-like row. The quantity column
 * holds the number and its unit, so it is wide enough for both.
 */
export const LINE_GRID =
  "grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,1fr)_1.75rem] gap-x-2 gap-y-2 [grid-template-areas:'drag_item_item_remove'_'._qty_price_.'_'._tax_amount_.'] @min-[640px]/items:grid-cols-[1rem_minmax(0,1fr)_9.25rem_6rem_7rem_6.5rem_1.75rem] @min-[640px]/items:[grid-template-areas:'drag_item_qty_price_tax_amount_remove']";

export type LineField = "description" | "quantity" | "unit" | "unit_price" | "tax_id";

interface LineItemRowProps {
  item: LineItem;
  index: number;
  products: CatalogProduct[];
  taxDefs: TaxDef[];
  currency: string;
  errors: Record<string, string>;
  canRemove: boolean;
  /** Id of the item field, so the form can move focus to it. */
  itemInputId: string;
  onPick: (index: number, product: CatalogProduct) => void;
  onUpdate: (index: number, field: LineField, value: string | number) => void;
  onRemove: (index: number) => void;
  /** Enter in any field of the line: go to the next line, or start one. */
  onEnter: (index: number) => void;
  /** All custom fields; the line asks for its own. */
  customFields: CustomField[];
  onFieldsChange: (index: number, values: FieldValues, key: string) => void;
  /** On a quote: whether the customer can take the item or leave it. */
  onOptionalChange?: (index: number, optional: boolean) => void;
}

export function LineItemRow({
  item,
  index,
  products,
  taxDefs,
  currency,
  errors,
  canRemove,
  itemInputId,
  onPick,
  onUpdate,
  onRemove,
  onEnter,
  customFields,
  onFieldsChange,
  onOptionalChange,
}: LineItemRowProps) {
  const { t } = useTranslation();
  const unitLabel = useUnitLabel();
  const customUnit = isBuiltinUnit(item.unit) ? item._productUnit : item.unit;
  // Somebody's own "km" stands for itself, so ours isn't listed next to it.
  const lineUnits = LINE_UNITS.filter(
    (unit) => unit === item.unit || unitLabel(unit).toLowerCase() !== customUnit?.toLowerCase(),
  );
  const noTaxDef = plainZeroTax(taxDefs);
  const shownTax = taxDefs.find((td) => td.id === (item.tax_id || noTaxDef?.id));
  // The full name when a long one is cut off in the narrow column.
  const taxTitle = shownTax ? taxLabel(shownTax) : undefined;
  const error =
    errors[`item_${index}_description`] ||
    errors[`item_${index}_quantity`] ||
    errors[`item_${index}_unit_price`];
  const errorId = `${itemInputId}-error`;
  const ownFields = formFields(customFields, "line_item", item.custom_fields);
  const fieldId = (name: string) => `${itemInputId}-${name}`;

  return (
    <LineShell
      sortId={item._key}
      grid={LINE_GRID}
      canRemove={canRemove}
      onRemove={() => onRemove(index)}
      onEnter={() => onEnter(index)}
      error={error}
      errorId={errorId}
      below={
        ownFields.length > 0 && (
          // The labels look like those of the other fields of a line.
          <div className="mt-2 mb-1 grid grid-cols-2 gap-2 pr-9 pl-6 @min-[640px]/items:grid-cols-4 [&_label]:font-normal [&_label:not(.text-destructive)]:text-muted-foreground">
            <CustomFieldInputs
              fields={ownFields}
              values={item.custom_fields}
              onChange={(values, key) => onFieldsChange(index, values, key)}
              errors={Object.fromEntries(
                ownFields.map(({ key }) => [key, errors[`item_${index}_field_${key}`]]),
              )}
              emptyHint={t("custom_fields.needed_to_send")}
            />
          </div>
        )
      }
    >
      <div className="min-w-0 [grid-area:item]">
        <ItemField
          id={itemInputId}
          value={item.description}
          onChange={(text) => onUpdate(index, "description", text)}
          onPick={(product) => onPick(index, product)}
          products={products}
          currency={currency}
          invalid={!!errors[`item_${index}_description`]}
          placeholder={t("invoice_form.item_placeholder")}
          aria-label={t("invoice_form.col_item")}
          aria-describedby={error ? errorId : undefined}
        />
        {onOptionalChange && (
          <label
            className="mt-1 inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"
            title={t("quote_form.optional_hint")}
          >
            <Checkbox
              className="size-3.5"
              checked={item.is_optional}
              onCheckedChange={(checked) => onOptionalChange(index, checked)}
            />
            {t("quotes.optional")}
          </label>
        )}
      </div>

      <div className="min-w-0 [grid-area:qty]">
        <label
          htmlFor={fieldId("qty")}
          className="mb-1 block text-xs text-muted-foreground @min-[640px]/items:sr-only"
        >
          {t("invoices.qty")}
        </label>
        <div className="flex">
          <NumberInput
            live
            id={fieldId("qty")}
            value={item.quantity}
            min={0}
            onValueChange={(v) => onUpdate(index, "quantity", v)}
            aria-invalid={!!errors[`item_${index}_quantity`]}
            className="min-w-14 flex-1 rounded-r-none text-right"
          />
          <NativeSelect
            value={item.unit}
            onChange={(e) => onUpdate(index, "unit", e.target.value)}
            aria-label={t("invoices.unit")}
            className="field-sizing-content w-auto max-w-[5.5rem] min-w-0 rounded-l-none border-l-0 pr-6 pl-2 text-xs text-muted-foreground"
          >
            {lineUnits.map((unit) => (
              <option key={unit} value={unit}>
                {unitLabel(unit)}
              </option>
            ))}
            {/* A picked product can bring a unit of its own. */}
            {customUnit && <option value={customUnit}>{customUnit}</option>}
          </NativeSelect>
        </div>
      </div>

      <div className="min-w-0 [grid-area:price]">
        <label
          htmlFor={fieldId("price")}
          className="mb-1 block text-xs text-muted-foreground @min-[640px]/items:sr-only"
        >
          {t("invoice_form.col_price")}
        </label>
        <NumberInput
          live
          id={fieldId("price")}
          value={item.unit_price}
          min={0}
          decimals={2}
          // A share of a quote can need more: passing through must not round it.
          maxDecimals={6}
          onValueChange={(v) => onUpdate(index, "unit_price", v)}
          aria-invalid={!!errors[`item_${index}_unit_price`]}
          className="text-right"
        />
      </div>

      <div className="min-w-0 [grid-area:tax]">
        <label
          htmlFor={fieldId("tax")}
          className="mb-1 block text-xs text-muted-foreground @min-[640px]/items:sr-only"
        >
          {t("invoices.tax")}
        </label>
        <NativeSelect
          id={fieldId("tax")}
          value={item.tax_id || noTaxDef?.id || ""}
          onChange={(e) => onUpdate(index, "tax_id", e.target.value)}
          title={taxTitle}
          className="truncate pr-6"
        >
          {!noTaxDef && <option value="">{t("invoices.no_tax")}</option>}
          {item.tax_id && !taxDefs.some((td) => td.id === item.tax_id) && (
            // A rate that was removed since the line was saved.
            <option value={item.tax_id}>{`${item.tax_rate}%`}</option>
          )}
          {taxDefs.map((td) => (
            <option key={td.id} value={td.id}>
              {taxLabel(td)}
            </option>
          ))}
        </NativeSelect>
      </div>

      <div className="min-w-0 text-right [grid-area:amount]">
        <span className="mb-1 block text-xs text-muted-foreground @min-[640px]/items:sr-only">
          {t("invoice_form.col_amount")}
        </span>
        <span className="block text-sm leading-8 font-semibold tabular-nums">
          <FitAmount
            text={formatCurrency(item.quantity * item.unit_price, currency)}
            smallest={0.6875}
          />
        </span>
      </div>
    </LineShell>
  );
}
