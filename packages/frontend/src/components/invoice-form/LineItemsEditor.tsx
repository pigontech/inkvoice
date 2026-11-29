import { closestCenter, DndContext } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { History, Plus } from "lucide-react";
import type { LineItemsState } from "@/components/invoice-form/hooks";
import type { CatalogProduct } from "@/components/invoice-form/ItemField";
import { LINE_GRID, LineItemRow } from "@/components/invoice-form/LineItemRow";
import type { PreviousLines, TaxDef } from "@/components/invoice-form/types";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

interface LineItemsEditorProps {
  kind: "invoice" | "quote";
  lines: LineItemsState;
  products: CatalogProduct[];
  taxDefs: TaxDef[];
  currency: string;
  errors: Record<string, string>;
  /** The customer's previous document, offered as "Same as last time". */
  previous: PreviousLines | null;
  onApplyPrevious: () => void;
}

/** The lines of an invoice or quote, with "Same as last time" and "Add item". */
export function LineItemsEditor({
  kind,
  lines,
  products,
  taxDefs,
  currency,
  errors,
  previous,
  onApplyPrevious,
}: LineItemsEditorProps) {
  const { t } = useTranslation();
  const { items } = lines;
  const previousLabel = (() => {
    if (!previous) return "";
    const vars = { count: previous.items.length, number: previous.number };
    const one = previous.items.length === 1;
    if (kind === "quote") {
      return one
        ? t("quote_form.same_as_last_time_one", vars)
        : t("quote_form.same_as_last_time_other", vars);
    }
    return one
      ? t("invoice_form.same_as_last_time_one", vars)
      : t("invoice_form.same_as_last_time_other", vars);
  })();

  return (
    <>
      {previous && (
        <div className="mb-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onApplyPrevious}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-brand-tint bg-brand-soft px-3 py-1 text-left text-sm transition-colors outline-none hover:bg-brand-tint focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <History className="h-3.5 w-3.5 shrink-0" />
            {previousLabel}
          </button>
        </div>
      )}
      <div className="@container/items">
        <div
          aria-hidden="true"
          className={cn(
            LINE_GRID,
            "hidden border-b border-border pb-2 text-xs font-medium text-muted-foreground @min-[600px]/items:grid",
          )}
        >
          <span className="[grid-area:item]">{t("invoice_form.col_item")}</span>
          <span className="[grid-area:qty]">{t("invoices.qty")}</span>
          <span className="text-right [grid-area:price]">{t("invoice_form.col_price")}</span>
          <span className="[grid-area:tax]">{t("invoices.tax")}</span>
          <span className="text-right [grid-area:amount]">{t("invoice_form.col_amount")}</span>
        </div>
        <DndContext
          sensors={lines.sensors}
          collisionDetection={closestCenter}
          onDragEnd={lines.handleDragEnd}
        >
          <SortableContext
            items={items.map((item) => item._key)}
            strategy={verticalListSortingStrategy}
          >
            <div className="@min-[600px]/items:pt-1.5">
              {items.map((item, i) => (
                <LineItemRow
                  key={item._key}
                  item={item}
                  index={i}
                  products={products}
                  taxDefs={taxDefs}
                  currency={currency}
                  errors={errors}
                  canRemove={items.length > 1}
                  itemInputId={lines.lineInputId(item._key)}
                  onPick={lines.pickProduct}
                  onUpdate={lines.updateItem}
                  onRemove={lines.removeItem}
                  onEnter={lines.handleLineEnter}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => lines.addItem(true)}
          title={`${t("invoice_form.add_item")} (Ctrl+Enter)`}
        >
          <Plus className="h-4 w-4" />
          {t("invoice_form.add_item")}
        </Button>
        <span className="text-xs text-muted-foreground">{t("invoice_form.enter_hint")}</span>
      </div>
    </>
  );
}
