import { getDb } from "../database/connection";
import type { Invoice, OperationKind } from "../types/invoice";
import { discountOffer } from "./discount-offer";
import { documentFormats, earlyPaymentOffer } from "./document-words";
import { getAllSettings } from "./settings.service";

// What an invoice of a business in France has to say: what it bills, the fixed
// sum for recovery costs, the penalties for paying late, and the discount for
// paying early or that there is none. The business saves the texts in the
// settings, and an invoice keeps the ones it was issued with. An invoice from
// before has none.

export interface FrenchNotes {
  recovery_costs: string;
  late_payment: string;
  early_payment: string;
  /**
   * With an offer on an invoice with VAT: whoever takes the discount deducts
   * only the VAT on what they pay. With it the business needs no credit note
   * for the discount (BOI-TVA-DED-40-10-20 § 100).
   */
  discount_vat?: string;
}

/** What an invoice from France says about itself: the notes, once they are switched on, and what it bills. */
export interface FrenchDetails {
  notes: FrenchNotes | null;
  operation: OperationKind | null;
}

type NotedInvoice = Pick<Invoice, "id" | "status" | "currency" | "operation_kind" | "french_notes">;

const readInvoice = (id: string) =>
  getDb().query("SELECT * FROM invoices WHERE id = ?").get(id) as Invoice;

const isOperation = (value: string | undefined): value is OperationKind =>
  value === "services" || value === "goods" || value === "both";

/** What an invoice gets when it is issued now, null outside France and before anything is saved. */
function detailsAtIssue(invoice: Invoice): FrenchDetails | null {
  const settings = getAllSettings();
  if (settings.company_country?.toUpperCase() !== "FR") return null;
  const text = (key: string) => settings[key]?.trim() ?? "";
  const offer = discountOffer(invoice);
  const formats = documentFormats(invoice.currency, settings, "fr", "fr");
  const notes: FrenchNotes | null =
    settings.french_notes_enabled === "true"
      ? {
          recovery_costs: text("french_note_recovery_costs"),
          late_payment: text("french_note_late_payment"),
          early_payment: offer
            ? earlyPaymentOffer(invoice, offer, "fr", formats)
            : text("french_note_no_discount"),
          ...(offer && invoice.tax_total > 0 && { discount_vat: text("french_note_discount_vat") }),
        }
      : null;
  const usual = settings.french_operation_kind;
  const operation = invoice.operation_kind ?? (isOperation(usual) ? usual : null);
  return notes || operation ? { notes, operation } : null;
}

/** Stores what an invoice that is being issued says. Its discount offer has to be stored by then. */
export function storeFrenchNotes(invoiceId: string): void {
  const details = detailsAtIssue(readInvoice(invoiceId));
  if (!details) return;
  // Without the notes that is "null", which still says that the invoice went out from France.
  getDb().run("UPDATE invoices SET french_notes = ?, operation_kind = ? WHERE id = ?", [
    JSON.stringify(details.notes),
    details.operation,
    invoiceId,
  ]);
}

/** What an invoice bills, in the words of the CGI (annexe II, art. 242 nonies A, I, 8° bis). */
const OPERATIONS: Record<OperationKind, string> = {
  services: "Nature des opérations : prestations de services",
  goods: "Nature des opérations : livraisons de biens",
  both: "Nature des opérations : livraisons de biens et prestations de services",
};

/**
 * The lines for the paper of an invoice, under its payment terms. An offer for
 * paying early stands there already. A credit note asks for no money, so it only
 * says what it bills.
 */
export function printedFrenchNotes(
  type: Invoice["type"],
  details: FrenchDetails | null | undefined,
  offers: boolean,
): string[] {
  const notes = type === "credit_note" ? null : details?.notes;
  return [
    details?.operation && OPERATIONS[details.operation],
    notes?.recovery_costs,
    notes?.late_payment,
    offers ? notes?.discount_vat : notes?.early_payment,
  ].filter((line): line is string => !!line);
}

/** What an invoice says; for a draft, what it would. */
export function frenchDetails(invoiceId: string): FrenchDetails | null {
  const invoice: NotedInvoice = readInvoice(invoiceId);
  if (invoice.status === "draft") return detailsAtIssue(invoice as Invoice);
  if (!invoice.french_notes) return null;
  return { notes: JSON.parse(invoice.french_notes), operation: invoice.operation_kind };
}
