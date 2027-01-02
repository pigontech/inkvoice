import type { DiscountOffer, Invoice } from "../types/invoice";
import { countryCode as codeOfCountry } from "../utils/country";
import { formatCurrency, formatNumber } from "../utils/currency";
import { formatDateStr } from "../utils/date";
import {
  countryCode,
  type DocumentLanguage,
  EU,
  type TaxedBusiness,
  taxIdName,
  taxName,
} from "../utils/tax-name";

/**
 * The words of invoices, credit notes, quotes and pro forma invoices in each language. The paper,
 * the emails and the customer's page call the same thing by the same name:
 * the emails take theirs from here, a test compares the page's.
 *
 * A new word for the built-in templates goes into every language here, and
 * the templates print it as {{labels.<name>}}.
 */

export type DocumentKind = "invoice" | "credit_note" | "quote" | "proforma";

interface DocumentWords {
  kinds: Record<DocumentKind, string>;
  issue_dates: Record<DocumentKind, string>;
  view_online: Record<DocumentKind, string>;
  /** Before the number of a document. */
  number: string;
  issued: string;
  due_date: string;
  valid_until: string;
  /** Over the invoice a credit note corrects, and that one's date. */
  corrected_invoice: string;
  dated: string;
  service_date: string;
  service_period: string;
  /** The end of a period, after its start. */
  until: string;
  from: string;
  bill_to: string;
  phone: string;
  tax_number: string;
  /** The tax a new installation comes with, which is called "No Tax". */
  no_tax: string;
  /** In front of the temporary number of a draft. */
  draft: string;
  /** A custom field with a tick. */
  yes: string;
  /** Under an item of a quote that the customer can take or leave, and what they did. */
  option: string;
  option_chosen: string;
  option_not_chosen: string;
  /** Under the total of a quote, which leaves the options out. */
  with_all_options: string;
  /** Under the title of a pro forma invoice. */
  not_an_invoice: string;
  /** Under its totals, where it doesn't show the tax in them (see `hidesTax`). */
  tax_on_invoice: string;
  /** Your number for one tax, such as "GST No.". */
  registration: string;
  amounts_in: string;
  description: string;
  quantity: string;
  unit: string;
  unit_price: string;
  unit_price_net: string;
  line_total: string;
  line_total_net: string;
  subtotal: string;
  total_net: string;
  discount: string;
  subtotal_after_discount: string;
  total: string;
  total_gross: string;
  early_payment_discount: string;
  /** What an invoice offers for paying early, in percent or as an amount. */
  early_payment_percentage: string;
  early_payment_amount: string;
  /** What that comes to now, where a customer reads what to pay. */
  early_payment_now: string;
  early_payment_discount_applied: string;
  amount_paid: string;
  credit_notes: string;
  balance_adjustment: string;
  amount_due: string;
  payments_received: string;
  date: string;
  method: string;
  reference: string;
  amount: string;
  payment_terms: string;
  bank_details: string;
  pay_by_transfer: string;
  payment_code: string;
  scan_to_pay: string;
  scan_to_pay_hint: string;
  notes: string;
  view_online_short: string;
  view_online_hint: string;
  /** What stands between a label and its value; French puts a space before it. */
  colon: string;
  /** The ways to pay. */
  methods: Record<string, string>;
}

export const DOCUMENT_WORDS: Record<DocumentLanguage, DocumentWords> = {
  en: {
    kinds: {
      invoice: "Invoice",
      credit_note: "Credit note",
      quote: "Quote",
      proforma: "Pro forma invoice",
    },
    issue_dates: {
      invoice: "Invoice date",
      credit_note: "Credit note date",
      quote: "Quote date",
      proforma: "Date",
    },
    view_online: {
      invoice: "View this invoice online",
      credit_note: "View this credit note online",
      quote: "View this quote online",
      proforma: "View this pro forma invoice online",
    },
    number: "No.",
    issued: "Issued",
    due_date: "Due date",
    valid_until: "Valid until",
    corrected_invoice: "For invoice",
    dated: "dated {date}",
    service_date: "Service date",
    service_period: "Service period",
    until: "to {date}",
    from: "From",
    bill_to: "Bill to",
    phone: "Phone",
    tax_number: "Tax number",
    no_tax: "No Tax",
    draft: "DRAFT",
    yes: "Yes",
    option: "Optional",
    option_chosen: "Optional, chosen",
    option_not_chosen: "Optional, not chosen",
    with_all_options: "With all options: {total}",
    not_an_invoice: "This is a pro forma invoice, not a VAT or tax invoice.",
    tax_on_invoice: "The total includes tax. The invoice will show it separately.",
    registration: "{name} No.",
    amounts_in: "All amounts in {currency}",
    description: "Description",
    quantity: "Qty",
    unit: "Unit",
    unit_price: "Unit price",
    unit_price_net: "Unit price (net)",
    line_total: "Amount",
    line_total_net: "Total (net)",
    subtotal: "Subtotal",
    total_net: "Total (excl. tax)",
    discount: "Discount",
    subtotal_after_discount: "Subtotal after discount",
    total: "Total",
    total_gross: "Total (incl. tax)",
    early_payment_discount: "Early payment discount",
    early_payment_percentage: "{value}% discount if you pay by {date}: {reduced} instead of {full}",
    early_payment_amount: "{value} discount if you pay by {date}: {reduced} instead of {full}",
    early_payment_now: "{reduced} until {date}, then {open}",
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
    bank_details: "Bank details",
    pay_by_transfer: "Payment by transfer to the following bank account",
    payment_code: "SEPA payment QR code",
    scan_to_pay: "Scan to pay",
    scan_to_pay_hint: "Scan this code with your banking app to pre-fill the transfer.",
    notes: "Notes",
    view_online_short: "View online",
    view_online_hint: "Scan the QR code to open the up-to-date version.",
    colon: ":",
    methods: {
      bank_transfer: "Bank transfer",
      cash: "Cash",
      card: "Card",
      check: "Check",
      direct_debit: "Direct debit",
      credit: "Customer credit",
      paypal: "PayPal",
      other: "Other",
    },
  },
  tr: {
    kinds: {
      invoice: "Fatura",
      credit_note: "Alacak dekontu",
      quote: "Teklif",
      proforma: "Proforma fatura",
    },
    issue_dates: {
      invoice: "Fatura tarihi",
      credit_note: "Alacak dekontu tarihi",
      quote: "Teklif tarihi",
      proforma: "Tarih",
    },
    view_online: {
      invoice: "Bu faturayı çevrimiçi görüntüleyin",
      credit_note: "Bu alacak dekontunu çevrimiçi görüntüleyin",
      quote: "Bu teklifi çevrimiçi görüntüleyin",
      proforma: "Bu proforma faturayı çevrimiçi görüntüleyin",
    },
    number: "No",
    issued: "Düzenleme tarihi",
    due_date: "Son ödeme tarihi",
    valid_until: "Geçerlilik tarihi",
    corrected_invoice: "İlgili fatura",
    dated: "({date})",
    service_date: "Teslim/hizmet tarihi",
    service_period: "Hizmet dönemi",
    until: "- {date}",
    from: "Düzenleyen",
    bill_to: "Müşteri",
    phone: "Telefon",
    tax_number: "Vergi numarası",
    no_tax: "Vergi yok",
    draft: "TASLAK",
    yes: "Evet",
    option: "İsteğe bağlı",
    option_chosen: "İsteğe bağlı, seçildi",
    option_not_chosen: "İsteğe bağlı, seçilmedi",
    with_all_options: "Tüm seçeneklerle: {total}",
    not_an_invoice: "Bu belge proforma faturadır, fatura yerine geçmez.",
    tax_on_invoice: "Toplam tutara vergi dahildir. Vergi, faturada ayrıca gösterilir.",
    registration: "{name} numarası",
    amounts_in: "Tüm tutarlar {currency} cinsindendir",
    description: "Açıklama",
    quantity: "Miktar",
    unit: "Birim",
    unit_price: "Birim fiyat",
    unit_price_net: "Birim fiyat (net)",
    line_total: "Tutar",
    line_total_net: "Toplam (net)",
    subtotal: "Ara toplam",
    total_net: "Toplam (vergi hariç)",
    discount: "İndirim",
    subtotal_after_discount: "İndirim sonrası ara toplam",
    total: "Toplam",
    total_gross: "Toplam (vergi dahil)",
    early_payment_discount: "Erken ödeme indirimi",
    early_payment_percentage:
      "En geç {date} tarihinde öderseniz %{value} erken ödeme indirimi: {full} yerine {reduced}",
    early_payment_amount:
      "En geç {date} tarihinde öderseniz {value} erken ödeme indirimi: {full} yerine {reduced}",
    early_payment_now: "{date} tarihine kadar (o gün dahil) {reduced}, sonra {open}",
    early_payment_discount_applied: "Uygulanan erken ödeme indirimi",
    amount_paid: "Ödenen tutar",
    credit_notes: "Alacak dekontları",
    balance_adjustment: "Bakiye düzeltmesi",
    amount_due: "Ödenecek tutar",
    payments_received: "Alınan ödemeler",
    date: "Tarih",
    method: "Ödeme yöntemi",
    reference: "Referans",
    amount: "Tutar",
    payment_terms: "Ödeme koşulları",
    bank_details: "Banka bilgileri",
    pay_by_transfer: "Ödeme için banka hesabı",
    payment_code: "SEPA ödeme QR kodu",
    scan_to_pay: "Ödemek için okutun",
    scan_to_pay_hint: "Bu kodu bankacılık uygulamanızla okutun, havale bilgileri hazır gelsin.",
    notes: "Notlar",
    view_online_short: "Çevrimiçi görüntüleyin",
    view_online_hint: "Güncel sürümü açmak için QR kodu okutun.",
    colon: ":",
    methods: {
      bank_transfer: "Banka transferi",
      cash: "Nakit",
      card: "Kredi kartı",
      check: "Çek",
      direct_debit: "Otomatik ödeme",
      credit: "Alacak bakiyesi",
      paypal: "PayPal",
      other: "Diğer",
    },
  },
  de: {
    kinds: {
      invoice: "Rechnung",
      credit_note: "Rechnungskorrektur",
      quote: "Angebot",
      proforma: "Proforma-Rechnung",
    },
    issue_dates: {
      invoice: "Rechnungsdatum",
      credit_note: "Datum",
      quote: "Angebotsdatum",
      proforma: "Datum",
    },
    view_online: {
      invoice: "Diese Rechnung online ansehen",
      credit_note: "Diese Rechnungskorrektur online ansehen",
      quote: "Dieses Angebot online ansehen",
      proforma: "Diese Proforma-Rechnung online ansehen",
    },
    number: "Nr.",
    issued: "Ausgestellt am",
    due_date: "Fällig am",
    valid_until: "Gültig bis",
    corrected_invoice: "Zur Rechnung",
    dated: "vom {date}",
    service_date: "Leistungsdatum",
    service_period: "Leistungszeitraum",
    until: "bis {date}",
    from: "Absender",
    bill_to: "Empfänger",
    phone: "Telefon",
    tax_number: "Steuernr.",
    no_tax: "Ohne Steuer",
    draft: "ENTWURF",
    yes: "Ja",
    option: "Optional",
    option_chosen: "Optional, gewählt",
    option_not_chosen: "Optional, nicht gewählt",
    with_all_options: "Mit allen Optionen: {total}",
    not_an_invoice: "Dies ist eine Proforma-Rechnung und keine Rechnung im steuerlichen Sinn.",
    tax_on_invoice:
      "Im Gesamtbetrag ist die Steuer enthalten. Erst die Rechnung weist sie gesondert aus.",
    registration: "{name}-Nr.",
    amounts_in: "Alle Beträge in {currency}",
    description: "Beschreibung",
    quantity: "Menge",
    unit: "Einheit",
    unit_price: "Einzelpreis",
    unit_price_net: "Einzelpreis (netto)",
    line_total: "Betrag",
    line_total_net: "Gesamt (netto)",
    subtotal: "Zwischensumme",
    total_net: "Gesamt (netto)",
    discount: "Rabatt",
    subtotal_after_discount: "Netto nach Rabatt",
    total: "Gesamtbetrag",
    total_gross: "Gesamt (brutto)",
    early_payment_discount: "Skonto",
    early_payment_percentage:
      "{value} % Skonto, wenn Sie bis zum {date} zahlen: {reduced} statt {full}",
    early_payment_amount: "{value} Skonto, wenn Sie bis zum {date} zahlen: {reduced} statt {full}",
    early_payment_now: "{reduced} bis zum {date}, danach {open}",
    early_payment_discount_applied: "Skonto abgezogen",
    amount_paid: "Bezahlter Betrag",
    credit_notes: "Rechnungskorrekturen",
    balance_adjustment: "Ausgleich Restbetrag",
    amount_due: "Offener Betrag",
    payments_received: "Erhaltene Zahlungen",
    date: "Datum",
    method: "Zahlungsart",
    reference: "Referenz",
    amount: "Betrag",
    payment_terms: "Zahlungsbedingungen",
    bank_details: "Bankverbindung",
    pay_by_transfer: "Zahlung per Überweisung auf folgendes Bankkonto",
    payment_code: "SEPA-Zahlungs-QR-Code",
    scan_to_pay: "Zum Bezahlen scannen",
    scan_to_pay_hint:
      "Scannen Sie diesen Code mit Ihrer Banking-App, um die Überweisung vorauszufüllen.",
    notes: "Anmerkungen",
    view_online_short: "Online ansehen",
    view_online_hint: "QR-Code scannen, um die aktuelle Version zu öffnen.",
    colon: ":",
    methods: {
      bank_transfer: "Überweisung",
      cash: "Bar",
      card: "Karte",
      check: "Scheck",
      direct_debit: "Lastschrift",
      credit: "Guthaben",
      paypal: "PayPal",
      other: "Sonstige",
    },
  },
  es: {
    kinds: {
      invoice: "Factura",
      credit_note: "Nota de crédito",
      quote: "Presupuesto",
      proforma: "Factura proforma",
    },
    issue_dates: {
      invoice: "Fecha de la factura",
      credit_note: "Fecha de la nota de crédito",
      quote: "Fecha del presupuesto",
      proforma: "Fecha",
    },
    view_online: {
      invoice: "Ver esta factura en línea",
      credit_note: "Ver esta nota de crédito en línea",
      quote: "Ver este presupuesto en línea",
      proforma: "Ver esta factura proforma en línea",
    },
    number: "N.º",
    issued: "Fecha de emisión",
    due_date: "Fecha de vencimiento",
    valid_until: "Válido hasta",
    corrected_invoice: "Factura rectificada",
    dated: "del {date}",
    service_date: "Fecha de la operación",
    service_period: "Periodo de servicio",
    until: "al {date}",
    from: "Emisor",
    bill_to: "Cliente",
    phone: "Teléfono",
    tax_number: "Número fiscal",
    no_tax: "Sin impuestos",
    draft: "BORRADOR",
    yes: "Sí",
    option: "Opcional",
    option_chosen: "Opcional, elegido",
    option_not_chosen: "Opcional, no elegido",
    with_all_options: "Con todas las opciones: {total}",
    not_an_invoice:
      "Este documento es una factura proforma sin validez fiscal y no sustituye a la factura.",
    tax_on_invoice: "El total incluye impuestos. La factura los mostrará por separado.",
    registration: "N.º de {name}",
    amounts_in: "Todos los importes en {currency}",
    description: "Descripción",
    quantity: "Cant.",
    unit: "Unidad",
    unit_price: "Precio unitario",
    unit_price_net: "Precio unitario (neto)",
    line_total: "Importe",
    line_total_net: "Total (neto)",
    subtotal: "Subtotal",
    total_net: "Total (sin impuestos)",
    discount: "Descuento",
    subtotal_after_discount: "Subtotal tras descuento",
    total: "Total",
    total_gross: "Total (con impuestos)",
    early_payment_discount: "Descuento por pronto pago",
    early_payment_percentage:
      "Descuento por pronto pago del {value} % si paga a más tardar el {date}: {reduced} en lugar de {full}",
    early_payment_amount:
      "Descuento por pronto pago de {value} si paga a más tardar el {date}: {reduced} en lugar de {full}",
    early_payment_now: "{reduced} hasta el {date} inclusive, después {open}",
    early_payment_discount_applied: "Descuento por pronto pago aplicado",
    amount_paid: "Importe pagado",
    credit_notes: "Notas de crédito",
    balance_adjustment: "Ajuste de saldo",
    amount_due: "Importe pendiente",
    payments_received: "Pagos recibidos",
    date: "Fecha",
    method: "Forma de pago",
    reference: "Referencia",
    amount: "Importe",
    payment_terms: "Condiciones de pago",
    bank_details: "Datos bancarios",
    pay_by_transfer: "Pago por transferencia a la siguiente cuenta bancaria",
    payment_code: "Código QR de pago SEPA",
    scan_to_pay: "Escanee para pagar",
    scan_to_pay_hint:
      "Escanee este código con la aplicación de su banco para rellenar la transferencia.",
    notes: "Notas",
    view_online_short: "Ver en línea",
    view_online_hint: "Escanee el código QR para abrir la versión actualizada.",
    colon: ":",
    methods: {
      bank_transfer: "Transferencia bancaria",
      cash: "Efectivo",
      card: "Tarjeta",
      check: "Cheque",
      direct_debit: "Adeudo directo",
      credit: "Saldo a favor",
      paypal: "PayPal",
      other: "Otro",
    },
  },
  fr: {
    kinds: {
      invoice: "Facture",
      credit_note: "Avoir",
      quote: "Devis",
      proforma: "Facture pro forma",
    },
    issue_dates: {
      invoice: "Date de la facture",
      credit_note: "Date de l'avoir",
      quote: "Date du devis",
      proforma: "Date",
    },
    view_online: {
      invoice: "Voir cette facture en ligne",
      credit_note: "Voir cet avoir en ligne",
      quote: "Voir ce devis en ligne",
      proforma: "Voir cette facture pro forma en ligne",
    },
    number: "N°",
    issued: "Date d'émission",
    due_date: "Date d'échéance",
    valid_until: "Valable jusqu'au",
    corrected_invoice: "Facture concernée",
    dated: "du {date}",
    service_date: "Date de l'opération",
    service_period: "Période de prestation",
    until: "au {date}",
    from: "Émetteur",
    bill_to: "Client",
    phone: "Téléphone",
    tax_number: "Numéro fiscal",
    no_tax: "Sans taxe",
    draft: "BROUILLON",
    yes: "Oui",
    option: "En option",
    option_chosen: "En option, retenu",
    option_not_chosen: "En option, non retenu",
    with_all_options: "Avec toutes les options : {total}",
    not_an_invoice: "Ce document est une facture pro forma et ne vaut pas facture.",
    tax_on_invoice: "Le total comprend la taxe, qui sera indiquée séparément sur la facture.",
    registration: "Numéro de {name}",
    amounts_in: "Tous les montants sont en {currency}",
    description: "Description",
    quantity: "Qté",
    unit: "Unité",
    unit_price: "Prix unitaire HT",
    unit_price_net: "Prix unitaire HT",
    line_total: "Montant HT",
    line_total_net: "Total HT",
    subtotal: "Sous-total",
    total_net: "Total HT",
    discount: "Remise",
    subtotal_after_discount: "Sous-total après remise",
    total: "Total",
    total_gross: "Total TTC",
    early_payment_discount: "Escompte pour paiement anticipé",
    early_payment_percentage:
      "Escompte de {value} % si vous payez au plus tard le {date} : {reduced} au lieu de {full}",
    early_payment_amount:
      "Escompte de {value} si vous payez au plus tard le {date} : {reduced} au lieu de {full}",
    early_payment_now: "{reduced} jusqu'au {date} inclus, puis {open}",
    early_payment_discount_applied: "Escompte pour paiement anticipé déduit",
    amount_paid: "Montant payé",
    credit_notes: "Avoirs",
    balance_adjustment: "Ajustement du solde",
    amount_due: "Montant dû",
    payments_received: "Paiements reçus",
    date: "Date",
    method: "Mode de paiement",
    reference: "Référence",
    amount: "Montant",
    payment_terms: "Conditions de paiement",
    bank_details: "Coordonnées bancaires",
    pay_by_transfer: "Paiement par virement sur le compte bancaire suivant",
    payment_code: "QR code de paiement SEPA",
    scan_to_pay: "Scannez pour payer",
    scan_to_pay_hint:
      "Scannez ce code avec votre application bancaire pour préremplir le virement.",
    notes: "Notes",
    view_online_short: "Voir en ligne",
    view_online_hint: "Scannez le QR code pour ouvrir la version à jour.",
    colon: "\u00a0:",
    methods: {
      bank_transfer: "Virement bancaire",
      cash: "Espèces",
      card: "Carte",
      check: "Chèque",
      direct_debit: "Prélèvement",
      credit: "Crédit client",
      paypal: "PayPal",
      other: "Autre",
    },
  },
};

/** The language documents and emails for a locale such as "de-DE" are in: English when there is none. */
export function documentLanguage(locale: string | null | undefined): DocumentLanguage {
  const language = (locale || "en").slice(0, 2).toLowerCase();
  return Object.hasOwn(DOCUMENT_WORDS, language) ? (language as DocumentLanguage) : "en";
}

/** The text of a subtotal between the lines that nobody gave one. */
export const subtotalText = (locale: string | null | undefined) =>
  DOCUMENT_WORDS[documentLanguage(locale)].subtotal;

/** Whether it is that text in one of the languages: it then prints in the one of its document. */
export const isSubtotalText = (text: string) =>
  Object.values(DOCUMENT_WORDS).some((words) => words.subtotal === text);

/** A pattern from the lists with its {name}, {date} or {currency} in place. */
export function fill(pattern: string, values: Record<string, string>): string {
  return pattern.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

type Words = Omit<DocumentWords, "kinds" | "issue_dates" | "view_online" | "methods"> & {
  /** The tax the business charges, such as "VAT". */
  tax: string;
  /** Yours, the customer's under their address, and the customer's anywhere else. */
  tax_id: string;
  customer_tax_id: string;
  customer_tax_id_full: string;
};

/**
 * What an invoice from Türkiye says under its title: there the legal document
 * is one of these, which Inkvoice does not make. Turkish documents only.
 */
const NOT_AN_E_DOCUMENT =
  "Bu belge e-Fatura, e-Arşiv Fatura veya e-Serbest Meslek Makbuzu yerine geçmez.";

const ENGLISH_BEFORE: Partial<Words> = {
  tax: "Tax",
  tax_id: "Tax ID",
  customer_tax_id: "Tax ID",
  customer_tax_id_full: "Customer tax ID",
  due_date: "Due",
  bill_to: "Bill To",
  unit_price: "Unit Price",
  amount_paid: "Amount Paid",
  amount_due: "Balance Due",
  payment_terms: "Payment Terms",
};

/**
 * What the built-in templates said before documents had a language, each in
 * its own words. A document that went out then keeps them. Never change or
 * extend these.
 */
const WORDS_BEFORE: Record<string, { language: DocumentLanguage; words: Partial<Words> }> = {
  Inkvoice: {
    language: "en",
    words: {
      ...ENGLISH_BEFORE,
      tax: "Sales tax",
      tax_id: "VAT ID",
      due_date: "Due date",
      bill_to: "To",
      amounts_in: "Amount in {currency} currency",
      unit_price_net: "U.P. (net)",
      line_total_net: "Total (excl.)",
      total_gross: "Total (inc. tax)",
    },
  },
  Editorial: { language: "en", words: ENGLISH_BEFORE },
  Swiss: { language: "en", words: ENGLISH_BEFORE },
  Minimal: {
    language: "en",
    words: {
      ...ENGLISH_BEFORE,
      tax_id: "VAT",
      bill_to: "Bill to",
      unit_price: "Unit price",
      line_total: "Total",
      amounts_in: "All amounts in {currency}.",
      payment_terms: "Payment terms",
    },
  },
  "DIN 5008": {
    language: "de",
    words: {
      tax: "USt.",
      tax_id: "USt-IdNr.",
      customer_tax_id: "USt-IdNr.",
      customer_tax_id_full: "USt-IdNr. des Kunden",
      amounts_in: "Betrag in {currency}",
      method: "Methode",
    },
  },
};

interface Party {
  country: string | null | undefined;
  tax_id: string | null | undefined;
}

/** What the totals of a document have, which decides what its rows are called. */
interface Totals {
  taxed: boolean;
  discounted: boolean;
}

/**
 * The words one document prints: `labels` for its template, and functions for
 * the words that go with a value. `before` is the template of a document that
 * went out before documents had a language.
 */
export function documentTexts(document: {
  kind: DocumentKind;
  locale: string;
  currency: string;
  totals: Totals;
  company: Party & TaxedBusiness;
  customer: Party;
  before?: string;
  /** Its tax is in the total and not shown on its own (see `hidesTax`). */
  taxHidden?: boolean;
}) {
  const { kind, currency, totals, company, customer, taxHidden } = document;
  const before = WORDS_BEFORE[document.before ?? ""];
  const language = before?.language ?? documentLanguage(document.locale);
  const { kinds, issue_dates, view_online, methods, ...common } = DOCUMENT_WORDS[language];
  const {
    dated,
    until,
    no_tax,
    draft,
    yes,
    option,
    option_chosen,
    option_not_chosen,
    with_all_options,
    not_an_invoice,
    tax_on_invoice,
    registration,
    early_payment_percentage,
    early_payment_amount,
    early_payment_now,
    valid_until,
    ...words
  }: Words = {
    ...common,
    tax: taxName(company, language),
    tax_id: taxIdName(company.tax_id, company.country, language),
    customer_tax_id: taxIdName(customer.tax_id, customer.country, language),
    customer_tax_id_full: taxIdName(customer.tax_id, customer.country, language, "customer"),
    ...before?.words,
  };
  if (document.before === "Editorial" && kind === "invoice") words.total = "Total Due";
  if (!before) {
    // The net total is what is left after a discount, and "incl. tax" says that there is one.
    if (totals.discounted || !totals.taxed) words.total_net = words.subtotal;
    if (!totals.taxed) words.total_gross = words.total;
    // The column stays, so that every template keeps its layout, but it is empty.
    if (taxHidden) words.tax = "";
  }

  return {
    labels: {
      ...words,
      lang: language,
      title: kinds[kind],
      issue_date: issue_dates[kind],
      due_date: kind === "quote" || kind === "proforma" ? valid_until : words.due_date,
      // A pro forma asks to be paid, as an invoice does.
      bank_details: kind === "proforma" ? words.pay_by_transfer : words.bank_details,
      amounts_in: fill(words.amounts_in, { currency }),
      view_online: view_online[kind],
      // Empty everywhere else, and a template leaves out what is empty.
      not_an_e_document:
        countryCode(company.country) === "TR" &&
        language === "tr" &&
        (kind === "invoice" || kind === "credit_note") &&
        !before
          ? NOT_AN_E_DOCUMENT
          : "",
      not_an_invoice: kind === "proforma" ? not_an_invoice : "",
      tax_on_invoice: taxHidden && totals.taxed ? tax_on_invoice : "",
    },
    draft,
    yes,
    option,
    option_chosen,
    option_not_chosen,
    withAllOptions: (total: string) => fill(with_all_options, { total }),
    dated: (date: string) => fill(dated, { date }),
    until: (date: string) => fill(until, { date }),
    registration: (name: string) => fill(registration, { name }),
    /** A way to pay; one the list doesn't know stays as it was recorded. */
    method: (name: string) => (before ? name : (methods[name] ?? name)),
    /** The name of a tax in the totals. Yours stays as you typed it. */
    taxTitle: (name: string | null, rate: number) => {
      if (before) return name || `Tax ${rate}%`;
      return name === "No Tax" ? no_tax : name || words.tax;
    },
    /**
     * A line's tax in a sentence: "VAT 20%", or "IGIC 7%" with the name you gave
     * it, unless that has a rate in it. One that names its tax already stays as it is.
     */
    lineTax: (label: string, named: boolean, name?: string | null) => {
      if (before) return `${label} tax`;
      return named ? label : `${name && !/\d/.test(name) ? name : words.tax} ${label}`;
    },
  };
}

/** Where who shows VAT on a paper that asks for payment can owe it, invoice or not. */
const TAX_ONLY_ON_INVOICES = new Set(`${EU} EL CH LI`.split(" "));

/**
 * Whether a pro forma invoice of a business there leaves the rates and amounts
 * of tax to the invoice. So does one of a business that hasn't said where it is.
 */
export const hidesTax = (country: string | null | undefined): boolean => {
  const code = codeOfCountry(country ?? "");
  return !code || TAX_ONLY_ON_INVOICES.has(code);
};

/** How a document writes its amounts, its dates and a plain number. */
export interface Formats {
  money: (amount: number) => string;
  date: (day: string) => string;
  number: (value: number) => string;
}

/** With the `localeOverride` of `documentLocale`, and the `language` of the words around a date. */
export function documentFormats(
  currency: string,
  settings: Record<string, string>,
  localeOverride: string | undefined,
  language: DocumentLanguage,
): Formats {
  const numbers = settings.number_format || undefined;
  return {
    money: (amount) => formatCurrency(amount, currency, numbers, localeOverride),
    date: (day) => formatDateStr(day, settings.date_format || undefined, localeOverride, language),
    number: (value) => formatNumber(value, numbers, localeOverride),
  };
}

/**
 * The early-payment discount an invoice offers, in one sentence: "2% discount
 * if you pay by 10 January 2027: 980.00 instead of 1,000.00". The paper and the
 * e-invoice both have it, as the invoice was issued.
 */
export function earlyPaymentOffer(
  invoice: Pick<Invoice, "cash_discount_type" | "cash_discount_value">,
  offer: Pick<DiscountOffer, "until" | "full_amount" | "reduced_amount">,
  locale: string | null | undefined,
  { money, date, number }: Formats,
): string {
  const words = DOCUMENT_WORDS[documentLanguage(locale)];
  const { cash_discount_type: type, cash_discount_value: value } = invoice;
  return fill(type === "amount" ? words.early_payment_amount : words.early_payment_percentage, {
    value: type === "amount" ? money(value) : number(value),
    date: date(offer.until),
    reduced: money(offer.reduced_amount),
    full: money(offer.full_amount),
  });
}

/** The columns with the language of an invoice or a quote. */
export interface IssuedLanguage {
  locale: string | null;
  issued_locale: string | null;
  issued_locale_is_region: number;
}

/** `issued_locale` of a document that went out before documents had a language. */
const NO_LANGUAGE = "none";

/**
 * The language of a document: the one it went out in, else its own, the
 * customer's or the workspace's, so a draft shows what it would get.
 *
 * `localeOverride` is what amounts and dates are written in. It is left out
 * for the workspace's own language, which has a number format in Settings.
 */
export function documentLocale(
  document: IssuedLanguage,
  customerLanguage: string | null | undefined,
  settings: Record<string, string>,
): {
  locale: string;
  localeOverride: string | undefined;
  hadNoLanguage: boolean;
  /** Neither the document nor the customer had a language. */
  isRegion: boolean;
} {
  const hadNoLanguage = document.issued_locale === NO_LANGUAGE;
  const issued = hadNoLanguage ? null : document.issued_locale;
  const own = document.locale || customerLanguage || undefined;
  const workspace = settings.locale || "en-US";
  const locale = issued || own || workspace;
  return {
    locale,
    localeOverride: locale === own || locale !== workspace ? locale : undefined,
    hadNoLanguage,
    isRegion: issued ? !!document.issued_locale_is_region : !own,
  };
}

/**
 * The language a template is in for a document that has only the workspace's:
 * `<html data-default-lang="de">`. DIN 5008 has it, as a German layout, and so
 * does a copy of it.
 */
export function templateLanguage(html: string | null | undefined): string | undefined {
  return html?.match(/<html\b[^>]*\sdata-default-lang="([\w-]+)"/i)?.[1];
}
