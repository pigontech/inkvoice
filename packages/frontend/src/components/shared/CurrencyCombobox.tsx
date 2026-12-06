import { useMemo } from "react";
import { type SearchOption, SearchSelect } from "@/components/shared/SearchSelect";
import { useTranslation } from "@/i18n";
import { CURRENCIES } from "@/lib/constants";

interface CurrencyComboboxProps {
  value: string;
  onChange: (code: string) => void;
  /** A first option for no currency, such as "Use the business currency". */
  noneLabel?: string;
  /** For a label's htmlFor; FormField passes it. */
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  disabled?: boolean;
  className?: string;
}

/** Currency names in the UI language, with the English name as a fallback. */
function currencyOptions(locale: string): SearchOption[] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale], { type: "currency" });
  } catch {
    // Older browsers: the English names below.
  }
  return CURRENCIES.map((c) => {
    const label = names?.of(c.code) ?? c.name;
    return {
      value: c.code,
      label,
      prefix: c.code,
      suffix: c.symbol,
      keywords: [c.code, c.name],
    };
  });
}

/** Picks a currency from the full list, searching by code or name. */
export function CurrencyCombobox(props: CurrencyComboboxProps) {
  const { t, language } = useTranslation();
  const options = useMemo(() => currencyOptions(language), [language]);

  return (
    <SearchSelect
      {...props}
      options={options}
      placeholder={t("common.select_currency")}
      searchPlaceholder={t("common.search_currency")}
      emptyText={t("common.no_currency_found")}
      display={(o) => `${o.value} · ${o.label}`}
    />
  );
}
