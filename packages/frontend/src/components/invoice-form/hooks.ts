import {
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { type RefObject, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { api } from "@/api/client";
import type { CatalogProduct } from "@/components/invoice-form/ItemField";
import type { LineField } from "@/components/invoice-form/LineItemRow";
import {
  blankItem,
  type CustomerDetails,
  formContent,
  fromApiItem,
  genKey,
  isBlankItem,
  type LineItem,
  otherLine,
  type PreviousLines,
  type TaxDef,
  taxParts,
} from "@/components/invoice-form/types";
import { type LeaveTarget, useSaveBeforeLeaving } from "@/hooks/use-unsaved-changes";
import {
  type CustomField,
  type FieldValues,
  takeOver,
  valuesFromCustomer,
} from "@/lib/custom-fields";
import type { LineKind } from "@/lib/line-kinds";
import type { QuoteKind } from "@/lib/quote-kind";
import { useAuthStore } from "@/stores/auth.store";

/**
 * The lines of an invoice or quote: editing, catalog picks, reordering, and
 * the keyboard flow (Enter goes to the next line or starts one). New lines
 * carry the account's default tax.
 */
export function useLineItems(taxDefs: TaxDef[], markTouched: (field: string) => void) {
  const linesId = useId();
  const lineInputId = useCallback((key: string) => `${linesId}-${key}`, [linesId]);
  const defaultTax = useMemo(() => taxDefs.find((d) => !!d.is_default) ?? null, [taxDefs]);
  const [items, setItems] = useState<LineItem[]>(() => [blankItem(0, null)]);

  // The empty line already on screen gets the default tax once it is known.
  useEffect(() => {
    if (!defaultTax) return;
    setItems((prev) => {
      let changed = false;
      const next = prev.map((it) => {
        if (!isBlankItem(it) || it.tax_id) return it;
        changed = true;
        return {
          ...it,
          tax_id: defaultTax.id,
          tax_rate: defaultTax.rate,
          taxes: taxParts(defaultTax),
        };
      });
      return changed ? next : prev;
    });
  }, [defaultTax]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setItems((prev) => {
      const oldIndex = prev.findIndex((item) => item._key === active.id);
      const newIndex = prev.findIndex((item) => item._key === over.id);
      return arrayMove(prev, oldIndex, newIndex);
    });
  }, []);

  const pickProduct = (index: number, product: CatalogProduct) => {
    const taxDef = taxDefs.find((td) => td.id === product.tax_id);
    setItems((prev) =>
      prev.map((it, i) =>
        i === index
          ? {
              ...it,
              product_id: product.id,
              description: product.name + (product.description ? ` - ${product.description}` : ""),
              unit_price: product.unit_price,
              unit: product.unit || it.unit,
              tax_id: product.tax_id || "",
              tax_rate: taxDef?.rate || 0,
              taxes: taxParts(taxDef),
            }
          : it,
      ),
    );
    markTouched(`item_${index}_description`);
  };

  const updateItem = (index: number, field: LineField, value: string | number) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== index) return it;
        const next = { ...it, [field]: value } as LineItem;
        if (field === "tax_id") {
          const taxDef = taxDefs.find((td) => td.id === value);
          next.tax_rate = taxDef?.rate || 0;
          next.taxes = taxParts(taxDef);
        }
        return next;
      }),
    );
    markTouched(`item_${index}_${field}`);
  };

  const updateFields = (index: number, custom_fields: FieldValues, key: string) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, custom_fields } : it)));
    markTouched(`item_${index}_field_${key}`);
  };

  const setOptional = (index: number, is_optional: boolean) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, is_optional } : it)));
  };

  // Focus the item field of a line added by keyboard once it has rendered.
  const focusKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const key = focusKeyRef.current;
    if (!key || !items.some((it) => it._key === key)) return;
    focusKeyRef.current = null;
    document.getElementById(lineInputId(key))?.focus();
  }, [items, lineInputId]);

  const addItem = useCallback(
    (focus = false) => {
      const item = blankItem(0, defaultTax);
      if (focus) focusKeyRef.current = item._key;
      setItems((prev) => [...prev, { ...item, sort_order: prev.length }]);
    },
    [defaultTax],
  );

  /** A heading, a text or a subtotal; the first two go above the empty line that waits for an item. */
  const addOther = (kind: Exclude<LineKind, "item">) => {
    const line = otherLine(kind, 0);
    focusKeyRef.current = line._key;
    setItems((prev) => {
      const last = prev[prev.length - 1];
      const above = kind !== "subtotal" && last && isBlankItem(last);
      const lines = above ? [...prev.slice(0, -1), line, last] : [...prev, line];
      return lines.map((it, i) => ({ ...it, sort_order: i }));
    });
  };

  const removeItem = (index: number) => {
    setItems((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  // Enter in a line goes to the next line; on the last line it starts a new one.
  const handleLineEnter = (index: number) => {
    const next = items[index + 1];
    if (next) {
      document.getElementById(lineInputId(next._key))?.focus();
      return;
    }
    if (!isBlankItem(items[index])) addItem(true);
  };

  /** Stored lines, for example of the document being edited. */
  const loadItems = useCallback((rows: any[]): LineItem[] => {
    const loaded = rows.map((row, i) => ({ ...fromApiItem(row, i), _key: genKey() }));
    setItems(loaded);
    return loaded;
  }, []);

  /** Adds copied lines in place of the empty ones. */
  const appendLines = (lines: Omit<LineItem, "_key">[]) => {
    setItems((prev) =>
      [
        ...prev.filter((it) => !isBlankItem(it)),
        ...lines.map((it) => ({ ...it, _key: genKey() })),
      ].map((it, i) => ({ ...it, sort_order: i })),
    );
  };

  return {
    items,
    setItems,
    lineInputId,
    sensors,
    handleDragEnd,
    pickProduct,
    updateItem,
    updateFields,
    setOptional,
    addItem,
    addOther,
    removeItem,
    handleLineEnter,
    loadItems,
    appendLines,
  };
}

export type LineItemsState = ReturnType<typeof useLineItems>;

/**
 * The customer's last sent document of the same kind, so its lines can be reused
 * in one click. Drafts don't count: an abandoned draft is not "last time".
 */
export function usePreviousLines(
  kind: "invoice" | QuoteKind,
  customerId: string,
  currentIdRef: RefObject<string | null>,
) {
  const [previous, setPrevious] = useState<PreviousLines | null>(null);

  useEffect(() => {
    setPrevious(null);
    if (!customerId) return;
    let cancelled = false;
    const params = { customer_id: customerId, limit: "10" };
    const isInvoice = kind === "invoice";
    (isInvoice ? api.listInvoices(params) : api.listQuotes({ ...params, kind }))
      .then(async (r) => {
        const rows: { id: string; type?: string; status?: string }[] = r.data?.items ?? [];
        const last = rows.find(
          (row) =>
            row.id !== currentIdRef.current &&
            row.type !== "credit_note" &&
            row.status !== "draft" &&
            row.status !== "void",
        );
        if (!last || cancelled) return;
        const full = await (isInvoice ? api.getInvoice(last.id) : api.getQuote(last.id));
        if (cancelled || !full.data.items?.length) return;
        setPrevious({
          id: last.id,
          number: isInvoice ? full.data.invoice_number : full.data.quote_number,
          items: full.data.items.map((it: any, i: number) => ({
            ...fromApiItem(it, i),
            sort_order: i,
          })),
        });
      })
      .catch(() => {
        // No suggestion then; the form works the same without it.
      });
    return () => {
      cancelled = true;
    };
  }, [kind, customerId, currentIdRef]);

  return [previous, setPrevious] as const;
}

/**
 * A new document takes over the custom fields it shares with its customer, as
 * the server does when nothing is said about them.
 */
export function useFieldsFromCustomer(
  isNew: boolean,
  fields: CustomField[],
  customer: CustomerDetails | null,
  setValues: (change: (values: FieldValues) => FieldValues) => void,
) {
  const taken = useRef<FieldValues>({});
  const set = useRef(setValues);
  set.current = setValues;

  useEffect(() => {
    if (!isNew || !customer || fields.length === 0) return;
    const before = taken.current;
    const from = valuesFromCustomer(fields, customer.custom_fields ?? {});
    taken.current = from;
    if (Object.keys({ ...before, ...from }).length > 0) {
      set.current((values) => takeOver(values, before, from));
    }
  }, [isNew, fields, customer]);
}

/**
 * Which form an address shows. Another invoice or quote gets a form of its own:
 * in the one before, it would be saved over what that one holds. Only the draft
 * a new form made stays in it. `key` belongs on the form, and the form tells
 * `onCreated` which draft it made.
 */
export function useOwnForm(id: string | undefined) {
  const [shown, setShown] = useState({ id, key: 0 });
  const madeRef = useRef<string | null>(null);
  if (shown.id !== id) {
    const same = !!id && id === madeRef.current;
    if (!same) madeRef.current = null;
    setShown({ id, key: same ? shown.key : shown.key + 1 });
  }
  const onCreated = useCallback((made: string) => {
    madeRef.current = made;
  }, []);
  return { key: shown.key, onCreated };
}

interface FormState<F> {
  form: F;
  items: LineItem[];
}

interface AutosavedForm<F> extends FormState<F> {
  formRef: RefObject<HTMLFormElement | null>;
  /** What the server has, or what a new form started with. */
  savedRef: RefObject<FormState<F>>;
  /** Whether the server would take it. */
  isValid: () => boolean;
  /** Saves it, and says whether that worked. */
  save: () => Promise<boolean>;
  isOwn: (to: LeaveTarget) => boolean;
}

/**
 * Leaving an invoice or quote, which saves itself 1.5 s after the last change:
 * a change of a moment ago is saved first. What can't be saved yet, such as
 * lines without a customer, is asked about. `letGo` is for the ways out that
 * keep or drop the content themselves.
 */
export function useLeaveForm<F>(current: AutosavedForm<F>) {
  const latest = useRef(current);
  latest.current = current;
  const goneRef = useRef(false);

  const differs = () => {
    const { form, items, savedRef } = latest.current;
    return formContent(form, items) !== formContent(savedRef.current.form, savedRef.current.items);
  };

  // Some fields, such as the exchange rate, only count once they are left.
  // The browser's back button and closing the tab don't leave them.
  const leaveField = () => {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && latest.current.formRef.current?.contains(field)) {
      flushSync(() => field.blur());
    }
  };

  const save = async () => {
    leaveField();
    // Once more for what was typed while it was saved.
    while (differs()) {
      if (!latest.current.isValid() || !(await latest.current.save())) return false;
    }
    return true;
  };

  const question = useSaveBeforeLeaving({
    unsaved: () => {
      if (goneRef.current) return false;
      if (differs()) return true;
      leaveField();
      return differs();
    },
    save,
    isOwn: current.isOwn,
  });

  // What the end of the session kept from being saved is saved after signing in again.
  const signedOut = useAuthStore((s) => s.signInAgain);
  const wasSignedOut = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `save` reads the latest form
  useEffect(() => {
    if (wasSignedOut.current && !signedOut) save();
    wasSignedOut.current = signedOut;
  }, [signedOut]);

  return {
    question,
    letGo: () => {
      goneRef.current = true;
    },
  };
}

/** Ctrl/Cmd+S saves the form, Ctrl/Cmd+Enter adds a line. */
export function useFormShortcuts(
  formRef: RefObject<HTMLFormElement | null>,
  addItem: (focus?: boolean) => void,
) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.isContentEditable) return;

      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        formRef.current?.requestSubmit();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        addItem(true);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [formRef, addItem]);
}
