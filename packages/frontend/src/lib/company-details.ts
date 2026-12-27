/**
 * Your business's address and bank account as documents print them from the
 * Business fields. Mirrors the backend's utils/company-details.ts, which
 * prints the typed text instead when there is some; this side only shows
 * what the fields give.
 */

type Settings = Record<string, string | undefined>;

const CITY_BEFORE_POSTCODE = new Set(["US", "CA", "AU", "NZ", "IN", "NG", "SG", "PR", "GU", "VI"]);
const POSTCODE_ON_OWN_LINE = new Set(["GB", "IE", "ZA", "LK", "UA", "JE", "GG", "IM", "GI"]);

/** Countries whose addresses carry a state or province. */
export const STATE_COUNTRIES = new Set(["US", "CA", "AU", "BR", "MX", "IN"]);

function field(settings: Settings, key: string): string {
  return (settings[key] || "").trim();
}

function countryName(code: string, locale: string): string {
  if (!code) return "";
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) || code;
  } catch {
    return code;
  }
}

export interface AddressFields {
  address_line1?: string | null;
  address_line2?: string | null;
  postal_code?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
}

/**
 * The lines of an address in the order of `fields.country`, with the country
 * named in `locale`. Without a country the postcode stays in front of the town.
 * When only a country is present, returns its localized name.
 */
export function addressLines(fields: AddressFields, locale: string): string[] {
  const street1 = (fields.address_line1 || "").trim();
  const street2 = (fields.address_line2 || "").trim();
  const postcode = (fields.postal_code || "").trim();
  const city = (fields.city || "").trim();
  const state = (fields.state || "").trim();
  const country = (fields.country || "").trim().toUpperCase();

  const lines = [street1, street2];
  if (POSTCODE_ON_OWN_LINE.has(country)) {
    lines.push([city, state].filter(Boolean).join(", "), postcode);
  } else if (CITY_BEFORE_POSTCODE.has(country)) {
    lines.push(`${[city, state].filter(Boolean).join(", ")} ${postcode}`.trim());
  } else {
    lines.push([`${postcode} ${city}`.trim(), state].filter(Boolean).join(", "));
  }
  lines.push(countryName(country, locale));
  return lines.filter(Boolean);
}

/** The address lines the fields print, in `locale`. */
export function addressFromFields(settings: Settings, locale: string): string {
  const address_line1 = field(settings, "company_street");
  const postal_code = field(settings, "company_postal_code");
  const city = field(settings, "company_city");
  const state = field(settings, "company_state");
  // A country alone is no address: onboarding sets it before anything else.
  if (!address_line1 && !postal_code && !city && !state) return "";
  return addressLines(
    {
      address_line1,
      postal_code,
      city,
      state,
      country: field(settings, "company_country"),
    },
    locale,
  ).join("\n");
}

/** The bank lines the fields print; `holderLabel` names the account holder. */
export function bankFromFields(settings: Settings, holderLabel: string): string {
  const iban = field(settings, "company_iban");
  const bic = field(settings, "company_bic");
  const bank = field(settings, "company_bank_name");
  if (!iban && !bic && !bank) return "";

  const lines: string[] = [];
  const holder = field(settings, "company_account_holder");
  if (holder && holder !== field(settings, "company_name")) lines.push(`${holderLabel}: ${holder}`);
  if (bank) lines.push(bank);
  if (iban) {
    const grouped = iban
      .replace(/\s+/g, "")
      .toUpperCase()
      .replace(/(.{4})(?=.)/g, "$1 ");
    lines.push(`IBAN: ${grouped}`);
  }
  if (bic) lines.push(`BIC: ${bic.toUpperCase()}`);
  return lines.join("\n");
}
