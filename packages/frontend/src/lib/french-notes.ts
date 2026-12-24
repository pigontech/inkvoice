/**
 * The texts we propose to a business in France, by the setting that has them.
 * "(clients professionnels)" makes them true on a consumer's invoice as well: a
 * consumer never owes the 40 euro.
 */
export const FRENCH_NOTES = {
  french_note_recovery_costs:
    "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement (clients professionnels) : 40 €.",
  french_note_late_payment:
    "Pénalités de retard (clients professionnels) : taux d'intérêt appliqué par la Banque centrale européenne à son opération de refinancement la plus récente, majoré de 10 points de pourcentage, exigibles sans qu'un rappel soit nécessaire.",
  french_note_no_discount: "Escompte pour paiement anticipé : néant.",
  french_note_discount_vat:
    "Si vous bénéficiez de l'escompte, seule la TVA correspondant au prix effectivement payé ouvre droit à déduction.",
};
