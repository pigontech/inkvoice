// CAMT.053 import UI strings, merged into the OSS dictionaries at import time.

import { registerTranslations } from "@/i18n";

registerTranslations("en", {
  camt_import: {
    nav: "Bank import",
    name: "Bank Statement Import",
    description: "Import CAMT.053 statements and record payments on matching invoices.",
    title: "Bank statement import",
    intro:
      "Upload a CAMT.053 statement. Transactions are matched to open invoices by their payment reference; when the amount equals what is left open, the payment is recorded and the invoice is settled.",
    choose_file: "Choose a CAMT.053 file (.xml)",
    import: "Import",
    importing: "Importing…",
    summary_paid: "{{count}} invoices settled",
    summary_rows: "{{count}} transactions",
    results: "Transactions",
    reference: "Reference",
    amount: "Amount",
    date: "Date",
    invoice: "Invoice",
    status: "Result",
    status_paid: "Settled",
    status_duplicate: "Already recorded",
    status_no_invoice: "No matching invoice",
    status_amount_mismatch: "Amount differs",
    status_currency_mismatch: "Currency differs",
    status_invalid: "Not readable",
  },
});

registerTranslations("tr", {
  camt_import: {
    nav: "Banka içe aktarma",
    name: "Banka Ekstresi İçe Aktarma",
    description: "CAMT.053 ekstresini içe aktarın ve eşleşen faturalara ödemeler kaydedin.",
    title: "Banka ekstresi içe aktarma",
    intro:
      "Bir CAMT.053 ekstresi yükleyin. İşlemler ödeme referanslarına göre açık faturalarla eşleştirilir; tutar kalan bakiyeye eşitse ödeme kaydedilir ve fatura kapanır.",
    choose_file: "Bir CAMT.053 dosyası seçin (.xml)",
    import: "İçe aktar",
    importing: "İçe aktarılıyor…",
    summary_paid: "{{count}} fatura kapatıldı",
    summary_rows: "{{count}} işlem",
    results: "İşlemler",
    reference: "Referans",
    amount: "Tutar",
    date: "Tarih",
    invoice: "Fatura",
    status: "Sonuç",
    status_paid: "Kapatıldı",
    status_duplicate: "Zaten kayıtlı",
    status_no_invoice: "Eşleşen fatura yok",
    status_amount_mismatch: "Tutar farklı",
    status_currency_mismatch: "Para birimi farklı",
    status_invalid: "Okunamadı",
  },
});

registerTranslations("de", {
  camt_import: {
    nav: "Bankimport",
    name: "Bankauszug-Import",
    description: "CAMT.053-Auszüge importieren und Zahlungen auf passenden Rechnungen verbuchen.",
    title: "Bankauszug importieren",
    intro:
      "Laden Sie einen CAMT.053-Auszug hoch. Buchungen werden über den Zahlungsvermerk offenen Rechnungen zugeordnet; entspricht der Betrag dem offenen Rest, wird die Zahlung erfasst und die Rechnung ausgeglichen.",
    choose_file: "CAMT.053-Datei wählen (.xml)",
    import: "Importieren",
    importing: "Wird importiert…",
    summary_paid: "{{count}} Rechnungen ausgeglichen",
    summary_rows: "{{count}} Buchungen",
    results: "Buchungen",
    reference: "Vermerk",
    amount: "Betrag",
    date: "Datum",
    invoice: "Rechnung",
    status: "Ergebnis",
    status_paid: "Ausgeglichen",
    status_duplicate: "Bereits erfasst",
    status_no_invoice: "Keine passende Rechnung",
    status_amount_mismatch: "Betrag weicht ab",
    status_currency_mismatch: "Währung weicht ab",
    status_invalid: "Nicht lesbar",
  },
});

registerTranslations("es", {
  camt_import: {
    nav: "Importación bancaria",
    name: "Importación de extractos bancarios",
    description: "Importe extractos CAMT.053 y registre pagos en las facturas coincidentes.",
    title: "Importación de extractos bancarios",
    intro:
      "Suba un extracto CAMT.053. Las transacciones se emparejan con facturas abiertas por su referencia de pago; cuando el importe iguala lo pendiente, se registra el pago y la factura queda saldada.",
    choose_file: "Elija un archivo CAMT.053 (.xml)",
    import: "Importar",
    importing: "Importando…",
    summary_paid: "{{count}} facturas saldadas",
    summary_rows: "{{count}} transacciones",
    results: "Transacciones",
    reference: "Referencia",
    amount: "Importe",
    date: "Fecha",
    invoice: "Factura",
    status: "Resultado",
    status_paid: "Saldada",
    status_duplicate: "Ya registrado",
    status_no_invoice: "Sin factura coincidente",
    status_amount_mismatch: "El importe difiere",
    status_currency_mismatch: "La moneda difiere",
    status_invalid: "Ilegible",
  },
});

registerTranslations("fr", {
  camt_import: {
    nav: "Import bancaire",
    name: "Import d'relevés bancaires",
    description:
      "Importez des relevés CAMT.053 et enregistrez les paiements sur les factures correspondantes.",
    title: "Import de relevé bancaire",
    intro:
      "Téléversez un relevé CAMT.053. Les transactions sont associées aux factures ouvertes par leur référence de paiement ; quand le montant égale le restant dû, le paiement est enregistré et la facture soldée.",
    choose_file: "Choisissez un fichier CAMT.053 (.xml)",
    import: "Importer",
    importing: "Import en cours…",
    summary_paid: "{{count}} factures soldées",
    summary_rows: "{{count}} transactions",
    results: "Transactions",
    reference: "Référence",
    amount: "Montant",
    date: "Date",
    invoice: "Facture",
    status: "Résultat",
    status_paid: "Soldée",
    status_duplicate: "Déjà enregistré",
    status_no_invoice: "Aucune facture correspondante",
    status_amount_mismatch: "Montant différent",
    status_currency_mismatch: "Devise différente",
    status_invalid: "Illisible",
  },
});
