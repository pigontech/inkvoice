import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import { type CatalogProduct, ItemField } from "@/components/invoice-form/ItemField";
import {
  LINE_UNITS,
  type LineItem,
  plainZeroTax,
  type TaxDef,
  taxLabel,
} from "@/components/invoice-form/types";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { isBuiltinUnit, useUnitLabel } from "@/hooks/use-unit-label";
import { useTranslation } from "@/i18n";
import { cn, formatCurrency } from "@/lib/utils";

/**
 * Line layout, driven by the width of the items card (container `items`):
 * narrow puts the item on its own line, then quantity and price, then tax and
 * amount; from 640px it is one spreadsheet-like row. The quantity column
 * holds the number and its unit, so it is wide enough for both.
 */
export const LINE_GRID =
  "grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,1fr)_1.75rem] gap-x-2 gap-y-2 [grid-template-areas:'drag_item_item_remove'_'._qty_price_.'_'._tax_amount_.'] @min-[640px]/items:grid-cols-[1rem_minmax(0,1fr)_9.25rem_6rem_7rem_5.75rem_1.75rem] @min-[640px]/items:[grid-template-areas:'drag_item_qty_price_tax_amount_remove']";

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
}: LineItemRowProps) {
  const { t } = useTranslation();
  const unitLabel = useUnitLabel();
  const noTaxDef = plainZeroTax(taxDefs);
  const shownTax = taxDefs.find((td) => td.id === (item.tax_id || noTaxDef?.id));
  // The full name when a long one is cut off in the narrow column.
  const taxTitle = shownTax ? taxLabel(shownTax) : undefined;
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item._key });

  const error =
    errors[`item_${index}_description`] ||
    errors[`item_${index}_quantity`] ||
    errors[`item_${index}_unit_price`];
  const errorId = `${itemInputId}-error`;
  const fieldId = (name: string) => `${itemInputId}-${name}`;

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The catalog list stops Enter itself when it picks an entry.
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA") return;
    // Shift+Enter starts a new line in the item text.
    if (tag === "TEXTAREA" && e.shiftKey) return;
    e.preventDefault();
    onEnter(index);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Enter moves between lines; the fields inside handle everything else
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
        position: isDragging ? "relative" : undefined,
      }}
      className={cn(
        "border-b border-border py-2.5 last:border-b-0 @min-[640px]/items:border-b-0 @min-[640px]/items:py-1",
        isDragging && "opacity-50",
      )}
      onKeyDown={handleKeyDown}
    >
      <div className={LINE_GRID}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          className="flex h-8 cursor-grab items-center justify-center text-muted-foreground transition-colors [grid-area:drag] hover:text-foreground active:cursor-grabbing"
          aria-label={t("a11y.drag_to_reorder")}
        >
          <GripVertical className="h-4 w-4" />
        </button>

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
              {LINE_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {unitLabel(unit)}
                </option>
              ))}
              {/* A picked product can bring a unit of its own. */}
              {!isBuiltinUnit(item.unit) && <option value={item.unit}>{item.unit}</option>}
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
          <span className="flex h-8 items-center justify-end text-sm font-semibold tabular-nums">
            {formatCurrency(item.quantity * item.unit_price, currency)}
          </span>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="mt-0.5 text-muted-foreground [grid-area:remove]"
          aria-label={t("a11y.remove_item")}
          onClick={() => onRemove(index)}
          disabled={!canRemove}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {error && (
        <p id={errorId} className="mt-1 pl-6 text-xs text-destructive animate-slide-down">
          {error}
        </p>
      )}
    </div>
  );
}
