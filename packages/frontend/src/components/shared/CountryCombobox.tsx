import { useMemo } from "react";
import { type SearchOption, SearchSelect } from "@/components/shared/SearchSelect";
import { useTranslation } from "@/i18n";
import { COUNTRIES } from "@/lib/countries";

interface CountryComboboxProps {
  /** ISO 3166-1 alpha-2 code, or empty. */
  value: string;
  onChange: (code: string) => void;
  placeholder?: string;
  /** For a label's htmlFor; FormField passes it. */
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  disabled?: boolean;
  className?: string;
}

/** Names people type that are neither the code nor the official name. */
const ALIASES: Record<string, string[]> = {
  AE: ["UAE"],
  GB: ["UK", "Great Britain", "England", "Scotland", "Wales"],
  NL: ["Holland"],
  US: ["USA", "America"],
};

/** Country names in the UI language, from the browser, else the curated names. */
function countryOptions(language: string): SearchOption[] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([language], { type: "region" });
  } catch {
    // Older browsers: the curated names below.
  }
  const collator = new Intl.Collator(language);
  return COUNTRIES.map((c) => {
    const curated = language === "tr" ? c.tr : c.en;
    const label = names?.of(c.code) ?? curated;
    return { value: c.code, label, keywords: [c.en, curated, ...(ALIASES[c.code] ?? [])] };
  }).sort((a, b) => collator.compare(a.label, b.label));
}

/** Picks a country from the full list, searching by name or code. */
export function CountryCombobox({ placeholder, ...props }: CountryComboboxProps) {
  const { t, language } = useTranslation();
  const options = useMemo(() => countryOptions(language), [language]);

  return (
    <SearchSelect
      {...props}
      options={options}
      placeholder={placeholder ?? t("common.select_country")}
      searchPlaceholder={t("common.search_country")}
      emptyText={t("common.no_country_found")}
    />
  );
}
