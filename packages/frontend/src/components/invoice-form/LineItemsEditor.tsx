import { closestCenter, DndContext } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { AlignLeft, ChevronDown, Heading, History, Plus, Sigma } from "lucide-react";
import type { LineItemsState } from "@/components/invoice-form/hooks";
import type { CatalogProduct } from "@/components/invoice-form/ItemField";
import { LINE_GRID, LineItemRow } from "@/components/invoice-form/LineItemRow";
import { KIND_LABELS, OtherLineRow } from "@/components/invoice-form/OtherLineRow";
import { isOtherLine, type PreviousLines, type TaxDef } from "@/components/invoice-form/types";
import { MarkdownHint } from "@/components/invoices/DocumentText";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTranslation } from "@/i18n";
import type { CustomField } from "@/lib/custom-fields";
import { isItem, subtotalAmounts } from "@/lib/line-kinds";
import { type QuoteKind, quoteWords } from "@/lib/quote-kind";
import { cn, round2 } from "@/lib/utils";

const OTHER_KINDS = [
  { kind: "heading", icon: Heading, hint: "invoice_form.kind_heading_hint" },
  { kind: "text", icon: AlignLeft, hint: "invoice_form.kind_text_hint" },
  { kind: "subtotal", icon: Sigma, hint: "invoice_form.kind_subtotal_hint" },
] as const;

interface LineItemsEditorProps {
  kind: "invoice" | QuoteKind;
  lines: LineItemsState;
  products: CatalogProduct[];
  taxDefs: TaxDef[];
  currency: string;
  errors: Record<string, string>;
  customFields: CustomField[];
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
  customFields,
  previous,
  onApplyPrevious,
}: LineItemsEditorProps) {
  const { t } = useTranslation();
  const { items } = lines;
  // What the lines above a subtotal show, so with the tax in it when the prices have it.
  const subtotals = subtotalAmounts(items, (item) => round2(item.quantity * item.unit_price));
  const previousLabel = (() => {
    if (!previous) return "";
    const vars = { count: previous.items.length, number: previous.number };
    const one = previous.items.length === 1;
    if (kind !== "invoice") {
      const words = quoteWords(kind, t);
      return one
        ? words("quote_form.same_as_last_time_one", vars)
        : words("quote_form.same_as_last_time_other", vars);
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
            "hidden border-b border-border pb-2 text-xs font-medium text-muted-foreground @min-[640px]/items:grid",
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
            <div className="@min-[640px]/items:pt-1.5">
              {items.map((item, i) =>
                isOtherLine(item) ? (
                  <OtherLineRow
                    key={item._key}
                    item={item}
                    index={i}
                    currency={currency}
                    amount={subtotals[i]}
                    error={errors[`item_${i}_description`]}
                    inputId={lines.lineInputId(item._key)}
                    onUpdate={lines.updateItem}
                    onRemove={lines.removeItem}
                    onEnter={lines.handleLineEnter}
                  />
                ) : (
                  <LineItemRow
                    key={item._key}
                    item={item}
                    index={i}
                    products={products}
                    taxDefs={taxDefs}
                    currency={currency}
                    errors={errors}
                    canRemove={items.filter(isItem).length > 1}
                    itemInputId={lines.lineInputId(item._key)}
                    onPick={lines.pickProduct}
                    onUpdate={lines.updateItem}
                    onRemove={lines.removeItem}
                    onEnter={lines.handleLineEnter}
                    customFields={customFields}
                    onFieldsChange={lines.updateFields}
                    onOptionalChange={kind === "quote" ? lines.setOptional : undefined}
                  />
                ),
              )}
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
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" variant="ghost" className="text-muted-foreground" />}
          >
            {t("invoice_form.add_other")}
            <ChevronDown className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-auto">
            {OTHER_KINDS.map(({ kind, icon: Icon, hint }) => (
              <DropdownMenuItem
                key={kind}
                className="items-start"
                onClick={() => lines.addOther(kind)}
              >
                <Icon className="mt-0.5 mr-1" />
                <span className="flex flex-col">
                  {t(KIND_LABELS[kind])}
                  <span className="text-xs text-muted-foreground">{t(hint)}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="text-xs text-muted-foreground">{t("invoice_form.enter_hint")}</span>
      </div>
      <div className="mt-2">
        <MarkdownHint />
      </div>
    </>
  );
}
