import type { UI_LANGUAGES } from "../types/user";
import { countryCode } from "./country";
import { HttpError } from "./http-error";

type Texts = Record<(typeof UI_LANGUAGES)[number], string>;

/**
 * Why cash can't be recorded. The web app has the same texts: record_payment.no_cash,
 * refund.no_cash and record_payment.cash_needs_country.
 */
export const CASH_REFUSALS: Record<"NO_CASH" | "NO_CASH_REFUND" | "CASH_NEEDS_COUNTRY", Texts> = {
  NO_CASH: {
    en: "Companies in Germany can't record cash payments in Inkvoice. Enter the cash in your till or cash book. Once the invoice is fully paid, mark it as paid.",
    de: "Unternehmen in Deutschland können in Inkvoice keine Barzahlungen erfassen. Tragen Sie sie in Ihre Kasse oder Ihr Kassenbuch ein. Sobald die Rechnung vollständig bezahlt ist, markieren Sie sie als bezahlt.",
    fr: "Les entreprises en Allemagne ne peuvent pas enregistrer de paiements en espèces dans Inkvoice. Inscrivez les espèces dans votre caisse ou votre livre de caisse. Une fois la facture entièrement payée, marquez-la comme payée.",
    es: "Las empresas de Alemania no pueden registrar pagos en efectivo en Inkvoice. Anote el efectivo en su caja o en su libro de caja. Cuando la factura esté totalmente pagada, márquela como pagada.",
    tr: "Almanya'daki işletmeler Inkvoice'ta nakit ödeme kaydedemez. Nakdi kasanıza veya kasa defterinize işleyin. Faturanın tamamı ödendiğinde faturayı ödendi olarak işaretleyin.",
  },
  NO_CASH_REFUND: {
    en: "Companies in Germany can't record cash refunds in Inkvoice. Enter the refund in your till or cash book. Once the customer has all the money back, mark the credit note as refunded.",
    de: "Unternehmen in Deutschland können in Inkvoice keine Rückerstattungen in bar erfassen. Tragen Sie sie in Ihre Kasse oder Ihr Kassenbuch ein. Sobald der Kunde das ganze Geld zurückbekommen hat, markieren Sie die Gutschrift als erstattet.",
    fr: "Les entreprises en Allemagne ne peuvent pas enregistrer de remboursements en espèces dans Inkvoice. Inscrivez-les dans votre caisse ou votre livre de caisse. Une fois que le client a récupéré la totalité de la somme, marquez l'avoir comme remboursé.",
    es: "Las empresas de Alemania no pueden registrar reembolsos en efectivo en Inkvoice. Anótelos en su caja o en su libro de caja. Cuando el cliente haya recuperado todo el dinero, marque la nota de crédito como reembolsada.",
    tr: "Almanya'daki işletmeler Inkvoice'ta nakit geri ödeme kaydedemez. Geri ödemeyi kasanıza veya kasa defterinize işleyin. Paranın tamamı müşteriye geri ödendiğinde alacak dekontunu geri ödendi olarak işaretleyin.",
  },
  CASH_NEEDS_COUNTRY: {
    en: "Your region or VAT ID points to Germany, and companies there can't record cash payments in Inkvoice. Enter the cash in your till or cash book. Is your company elsewhere? Then set its country in Settings.",
    de: "Ihre Region oder USt-IdNr. weist auf Deutschland hin, und Unternehmen dort können in Inkvoice keine Barzahlungen erfassen. Tragen Sie sie in Ihre Kasse oder Ihr Kassenbuch ein. Sitzt Ihr Unternehmen woanders? Dann legen Sie in den Einstellungen das Land fest.",
    fr: "Votre région ou votre numéro de TVA indique l'Allemagne, et les entreprises de ce pays ne peuvent pas enregistrer de paiements en espèces dans Inkvoice. Inscrivez les espèces dans votre caisse ou votre livre de caisse. Votre entreprise est établie ailleurs ? Définissez alors son pays dans les paramètres.",
    es: "Su región o su NIF-IVA indica Alemania, y las empresas de ese país no pueden registrar pagos en efectivo en Inkvoice. Anote el efectivo en su caja o en su libro de caja. ¿Su empresa está en otro país? Entonces indíquelo en la configuración.",
    tr: "Bölgeniz veya KDV numaranız Almanya'yı gösteriyor ve oradaki işletmeler Inkvoice'ta nakit ödeme kaydedemez. Nakdi kasanıza veya kasa defterinize işleyin. İşletmeniz başka bir ülkede mi? O zaman Ayarlar'da ülkesini seçin.",
  },
};

/**
 * Refuses a cash payment, or a refund in cash, of a business in Germany:
 * software that records cash needs a certified security device (TSE) there, and
 * Inkvoice can't connect one. Without a country, a German region or VAT ID
 * counts, as setup saved only the region up to 0.3.3. The web app doesn't offer
 * cash in those cases (its lib/payment-methods.ts).
 */
export function refuseCash(settings: Record<string, string>, refund = false): void {
  const country = countryCode(settings.company_country ?? "");
  const german =
    country === "DE" ||
    (!country && (settings.locale === "de-DE" || /^DE\s*\d/i.test(settings.company_tax_id ?? "")));
  if (!german) return;
  const reason = !country ? "CASH_NEEDS_COUNTRY" : refund ? "NO_CASH_REFUND" : "NO_CASH";
  const texts = CASH_REFUSALS[reason];
  throw new HttpError(400, texts.en, undefined, reason, undefined, texts);
}
