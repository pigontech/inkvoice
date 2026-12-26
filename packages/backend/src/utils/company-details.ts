/**
 * Your business's address and bank account as documents print them.
 *
 * Business settings hold both as fields, which e-invoices and the payment QR
 * code also use. Text typed into `company_address` or `company_bank_details`
 * prints instead, for an address or account the fields can't express (an
 * account without an IBAN, say). Installs from before the fields existed have
 * only that text, so it keeps printing as it did.
 */

import type { Customer } from "../types/customer";

type Settings = Record<string, string | undefined>;

/** Countries that write the city, then the postcode, on one line. */
const CITY_BEFORE_POSTCODE = new Set(["US", "CA", "AU", "NZ", "IN", "NG", "SG", "PR", "GU", "VI"]);
/** Countries that put the postcode on a line of its own, under the city. */
const POSTCODE_ON_OWN_LINE = new Set(["GB", "IE", "ZA", "LK", "UA", "JE", "GG", "IM", "GI"]);

const ACCOUNT_HOLDER: Record<string, string> = {
  en: "Account holder",
  de: "Kontoinhaber",
  tr: "Hesap sahibi",
  es: "Titular de la cuenta",
  fr: "Titulaire du compte",
};

/** A country's name in `locale`, or the code itself when there is none. */
export function countryName(code: string | null | undefined, locale: string): string | null {
  const upper = (code || "").trim().toUpperCase();
  if (!upper) return null;
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(upper) || upper;
  } catch {
    return upper;
  }
}

/** "DE89370400440532013000" as "DE89 3704 0044 0532 0130 00". */
export function groupIban(iban: string): string {
  return iban
    .replace(/\s+/g, "")
    .toUpperCase()
    .replace(/(.{4})(?=.)/g, "$1 ");
}

function field(settings: Settings, key: string): string {
  return (settings[key] || "").trim();
}

/** Town, region and postcode in the order the country writes them. */
function placeLines(place: { postcode: string; city: string; state: string; country: string }) {
  const { postcode, city, state, country } = place;
  const town = [city, state].filter(Boolean).join(", ");
  if (POSTCODE_ON_OWN_LINE.has(country)) return [town, postcode];
  if (CITY_BEFORE_POSTCODE.has(country)) return [`${town} ${postcode}`.trim()];
  return [[`${postcode} ${city}`.trim(), state].filter(Boolean).join(", ")];
}

/**
 * The lines below a customer's street: the place, and the country's name in
 * `locale`. A customer without a country counts as one of the business's own.
 */
export function customerPlaceLines(
  customer: Pick<Customer, "city" | "state" | "postal_code" | "country">,
  settings: Settings,
  locale: string,
): string[] {
  const place = placeLines({
    postcode: (customer.postal_code || "").trim(),
    city: (customer.city || "").trim(),
    state: (customer.state || "").trim(),
    country: (customer.country || settings.company_country || "").trim().toUpperCase(),
  });
  return [...place, countryName(customer.country, locale) || ""].filter(Boolean);
}

/** The address lines a document prints for your business, in `locale`. */
export function companyAddressText(settings: Settings, locale: string): string {
  if (field(settings, "company_address")) return settings.company_address as string;

  const street = field(settings, "company_street");
  const postcode = field(settings, "company_postal_code");
  const city = field(settings, "company_city");
  const state = field(settings, "company_state");
  const country = field(settings, "company_country").toUpperCase();

  const lines = [street, ...placeLines({ postcode, city, state, country })];
  // A country alone is no address: onboarding sets it before anything else.
  if (!lines.some(Boolean)) return "";
  lines.push(countryName(country, locale) || "");
  return lines.filter(Boolean).join("\n");
}

/** The bank lines a document prints for your business, in `locale`. */
export function companyBankText(settings: Settings, locale: string): string {
  if (field(settings, "company_bank_details")) return settings.company_bank_details as string;

  const iban = field(settings, "company_iban");
  const bic = field(settings, "company_bic");
  const bank = field(settings, "company_bank_name");
  if (!iban && !bic && !bank) return "";

  const lines: string[] = [];
  const holder = field(settings, "company_account_holder");
  if (holder && holder !== field(settings, "company_name")) {
    const label = ACCOUNT_HOLDER[locale.slice(0, 2).toLowerCase()] ?? ACCOUNT_HOLDER.en;
    lines.push(`${label}: ${holder}`);
  }
  if (bank) lines.push(bank);
  if (iban) lines.push(`IBAN: ${groupIban(iban)}`);
  if (bic) lines.push(`BIC: ${bic.toUpperCase()}`);
  return lines.join("\n");
}
