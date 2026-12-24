// Where a business may pass its card fee on to the customer, and how much of
// it, as known on 24 December 2026. It is a list of what is allowed: a country,
// state or province that isn't recognised here has no fee.

/** Which cards may cost a fee: credit cards only, or debit cards too. */
export type CardFeeCards = "credit" | "all";

/** The most a business may charge, in percent, and what Stripe takes there. */
const COUNTRY_LIMITS: Record<string, number> = { US: 3, CA: 2.4, NZ: 4 };

/** Countries where the state or province has rules of its own. */
const REGIONS: Record<string, Record<string, string>> = {
  US: {
    AK: "Alaska",
    AL: "Alabama",
    AR: "Arkansas",
    AS: "American Samoa",
    AZ: "Arizona",
    CA: "California",
    CO: "Colorado",
    CT: "Connecticut",
    DC: "District of Columbia",
    DE: "Delaware",
    FL: "Florida",
    GA: "Georgia",
    GU: "Guam",
    HI: "Hawaii",
    IA: "Iowa",
    ID: "Idaho",
    IL: "Illinois",
    IN: "Indiana",
    KS: "Kansas",
    KY: "Kentucky",
    LA: "Louisiana",
    MA: "Massachusetts",
    MD: "Maryland",
    ME: "Maine",
    MI: "Michigan",
    MN: "Minnesota",
    MO: "Missouri",
    MP: "Northern Mariana Islands",
    MS: "Mississippi",
    MT: "Montana",
    NC: "North Carolina",
    ND: "North Dakota",
    NE: "Nebraska",
    NH: "New Hampshire",
    NJ: "New Jersey",
    NM: "New Mexico",
    NV: "Nevada",
    NY: "New York",
    OH: "Ohio",
    OK: "Oklahoma",
    OR: "Oregon",
    PA: "Pennsylvania",
    PR: "Puerto Rico",
    RI: "Rhode Island",
    SC: "South Carolina",
    SD: "South Dakota",
    TN: "Tennessee",
    TX: "Texas",
    UT: "Utah",
    VA: "Virginia",
    VI: "US Virgin Islands",
    VT: "Vermont",
    WA: "Washington",
    WI: "Wisconsin",
    WV: "West Virginia",
    WY: "Wyoming",
  },
  CA: {
    AB: "Alberta",
    BC: "British Columbia",
    MB: "Manitoba",
    NB: "New Brunswick",
    NL: "Newfoundland and Labrador",
    NS: "Nova Scotia",
    NT: "Northwest Territories",
    NU: "Nunavut",
    ON: "Ontario",
    PE: "Prince Edward Island",
    QC: "Quebec",
    SK: "Saskatchewan",
    YT: "Yukon",
  },
};

/**
 * States and provinces without a fee. It is forbidden in most of them. The
 * bans of California and Florida lost in court but are still in their laws, and
 * the rules of the US territories are not clear, so those have none for now.
 */
const NO_FEE = new Set([
  ...["US-CA", "US-CT", "US-FL", "US-MA", "US-ME", "US-PR", "US-TX"],
  ...["US-AS", "US-GU", "US-MP", "US-VI"],
  "CA-QC",
]);

/** States that allow less than their country, in percent. */
const LOWER_LIMITS: Record<string, number> = { "US-CO": 2, "US-OK": 2 };

/** "Québec", "québec " and "Quebec" as one: letters only, without accents. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[^\p{L}]/gu, "")
    .toLowerCase();

export interface Place {
  country?: string | null;
  state?: string | null;
}

const countryOf = (place: Place) => (place.country ?? "").trim().toUpperCase();

/** "US-CO" for a state or province given as a code or a name; null when it isn't one. */
function regionOf(place: Place): string | null {
  const country = countryOf(place);
  const wanted = plain(place.state ?? "");
  const found = Object.entries(REGIONS[country] ?? {}).find(
    ([code, name]) => wanted === code.toLowerCase() || wanted === plain(name),
  );
  return found ? `${country}-${found[0]}` : null;
}

/** Whether a country has the fee at all, whatever its states say. */
export const countryHasCardFee = (country: string | null | undefined) =>
  countryOf({ country }) in COUNTRY_LIMITS;

/** Why a place has no fee: the country, a state that is missing or unknown, or one that forbids it. */
export type NoCardFee = "country" | "state_missing" | "state";

/** The most that may be charged at a place, in percent, or why nothing may. */
export function cardFeeLimit(place: Place): number | NoCardFee {
  const country = countryOf(place);
  if (!countryHasCardFee(country)) return "country";
  if (!REGIONS[country]) return COUNTRY_LIMITS[country];
  const region = regionOf(place);
  if (!region) return "state_missing";
  if (NO_FEE.has(region)) return "state";
  return LOWER_LIMITS[region] ?? COUNTRY_LIMITS[country];
}

export interface CardFeeRules {
  /** The most that may be charged, in percent. */
  limit: number;
  cards: CardFeeCards;
  /** Colorado prescribes a sentence of its own. */
  colorado: boolean;
}

/**
 * The rules between a business and its customer: both places count, and the
 * stricter one wins. Debit cards cost a fee only within New Zealand.
 */
export function cardFeeRules(business: Place, customer: Place): CardFeeRules | null {
  const limits = [cardFeeLimit(business), cardFeeLimit(customer)];
  if (!limits.every((limit) => typeof limit === "number")) return null;
  return {
    limit: Math.min(...limits),
    cards: [business, customer].every((place) => countryOf(place) === "NZ") ? "all" : "credit",
    colorado: [business, customer].some((place) => regionOf(place) === "US-CO"),
  };
}
