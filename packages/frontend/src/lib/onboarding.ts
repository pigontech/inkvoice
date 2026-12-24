import type { Region } from "@/i18n/region-presets";
import { reportingFollowsCurrency } from "@/i18n/region-presets";

/** What the first setup asks about the business. The keys are those of Settings. */
export interface BusinessAnswers {
  company_name: string;
  company_country: string;
  company_street: string;
  company_postal_code: string;
  company_city: string;
  company_state: string;
  company_tax_id: string;
  company_tax_number: string;
}

export interface TaxAnswers {
  /** Empty until somebody chooses: nothing is created then. */
  charges: "" | "yes" | "no";
  /** The sentence for the notes of new invoices of a business that charges no tax. */
  note: string;
  /** The setting that says why, where a country has one of its own. */
  exemptSetting?: string;
}

type Settings = Record<string, string | undefined>;

/** The region as Settings stores it; the reporting currency comes with the currency. */
function regionSettings(current: Settings, region: Region): Record<string, string> {
  return {
    currency: region.currency,
    ...(reportingFollowsCurrency(current) ? { base_currency: region.currency } : {}),
    locale: region.locale,
    date_format: region.date_format,
    ...(region.number_format ? { number_format: region.number_format } : {}),
  };
}

/**
 * What the first setup saves in Settings. `done` counts the steps that were
 * gone through: whoever skips the rest keeps what these say, and gets the
 * region of the country that was detected. The country itself is only stored
 * when somebody saw it, so the first invoice asks for it otherwise.
 */
export function onboardingSettings(
  current: Settings,
  answers: {
    business: BusinessAnswers;
    /** Whether the country was picked, not only detected. */
    countryChosen: boolean;
    tax: TaxAnswers;
    region: Region;
  },
  done: number,
): Record<string, string> {
  const update: Record<string, string> = {
    onboarding_completed: "true",
    ...regionSettings(current, answers.region),
  };
  if (done >= 1) {
    for (const [key, value] of Object.entries(answers.business)) {
      // An emptied field is stored too, a name or number that was never there is not.
      if (value.trim() || (current[key] && key !== "company_name")) update[key] = value.trim();
    }
  } else if (answers.countryChosen) {
    update.company_country = answers.business.company_country;
  } else if (!current.company_country) {
    update.ask_company_country = "true";
  }
  if (done >= 2 && answers.tax.charges === "no") {
    const { note, exemptSetting } = answers.tax;
    if (note.trim() && !current.default_notes) update.default_notes = note.trim();
    if (exemptSetting) update[exemptSetting] = "true";
  }
  return update;
}

/** The chosen rates that there is no tax for yet, so a second try creates none twice. */
export function missingTaxes<T extends { name: string; rate: number }>(
  chosen: T[],
  existing: { name: string; rate: number }[],
): T[] {
  return chosen.filter(
    (tax) => !existing.some((e) => e.name === tax.name && Number(e.rate) === tax.rate),
  );
}

/**
 * The tax that new lines start with: the first chosen one. Without any, a
 * business that charges no tax must not start with a rate that was there
 * before, such as the 19% of a server set up for Germany: "" is none.
 */
export function startTax(
  chosen: { name: string; rate: number }[],
  existing: { id: string; name: string; rate: number; is_default?: number | boolean | null }[],
): string | undefined {
  const [first] = chosen;
  if (first) {
    return existing.find((e) => e.name === first.name && Number(e.rate) === first.rate)?.id;
  }
  const free = existing.filter((e) => Number(e.rate) === 0);
  return (free.find((e) => e.is_default) ?? free[0])?.id ?? "";
}
