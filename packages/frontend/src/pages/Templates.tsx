import {
  BookOpen,
  ChevronDown,
  Eye,
  FileText,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Star,
  Trash2,
} from "lucide-react";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, getAuthToken } from "@/api/client";
import { usePageTrail } from "@/components/layout/page-trail";
import { CodeEditor, type CodeEditorHandle } from "@/components/shared/CodeEditor";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { FormField } from "@/components/shared/FormField";
import { FormHeader } from "@/components/shared/FormPage";
import { UnsavedChangesPrompt } from "@/components/shared/UnsavedChangesPrompt";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { createT, type TFunction, useTranslation } from "@/i18n";
import { DOCUMENT_SANDBOX } from "@/lib/document-frame";
import { formatApiError } from "@/lib/format-api-error";
import { cn } from "@/lib/utils";

const A4_WIDTH = 794;
const A4_HEIGHT = 1122;

// Built-in templates by name (the server's key for them), for translated
// descriptions.
const BUILTIN_SLUGS: Record<string, string> = {
  Inkvoice: "inkvoice",
  Editorial: "editorial",
  Swiss: "swiss",
  Minimal: "minimal",
  "DIN 5008": "din5008",
};
const english = createT("en");

/**
 * A template's description in the interface language. A built-in template's
 * stored description is the English one it shipped with; that is translated,
 * while a description the user wrote shows as written.
 */
function templateDescription(
  tpl: { name: string; type: string; description?: string | null },
  t: TFunction,
): string {
  const slug = tpl.type === "builtin" ? BUILTIN_SLUGS[tpl.name] : undefined;
  if (slug) {
    const key = `templates.builtin_description.${slug}`;
    if (!tpl.description || tpl.description === english(key)) return t(key);
  }
  return tpl.description || t("templates.no_description");
}

/**
 * Shows the top of a template's rendered preview as a sheet of paper on a
 * muted stage: the page fills the sheet's width at any card size and is cut
 * off at the card's edge. The iframe is sandboxed and non-interactive.
 */
function TemplateThumbnail({ templateId }: { templateId: string }) {
  const { t } = useTranslation();
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [sheetWidth, setSheetWidth] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = getAuthToken();
        const res = await fetch(`/api/v1/templates/${templateId}/preview`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: "{}",
        });
        if (!res.ok) throw new Error("preview failed");
        const text = await res.text();
        if (!cancelled) setHtml(text);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [templateId]);

  useLayoutEffect(() => {
    const el = sheetRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setSheetWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="relative aspect-[4/3] overflow-hidden border-b bg-muted/60 px-[12%] pt-5">
      <div
        ref={sheetRef}
        className="relative h-full overflow-hidden rounded-t-sm bg-white shadow-sm ring-1 ring-black/5 transition-transform duration-200 group-hover:-translate-y-1"
      >
        {failed ? (
          <div className="flex h-full items-center justify-center px-3 text-center text-xs text-neutral-500">
            {t("templates.preview_unavailable")}
          </div>
        ) : html && sheetWidth > 0 ? (
          <iframe
            srcDoc={html}
            title={t("templates.thumbnail_title")}
            aria-hidden="true"
            tabIndex={-1}
            sandbox={DOCUMENT_SANDBOX}
            className="pointer-events-none absolute top-0 left-0 border-0"
            style={{
              width: `${A4_WIDTH}px`,
              height: `${A4_HEIGHT}px`,
              transform: `scale(${sheetWidth / A4_WIDTH})`,
              transformOrigin: "top left",
            }}
          />
        ) : (
          <div className="absolute inset-0 animate-pulse bg-neutral-100" />
        )}
      </div>
    </div>
  );
}

export default function Templates() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const isNew = location.pathname === "/settings/templates/new";
  const isEditing = !!id;
  // The template a new one starts as a copy of.
  const [searchParams] = useSearchParams();
  const from = isNew ? searchParams.get("from") : null;
  const [picking, setPicking] = useState(false);

  const [templates, setTemplates] = useState<any[] | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<any>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });
  const [deleteLoading, setDeleteLoading] = useState(false);

  const fetchTemplates = useCallback(async () => {
    const res = await api.listTemplates();
    setTemplates(res.data);
  }, []);

  useEffect(() => {
    fetchTemplates();
  }, [fetchTemplates]);

  // Reset editing state when route id changes (fixes stale template when navigating between edits)
  // biome-ignore lint/correctness/useExhaustiveDependencies: id triggers the effect intentionally
  useEffect(() => {
    setEditingTemplate(null);
  }, [id]);

  // Load template for editing when route has an id
  useEffect(() => {
    if (isEditing && templates && templates.length > 0) {
      const tpl = templates.find((t: any) => t.id === id);
      if (tpl) {
        setEditingTemplate(tpl);
      } else {
        // Template not found, go back to list
        navigate("/settings/templates", { replace: true });
      }
    }
  }, [isEditing, id, templates, navigate]);

  const handleSetDefault = async (id: string) => {
    await api.setDefaultTemplate(id);
    toast.success(t("templates.default_updated"));
    fetchTemplates();
  };

  const handleDelete = async () => {
    if (!deleteConfirm.id) return;
    setDeleteLoading(true);
    try {
      await api.deleteTemplate(deleteConfirm.id);
      toast.success(t("templates.template_deleted"));
      fetchTemplates();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setDeleteLoading(false);
      setDeleteConfirm({ open: false, id: null });
    }
  };

  const handleSave = async (data: any) => {
    try {
      if (data.id) {
        await api.updateTemplate(data.id, data);
        toast.success(t("templates.template_updated"));
      } else {
        await api.createTemplate(data);
        toast.success(t("templates.template_created"));
      }
      await fetchTemplates();
      navigate("/settings/templates");
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  if (isEditing && editingTemplate) {
    return (
      <TemplateEditor
        template={editingTemplate}
        onSave={handleSave}
        onCancel={() => navigate("/settings/templates")}
      />
    );
  }

  if (isNew) {
    // Wait for the list before seeding the editor from it.
    if (from && !templates) return null;
    const base = from ? templates?.find((tpl: any) => tpl.id === from) : null;
    return (
      <TemplateEditor
        key={base?.id ?? "blank"}
        template={null}
        initial={
          base
            ? {
                name: t("templates.copy_name", { name: base.name }),
                description: templateDescription(base, t),
                html_content: base.html_content ?? "",
                css_content: base.css_content ?? "",
              }
            : undefined
        }
        onSave={handleSave}
        onCancel={() => navigate("/settings/templates")}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
          {t("templates.title")}
        </h1>
        <Button onClick={() => setPicking(true)}>
          <Plus className="h-4 w-4 mr-2" /> {t("templates.new_template")}
        </Button>
      </div>

      <StartFromDialog
        open={picking}
        onOpenChange={setPicking}
        templates={templates ?? []}
        onPick={(tplId) =>
          navigate(tplId ? `/settings/templates/new?from=${tplId}` : "/settings/templates/new")
        }
      />

      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {(templates ?? []).map((tpl: any) => (
          <li
            key={tpl.id}
            className="group relative overflow-hidden rounded-lg border bg-card transition-shadow hover:shadow-md"
          >
            <button
              type="button"
              onClick={() => navigate(`/settings/templates/${tpl.id}/edit`)}
              className="block w-full cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              aria-label={t("templates.thumbnail_alt", { name: tpl.name })}
            >
              <TemplateThumbnail templateId={tpl.id} />
            </button>
            <div className="space-y-1 px-3.5 pt-3 pb-3.5">
              <div className="flex min-h-6 items-center gap-1.5">
                <h2 className="truncate text-sm font-medium">{tpl.name}</h2>
                {tpl.is_default ? (
                  <Badge className="shrink-0 border-brand-tint bg-brand-soft text-foreground">
                    {t("templates.default")}
                  </Badge>
                ) : null}
                {tpl.type === "builtin" && (
                  <Badge variant="secondary" className="shrink-0">
                    {t("templates.builtin")}
                  </Badge>
                )}
                <div className="ml-auto flex shrink-0 items-center">
                  {!tpl.is_default && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => handleSetDefault(tpl.id)}
                      title={t("templates.set_as_default")}
                      aria-label={t("a11y.set_default")}
                    >
                      <Star className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    title={t("common.edit")}
                    aria-label={t("common.edit")}
                    onClick={() => navigate(`/settings/templates/${tpl.id}/edit`)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  {tpl.type !== "builtin" && !tpl.is_default && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title={t("common.delete")}
                      aria-label={t("common.delete")}
                      onClick={() => setDeleteConfirm({ open: true, id: tpl.id })}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
              <p className="line-clamp-2 min-h-[2lh] text-xs leading-relaxed text-muted-foreground">
                {templateDescription(tpl, t)}
              </p>
            </div>
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={deleteConfirm.open}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirm({ open: false, id: null });
        }}
        title={t("templates.delete_title")}
        description={t("templates.delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleDelete}
        loading={deleteLoading}
      />
    </div>
  );
}

/**
 * Asks which template a new one starts from, built-in ones first, so the
 * editor opens with a working page and a preview instead of nothing.
 */
function StartFromDialog({
  open,
  onOpenChange,
  templates,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: any[];
  /** A template's id, or null for an empty one. */
  onPick: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const ordered = [...templates].sort(
    (a, b) => Number(b.type === "builtin") - Number(a.type === "builtin"),
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("templates.start_from_title")}</DialogTitle>
          <DialogDescription>{t("templates.start_from_desc")}</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-3 sm:grid-cols-3">
          {ordered.map((tpl) => (
            <li key={tpl.id} className="group overflow-hidden rounded-lg border bg-card">
              <button
                type="button"
                onClick={() => onPick(tpl.id)}
                aria-label={t("templates.start_from_named", { name: tpl.name })}
                className="block w-full cursor-pointer text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {open && <TemplateThumbnail templateId={tpl.id} />}
                <span className="flex items-center gap-1.5 px-3 py-2">
                  <span className="truncate text-sm font-medium">{tpl.name}</span>
                  {tpl.type === "builtin" && (
                    <Badge variant="secondary" className="shrink-0">
                      {t("templates.builtin")}
                    </Badge>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onPick(null)}>
            {t("templates.start_blank")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The words of the built-in templates, by what they say in English. */
const LABELS: Record<string, string> = {
  title: "Invoice, Credit note, Quote or Pro forma invoice",
  number: "No.",
  not_an_e_document: "Only on Turkish invoices from Türkiye: not an e-Fatura",
  not_an_invoice: "Only on a pro forma invoice: that it is not a VAT or tax invoice",
  tax_on_invoice: "Only on a pro forma invoice without tax rows: that the total includes tax",
  issued: "Issued",
  issue_date: "Invoice date, Credit note date or Quote date",
  due_date: "Due date, on a quote or pro forma invoice Valid until",
  corrected_invoice: "For invoice",
  service_date: "Service date",
  service_period: "Service period",
  from: "From",
  bill_to: "Bill to",
  phone: "Phone",
  tax_id: "VAT ID or Tax ID, by the number",
  customer_tax_id: "The same for the customer, under their address",
  customer_tax_id_full: "Customer VAT ID or Customer tax ID",
  tax_number: "Tax number",
  amounts_in: "All amounts in USD, with the document's currency",
  description: "Description",
  quantity: "Qty",
  unit: "Unit",
  unit_price: "Unit price",
  unit_price_net: "Unit price (net)",
  tax: "VAT, GST, Sales tax or Tax, by your country, or your tax label",
  line_total: "Amount, of a line",
  line_total_net: "Total (net), of a line",
  subtotal: "Subtotal",
  total_net: "Total (excl. tax), before a discount Subtotal",
  discount: "Discount",
  subtotal_after_discount: "Subtotal after discount",
  total: "Total",
  total_gross: "Total (incl. tax), without a tax Total",
  early_payment_discount: "Early payment discount",
  early_payment_discount_applied: "Early payment discount applied",
  amount_paid: "Amount paid",
  credit_notes: "Credit notes",
  balance_adjustment: "Balance adjustment",
  amount_due: "Amount due",
  payments_received: "Payments received",
  date: "Date",
  method: "Method",
  reference: "Reference",
  amount: "Amount",
  payment_terms: "Payment terms",
  bank_details: "Bank details, on a pro forma invoice the words of pay_by_transfer",
  pay_by_transfer: "Payment by transfer to the following bank account",
  payment_code: "SEPA payment QR code",
  scan_to_pay: "Scan to pay",
  scan_to_pay_hint: "Scan this code with your banking app to pre-fill the transfer.",
  notes: "Notes",
  view_online: "View this invoice online, or credit note or quote",
  view_online_short: "View online",
  view_online_hint: "Scan the QR code to open the up-to-date version.",
  colon: "The colon after a label. French has a space before it",
  lang: 'The language\'s code for <html lang="...">, e.g. de',
};

// Mustache template variable groups for insert dropdown and reference
const TEMPLATE_VARIABLES = [
  {
    group: "Document",
    vars: [
      { tag: "invoice_number", desc: "Invoice/quote number" },
      { tag: "issue_date", desc: "Formatted issue date" },
      { tag: "due_date", desc: "Formatted due date" },
      { tag: "status", desc: "Document status (draft, sent, paid, etc.)" },
      { tag: "currency", desc: "Currency code (e.g. USD)" },
      { tag: "is_quote", desc: "Boolean, true for quotes and pro forma invoices" },
      { tag: "is_proforma", desc: "Boolean, true for pro forma invoices" },
      { tag: "is_credit_note", desc: "Boolean, true for credit notes" },
      {
        tag: "document_title",
        desc: '"Quote", "Credit note" or "Pro forma invoice", empty on an invoice',
      },
      {
        tag: "corrected_invoice",
        desc: "Section: the invoice a credit note corrects. Inside: {{corrected_invoice.number}}, {{corrected_invoice.date}}, {{corrected_invoice.dated}}",
      },
    ],
  },
  {
    group: "Company",
    vars: [
      { tag: "company.name", desc: "Company name" },
      { tag: "company.logo", desc: "Company logo (data URI or URL)" },
      { tag: "company.email", desc: "Company email" },
      { tag: "company.phone", desc: "Company phone" },
      { tag: "company.address", desc: "Company address (HTML, <br> separated)" },
      { tag: "company.address_inline", desc: "Company address on one line, comma separated" },
      { tag: "company.tax_id", desc: "Company tax/VAT ID" },
      { tag: "company.tax_number", desc: "Tax number from the tax office (Steuernummer)" },
      {
        tag: "company.tax_number_without_vat_id",
        desc: "The same, only for a business in Germany without a VAT ID",
      },
      {
        tag: "tax_registrations",
        desc: "Section: your registration number for each tax charged, e.g. GST and QST. Inside: {{label}}, {{name}}, {{number}}",
      },
      { tag: "company.bank_details", desc: "Bank details (HTML, <br> separated)" },
    ],
  },
  {
    group: "Customer",
    vars: [
      { tag: "customer.name", desc: "Customer name" },
      { tag: "customer.contact_person", desc: "Contact person" },
      { tag: "customer.email", desc: "Customer email" },
      { tag: "customer.phone", desc: "Customer phone" },
      { tag: "customer.address_line1", desc: "Address line 1" },
      { tag: "customer.address_line2", desc: "Address line 2" },
      { tag: "customer.city", desc: "City" },
      { tag: "customer.state", desc: "State/province" },
      { tag: "customer.postal_code", desc: "Postal/ZIP code" },
      { tag: "customer.country", desc: "Country code (ISO)" },
      { tag: "customer.place_lines", desc: "Section: city and country as an address has them" },
      { tag: "customer.tax_id", desc: "Customer tax/VAT ID" },
    ],
  },
  {
    group: "Line Items",
    section: true,
    vars: [
      { tag: "#is_item", desc: "Section: only on an item" },
      { tag: "#is_heading", desc: "Section: only on a heading" },
      { tag: "#is_text", desc: "Section: only on a text" },
      { tag: "#is_subtotal", desc: "Section: only on a subtotal" },
      {
        tag: "description_html",
        desc: "Item description, or the text of any other line, with its Markdown",
      },
      { tag: "description", desc: "The same as typed" },
      { tag: "formatted_quantity", desc: "Formatted quantity" },
      { tag: "quantity", desc: "Raw quantity number" },
      { tag: "unit", desc: "Unit (piece, hour, kg, etc.)" },
      { tag: "unit_price", desc: "Raw unit price number" },
      { tag: "formatted_unit_price", desc: "Formatted unit price" },
      { tag: "tax_rate", desc: "Tax rate percentage" },
      { tag: "tax_label", desc: "Tax as printed, e.g. 20% or GST 5% + QST 9.975%" },
      { tag: "tax_text", desc: "The same with the tax's name, e.g. VAT 20%" },
      { tag: "line_total", desc: "Raw line total number" },
      { tag: "formatted_line_total", desc: "Formatted line total" },
      { tag: "formatted_subtotal", desc: "On a subtotal: what the items above it add up to" },
      {
        tag: "option_label",
        desc: "On an optional line of a quote: Optional, or whether the customer chose it",
      },
      { tag: "#is_optional", desc: "Section: only on an optional line" },
      { tag: "#is_selected", desc: "Section: only on an optional line that is chosen" },
      { tag: "#is_left_out", desc: "Section: only on an optional line that is not chosen" },
    ],
  },
  {
    group: "Custom Fields",
    vars: [
      {
        tag: "custom_fields",
        desc: "Section: your fields on the document, inside the lines those of the line. Inside: {{label}}, {{value}}, {{url}} for a link",
      },
      { tag: "customer.custom_fields", desc: "Section: your fields on the customer" },
    ],
  },
  {
    group: "Totals",
    vars: [
      { tag: "formatted_subtotal", desc: "Formatted subtotal" },
      { tag: "has_discount", desc: "Boolean — true when discount > 0" },
      { tag: "formatted_discount", desc: "Formatted discount amount" },
      {
        tag: "has_subtotal_after_discount",
        desc: "Boolean — true when a document discount is present",
      },
      {
        tag: "formatted_subtotal_after_discount",
        desc: "Net after discount (taxable base)",
      },
      { tag: "formatted_total", desc: "Formatted grand total" },
      {
        tag: "with_all_options",
        desc: "On a quote with options: the total with all of them, in one sentence",
      },
    ],
  },
  {
    group: "Tax Summary",
    section: true,
    vars: [
      { tag: "label", desc: "Tax name (e.g. VAT), in the document's language when it has none" },
      { tag: "name", desc: "Tax name (e.g. VAT)" },
      { tag: "rate", desc: "Tax rate percentage" },
      { tag: "formatted_amount", desc: "Formatted tax amount" },
    ],
  },
  {
    group: "Other",
    vars: [
      { tag: "payment_terms_html", desc: "Payment terms text, with its Markdown" },
      { tag: "payment_terms", desc: "The same as typed" },
      { tag: "notes_html", desc: "Invoice/quote notes, with their Markdown" },
      { tag: "notes", desc: "The same as typed" },
    ],
  },
  {
    group: "Payments",
    vars: [
      { tag: "has_payments", desc: "Boolean — true when any payment has been recorded" },
      { tag: "formatted_amount_paid", desc: "Formatted total amount paid" },
      {
        tag: "has_credit_notes_applied",
        desc: "Boolean: issued credit notes lower what is open",
      },
      { tag: "formatted_credit_notes_applied", desc: "Formatted amount the credit notes take off" },
      { tag: "has_small_difference", desc: "Boolean: a small difference was written off" },
      { tag: "formatted_small_difference", desc: "Formatted small difference written off" },
      {
        tag: "has_deductions",
        desc: "Boolean: payments, discount taken, credit notes or a small difference lower the total",
      },
      { tag: "formatted_open_amount", desc: "Formatted amount still open after all of them" },
      {
        tag: "formatted_balance_due",
        desc: "Formatted balance without the credit notes, for templates without a row for them",
      },
      { tag: "payment_date", desc: "Payment date (inside payments block)" },
      {
        tag: "method_label",
        desc: "Payment method in the document's language (inside payments block)",
      },
      { tag: "method", desc: "Payment method's code (inside payments block)" },
      { tag: "reference", desc: "Payment reference (inside payments block)" },
      { tag: "formatted_amount", desc: "Formatted payment amount (inside payments block)" },
    ],
  },
  {
    group: "Cash Discount",
    vars: [
      {
        tag: "early_payment_offer",
        desc: "The early-payment discount the invoice offers, in one sentence, empty without one",
      },
      {
        tag: "has_cash_discount_applied",
        desc: "Boolean — the early-payment discount was already applied",
      },
      { tag: "formatted_cash_discount_applied", desc: "Formatted discount amount given up" },
    ],
  },
  {
    group: "QR Code (optional)",
    vars: [
      { tag: "qr", desc: "Truthy when QR codes are enabled and the document is published" },
      { tag: "qr.image", desc: 'QR code as a data URI — use as <img src="...">' },
      { tag: "qr.url", desc: "The public share URL the QR code points at" },
      {
        tag: "epc_qr",
        desc: "Truthy when the EPC/SEPA payment QR code is enabled and the invoice can be paid by transfer",
      },
      { tag: "epc_qr.image", desc: 'EPC payment QR code as a data URI — use as <img src="...">' },
    ],
  },
  {
    group: "Labels, in the document's language",
    vars: Object.entries(LABELS).map(([name, desc]) => ({ tag: `labels.${name}`, desc })),
  },
];

function readIframeScroll(win: Window): { x: number; y: number } {
  const el = win.document.scrollingElement;
  return {
    x: el?.scrollLeft ?? win.scrollX,
    y: el?.scrollTop ?? win.scrollY,
  };
}

function writeIframeScroll(win: Window, pos: { x: number; y: number }) {
  win.scrollTo(pos.x, pos.y);
  const el = win.document.scrollingElement;
  if (el) {
    el.scrollLeft = pos.x;
    el.scrollTop = pos.y;
  }
}

/**
 * Live-preview iframe that keeps its scroll position across srcDoc refreshes.
 * Updating `srcDoc` reloads the iframe document (scroll resets to 0); we
 * capture scroll before the attribute changes and restore it on load.
 */
function LivePreviewIframe({ html, title, fit }: { html: string; title: string; fit: boolean }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef({ x: 0, y: 0 });
  const [srcDoc, setSrcDoc] = useState(html);
  const [stageWidth, setStageWidth] = useState(0);
  const [docHeight, setDocHeight] = useState(A4_HEIGHT);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setStageWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (html === srcDoc) return;
    const win = iframeRef.current?.contentWindow;
    if (win && win.document.readyState === "complete") {
      scrollRef.current = readIframeScroll(win);
    }
    setSrcDoc(html);
  }, [html, srcDoc]);

  const restoreScroll = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const pos = scrollRef.current;
    writeIframeScroll(win, pos);
    requestAnimationFrame(() => {
      const next = iframeRef.current?.contentWindow;
      if (next) writeIframeScroll(next, pos);
    });
  }, []);

  const handleLoad = useCallback(() => {
    const measure = () => {
      const height = iframeRef.current?.contentDocument?.documentElement.scrollHeight;
      if (height) setDocHeight(Math.max(A4_HEIGHT, height));
    };
    measure();
    restoreScroll();
    // Safari can get to the fonts of the document only after the load event.
    iframeRef.current?.contentDocument?.fonts.ready.then(measure);
  }, [restoreScroll]);

  // Fit: the whole page width shows, scaled down to the pane (never up), and
  // the pane scrolls. 100%: the page at full size, scrolling inside the frame.
  const scale = fit && stageWidth > 0 ? Math.min(1, stageWidth / A4_WIDTH) : 1;

  return (
    <div ref={stageRef} className={cn("h-full", fit && "overflow-y-auto bg-muted/40 p-3")}>
      {fit ? (
        <div
          className="relative mx-auto overflow-hidden bg-white shadow-sm"
          style={{ width: A4_WIDTH * scale, height: docHeight * scale }}
        >
          <iframe
            ref={iframeRef}
            srcDoc={srcDoc}
            title={title}
            sandbox={DOCUMENT_SANDBOX}
            onLoad={handleLoad}
            className="absolute top-0 left-0 origin-top-left border-0 bg-white"
            style={{ width: A4_WIDTH, height: docHeight, transform: `scale(${scale})` }}
          />
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          srcDoc={srcDoc}
          className="h-full w-full bg-white"
          title={title}
          sandbox={DOCUMENT_SANDBOX}
          onLoad={handleLoad}
        />
      )}
    </div>
  );
}

function TemplateEditor({
  template,
  initial,
  onSave,
  onCancel,
}: {
  template: any;
  /** What a new template starts with, copied from another one. */
  initial?: { name: string; description: string; html_content: string; css_content: string };
  onSave: (data: any) => Promise<void> | void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const source = template ?? initial;
  usePageTrail([
    { label: t("nav.settings"), href: "/settings" },
    { label: t("nav.templates"), href: "/settings/templates" },
    {
      label: template ? template.name || t("templates.edit_template") : t("templates.new_template"),
    },
  ]);
  const [name, setName] = useState(source?.name || "");
  const [description, setDescription] = useState(source?.description || "");
  const [htmlContent, setHtmlContent] = useState(source?.html_content || "");
  const [cssContent] = useState(source?.css_content || "");
  const [saving, setSaving] = useState(false);
  const { dirty } = useDirty({ name, description, htmlContent });

  const save = async () => {
    setSaving(true);
    try {
      await onSave({
        id: template?.id,
        name,
        description,
        html_content: htmlContent,
        css_content: cssContent,
      });
    } finally {
      setSaving(false);
    }
  };
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewFit, setPreviewFit] = usePersistentState("inkvoice-template-preview-fit", true);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const htmlEditorRef = useRef<CodeEditorHandle>(null);
  const [refDialogOpen, setRefDialogOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [testPdfLoading, setTestPdfLoading] = useState(false);

  const isBuiltin = template?.type === "builtin";

  const handleTestPdf = async () => {
    setTestPdfLoading(true);
    try {
      const token = getAuthToken();
      const url = template?.id
        ? `/api/v1/templates/${template.id}/preview`
        : "/api/v1/templates/preview";
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          html_content: htmlContent,
          css_content: cssContent,
        }),
      });
      if (!res.ok) throw new Error(`Preview failed: ${res.status}`);
      const html = await res.text();
      // Open in a new tab via Blob URL so the user can use the browser's
      // print dialog (Cmd/Ctrl+P) to save as PDF without saving the template.
      const blob = new Blob([html], { type: "text/html" });
      const blobUrl = URL.createObjectURL(blob);
      const win = window.open(blobUrl, "_blank");
      // Revoke the URL once the window has had time to load it.
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      if (!win) {
        toast.error(t("templates.test_pdf_failed"));
      }
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setTestPdfLoading(false);
    }
  };

  const handleReset = async () => {
    if (!template?.id) return;
    setResetLoading(true);
    try {
      const res = await api.getBundledTemplate(template.id);
      setHtmlContent(res.data.html_content);
      toast.success(t("templates.reset_done"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setResetLoading(false);
      setResetConfirmOpen(false);
    }
  };

  const insertVariable = (tag: string, group?: { section?: boolean; group: string }) => {
    setTimeout(() => {
      let snippet: string;
      if (tag.endsWith("_html")) {
        snippet = `{{{${tag}}}}`;
      } else if (group?.group === "Line Items") {
        snippet = `{{${tag}}}`;
      } else if (group?.group === "Tax Summary") {
        snippet = `{{${tag}}}`;
      } else if (tag === "company.logo") {
        snippet = `{{#company.logo}}<img src="{{company.logo}}" alt="" style="max-height:60px;">{{/company.logo}}`;
      } else if (tag === "tax_registrations") {
        snippet = `{{#tax_registrations}}<div>{{label}}: {{number}}</div>{{/tax_registrations}}`;
      } else if (tag.endsWith("custom_fields")) {
        snippet = `{{#${tag}}}<div>{{label}}{{labels.colon}} {{value}}</div>{{/${tag}}}`;
      } else if (tag === "qr") {
        snippet = `{{#qr}}<img src="{{qr.image}}" alt="" style="width:25mm;height:25mm">{{/qr}}`;
      } else if (tag === "epc_qr") {
        snippet = `{{#epc_qr}}<img src="{{epc_qr.image}}" alt="" style="width:25mm;height:25mm">{{/epc_qr}}`;
      } else if (tag === "has_discount") {
        snippet = `{{#has_discount}}...{{/has_discount}}`;
      } else if (tag === "has_subtotal_after_discount") {
        snippet = `{{#has_subtotal_after_discount}}...{{/has_subtotal_after_discount}}`;
      } else if (tag === "is_quote") {
        snippet = `{{#is_quote}}...{{/is_quote}}`;
      } else if (tag === "is_credit_note") {
        snippet = `{{#is_credit_note}}...{{/is_credit_note}}`;
      } else if (tag === "document_title") {
        snippet = `{{document_title}}{{^document_title}}Invoice{{/document_title}}`;
      } else if (tag === "corrected_invoice") {
        snippet = `{{#corrected_invoice}}For invoice {{corrected_invoice.number}}{{/corrected_invoice}}`;
      } else {
        snippet = `{{${tag}}}`;
      }
      htmlEditorRef.current?.insertAtCursor(snippet);
    }, 0);
  };

  // Live preview with debounce
  useEffect(() => {
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
    }

    previewTimerRef.current = setTimeout(async () => {
      if (!htmlContent.trim()) {
        setPreviewHtml("");
        return;
      }

      setPreviewLoading(true);
      try {
        const token = getAuthToken();
        const url = template?.id
          ? `/api/v1/templates/${template.id}/preview`
          : "/api/v1/templates/preview";

        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            html_content: htmlContent,
            css_content: cssContent,
          }),
        });
        const html = await res.text();
        setPreviewHtml(html);
      } catch {
        // Fallback to raw HTML
        const fullHtml = cssContent ? `<style>${cssContent}</style>${htmlContent}` : htmlContent;
        setPreviewHtml(fullHtml);
      } finally {
        setPreviewLoading(false);
      }
    }, 600);

    return () => {
      if (previewTimerRef.current) {
        clearTimeout(previewTimerRef.current);
      }
    };
  }, [htmlContent, cssContent, template?.id]);

  return (
    <div className="space-y-4 h-[calc(100vh-7rem)] flex flex-col">
      <FormHeader
        sticky={false}
        className="mb-0 shrink-0"
        title={template ? t("templates.edit_template") : t("templates.new_template")}
        actions={
          <>
            {isBuiltin && (
              <Button variant="outline" onClick={() => setResetConfirmOpen(true)}>
                <RotateCcw className="h-4 w-4" /> {t("templates.reset_to_default")}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={handleTestPdf}
              disabled={testPdfLoading || !htmlContent.trim()}
            >
              <FileText className="h-4 w-4" />
              {testPdfLoading ? t("templates.test_pdf_loading") : t("templates.test_pdf")}
            </Button>
            <Button variant="outline" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </>
        }
      />

      <UnsavedChangesPrompt when={dirty && !saving} />

      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title={t("templates.reset_to_default")}
        description={t("templates.reset_confirm_description")}
        confirmLabel={t("templates.reset_to_default")}
        onConfirm={handleReset}
        loading={resetLoading}
      />

      {/* Name & Description */}
      <div className="grid grid-cols-2 gap-4 shrink-0">
        <FormField label={t("templates.name")} required>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("templates.name_placeholder")}
          />
        </FormField>
        <FormField label={t("templates.description")}>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("templates.description_placeholder")}
          />
        </FormField>
      </div>

      {/* Editor + Preview split */}
      <div className="grid grid-cols-2 gap-4 flex-1 min-h-0">
        {/* Editor side */}
        <div className="flex flex-col min-h-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t("templates.html_mustache")}
            </span>

            <div className="flex-1" />

            {/* Insert Variable dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger className="inline-flex items-center justify-center gap-1 rounded-md border border-input bg-background px-2.5 py-1 text-xs font-medium shadow-xs hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors">
                {t("templates.insert_variable")}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto !w-72">
                {TEMPLATE_VARIABLES.map((group, gi) => (
                  <React.Fragment key={group.group}>
                    {gi > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuGroup>
                      <DropdownMenuLabel className="text-xs">{group.group}</DropdownMenuLabel>
                      {group.vars.map((v) => (
                        <DropdownMenuItem
                          key={v.tag}
                          className="text-xs gap-2 justify-between"
                          onClick={() => insertVariable(v.tag, group)}
                        >
                          <code className="bg-muted px-1 rounded text-[11px]">
                            {"{{"}
                            {v.tag}
                            {"}}"}
                          </code>
                          <span className="text-muted-foreground truncate ml-1">{v.desc}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  </React.Fragment>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Variable Reference dialog */}
            <Button
              variant="ghost"
              size="sm"
              className="text-xs gap-1"
              onClick={() => setRefDialogOpen(true)}
            >
              <BookOpen className="h-3.5 w-3.5" />
              {t("templates.variable_reference")}
            </Button>
            <Dialog open={refDialogOpen} onOpenChange={setRefDialogOpen}>
              <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-3xl">
                <DialogHeader>
                  <DialogTitle>{t("templates.variable_reference")}</DialogTitle>
                </DialogHeader>
                <div className="space-y-5 text-sm">
                  <p className="text-muted-foreground">{t("templates.variable_reference_desc")}</p>
                  {TEMPLATE_VARIABLES.map((group) => (
                    <div key={group.group}>
                      <h3 className="font-semibold mb-2">{group.group}</h3>
                      {group.section && (
                        <p className="text-xs text-muted-foreground mb-2">
                          {group.group === "Line Items"
                            ? t("templates.line_items_hint")
                            : t("templates.tax_summary_hint")}
                        </p>
                      )}
                      <div className="border rounded-md overflow-hidden">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="bg-muted/50 border-b">
                              <th className="text-left px-3 py-1.5 font-medium">
                                {t("templates.variable_tag")}
                              </th>
                              <th className="text-left px-3 py-1.5 font-medium">
                                {t("templates.description")}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {group.vars.map((v) => (
                              <tr key={v.tag} className="border-b last:border-0">
                                <td className="px-3 py-1.5">
                                  <code className="bg-muted px-1.5 py-0.5 rounded text-[11px]">
                                    {v.tag.endsWith("_html") ? "{{{" : "{{"}
                                    {v.tag}
                                    {v.tag.endsWith("_html") ? "}}}" : "}}"}
                                  </code>
                                </td>
                                <td className="px-3 py-1.5 text-muted-foreground">{v.desc}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                  <div>
                    <h3 className="font-semibold mb-2">{t("templates.mustache_syntax")}</h3>
                    <div className="space-y-2 text-xs text-muted-foreground">
                      <p>
                        <code className="bg-muted px-1.5 py-0.5 rounded">{"{{variable}}"}</code> —{" "}
                        {t("templates.syntax_output")}
                      </p>
                      <p>
                        <code className="bg-muted px-1.5 py-0.5 rounded">{"{{{variable}}}"}</code> —{" "}
                        {t("templates.syntax_unescaped")}
                      </p>
                      <p>
                        <code className="bg-muted px-1.5 py-0.5 rounded">
                          {"{{#section}}...{{/section}}"}
                        </code>{" "}
                        — {t("templates.syntax_section")}
                      </p>
                      <p>
                        <code className="bg-muted px-1.5 py-0.5 rounded">
                          {"{{^section}}...{{/section}}"}
                        </code>{" "}
                        — {t("templates.syntax_inverted")}
                      </p>
                    </div>
                  </div>
                </div>
                <DialogFooter showCloseButton />
              </DialogContent>
            </Dialog>
          </div>

          <div className="flex-1 mt-2 min-h-0">
            <CodeEditor
              ref={htmlEditorRef}
              value={htmlContent}
              onChange={setHtmlContent}
              language="html"
              className="h-full"
            />
          </div>
        </div>

        {/* Preview side */}
        <div className="flex flex-col min-h-0">
          <div className="flex flex-wrap items-center gap-2 min-h-8 mb-2">
            <Eye className="h-4 w-4 text-muted-foreground" />
            <span className="text-xs font-medium text-muted-foreground">
              {t("templates.live_preview")}
            </span>
            {previewLoading && (
              <div
                className="h-3 w-3 border-2 border-primary border-t-transparent rounded-full animate-spin"
                role="status"
                aria-label={t("common.loading")}
              />
            )}
            <fieldset
              aria-label={t("templates.preview_size")}
              className="ml-auto flex rounded-md border border-border p-0.5"
            >
              {[
                { fit: true, label: t("templates.preview_fit") },
                { fit: false, label: t("templates.preview_actual") },
              ].map((option) => (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={previewFit === option.fit}
                  onClick={() => setPreviewFit(option.fit)}
                  className={cn(
                    "rounded-sm px-2 py-0.5 text-xs transition-colors",
                    previewFit === option.fit
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </fieldset>
          </div>
          <div className="flex-1 border rounded-lg overflow-hidden bg-card min-h-0">
            {previewHtml ? (
              <LivePreviewIframe
                html={previewHtml}
                title={t("templates.live_preview")}
                fit={previewFit}
              />
            ) : (
              <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                {t("templates.start_typing")}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
