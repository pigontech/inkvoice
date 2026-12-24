/**
 * The units every install starts with, and those of a distance, are stored as
 * fixed keys ("piece", "distance_km"), which the e-invoice formats turn into
 * unit codes. Documents print them in their own language instead; a unit someone
 * added is printed exactly as typed. The keys of a distance are none that people
 * type, so a "km" or "mile" of their own stays what it was.
 *
 * Languages without an entry here print the English word.
 */
const UNIT_TEXT: Record<string, Record<string, string>> = {
  en: {
    piece: "piece",
    hour: "hour",
    day: "day",
    kg: "kg",
    meter: "meter",
    distance_km: "km",
    distance_mi: "mile",
    lump_sum: "lump sum",
  },
  de: {
    piece: "Stück",
    hour: "Stunde",
    day: "Tag",
    kg: "kg",
    meter: "Meter",
    distance_km: "km",
    distance_mi: "Meile",
    lump_sum: "Pauschale",
  },
  tr: {
    piece: "adet",
    hour: "saat",
    day: "gün",
    kg: "kg",
    meter: "metre",
    distance_km: "km",
    distance_mi: "mil",
    lump_sum: "götürü",
  },
  es: {
    piece: "pieza",
    hour: "hora",
    day: "día",
    kg: "kg",
    meter: "metro",
    distance_km: "km",
    distance_mi: "milla",
    lump_sum: "tanto alzado",
  },
  fr: {
    piece: "pièce",
    hour: "heure",
    day: "jour",
    kg: "kg",
    meter: "mètre",
    distance_km: "km",
    distance_mi: "mile",
    lump_sum: "forfait",
  },
};

/** A line item's unit as a document in `locale` (a BCP 47 tag such as "de-DE") prints it. */
export function localizeUnit(unit: string, locale: string): string {
  const text = UNIT_TEXT[locale.slice(0, 2).toLowerCase()] ?? UNIT_TEXT.en;
  return Object.hasOwn(text, unit) ? text[unit] : unit;
}
