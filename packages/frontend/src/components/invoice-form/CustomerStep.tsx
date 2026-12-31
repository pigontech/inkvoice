import { type ReactNode, useId } from "react";
import { StepCard } from "@/components/invoice-form/StepCard";
import type { CustomerDetails } from "@/components/invoice-form/types";
import { CustomerCombobox, type CustomerOption } from "@/components/shared/CustomerCombobox";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { addressLines } from "@/lib/company-details";

interface CustomerStepProps {
  step: number;
  customers: CustomerOption[];
  /** How many customers exist in all, when `customers` is only the first page. */
  customersTotal?: number;
  customerId: string;
  /** Full details of the chosen customer, once loaded. */
  customer: CustomerDetails | null;
  /** True while a chosen customer is being swapped for another. */
  changing: boolean;
  onChangingChange: (changing: boolean) => void;
  /** Receives the picked customer too, which may be past the loaded list. */
  onSelect: (customerId: string, customer: CustomerOption | null) => void;
  /** Omit when the user may not create customers. */
  onAddNew?: (search: string) => void;
  /** Refreshes the customer list when it opens. */
  onOpen: () => void;
  error?: string;
  /** What the document takes from the customer, such as currency and language. */
  chips: string[];
  /** Notices about the customer, such as unused credit. */
  children?: ReactNode;
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length > 1
      ? Array.from(words[0])[0] + Array.from(words[1])[0]
      : Array.from(words[0] ?? "?")
          .slice(0, 2)
          .join("");
  return letters.toUpperCase();
}

/** Step one: pick the customer, then see who it is and what the document inherits. */
export function CustomerStep({
  step,
  customers,
  customersTotal,
  customerId,
  customer,
  changing,
  onChangingChange,
  onSelect,
  onAddNew,
  onOpen,
  error,
  chips,
  children,
}: CustomerStepProps) {
  const { language, t } = useTranslation();
  const titleId = useId();
  const showSummary = !!customerId && !changing;
  const name = customer?.name ?? customers.find((c) => c.id === customerId)?.name ?? "";
  const address = customer ? addressLines(customer, language).join(", ") : "";

  return (
    <StepCard
      step={step}
      done={!!customerId}
      title={t("invoice_form.step_customer")}
      titleId={titleId}
      aside={
        showSummary ? (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto px-0"
            onClick={() => onChangingChange(true)}
          >
            {t("invoice_form.change")}
          </Button>
        ) : null
      }
    >
      {showSummary ? (
        <div className="space-y-2.5">
          <div className="flex items-start gap-3 rounded-md border border-border bg-muted/60 p-3">
            <span
              aria-hidden="true"
              className="flex size-9 shrink-0 items-center justify-center rounded-md bg-brand-soft text-sm font-semibold text-foreground"
            >
              {initials(name)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{name}</div>
              <div className="truncate text-muted-foreground">
                {[customer?.email, address].filter(Boolean).join(" · ")}
              </div>
            </div>
          </div>
          {chips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {t("invoice_form.from_customer")}
              {chips.map((chip) => (
                <span
                  key={chip}
                  className="inline-flex h-[22px] items-center rounded-[4px] border border-border bg-card px-2 text-foreground"
                >
                  {chip}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <CustomerCombobox
                customers={customers}
                total={customersTotal}
                value={customerId}
                onChange={onSelect}
                onAddNew={onAddNew}
                onOpen={onOpen}
                error={!!error}
              />
            </div>
            {changing && (
              <Button type="button" variant="ghost" onClick={() => onChangingChange(false)}>
                {t("common.cancel")}
              </Button>
            )}
          </div>
          {error ? (
            <p className="text-xs text-destructive">{error}</p>
          ) : (
            <p className="text-xs text-muted-foreground">{t("invoice_form.customer_hint")}</p>
          )}
        </div>
      )}
      {children}
    </StepCard>
  );
}
