import { Languages } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { type Language, languages, useTranslation } from "@/i18n";

/**
 * Picks the language of this browser, on pages where nobody is signed in yet.
 * It is quieter than a field of the form it stands under. A signed-in user
 * picks theirs in the account menu, which saves it to the account.
 */
export function LanguageMenu() {
  const { t, language, setLanguage } = useTranslation();

  return (
    <div className="relative text-muted-foreground transition-colors hover:text-foreground">
      <Languages
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
        aria-hidden="true"
      />
      <NativeSelect
        aria-label={t("settings.language")}
        value={language}
        onChange={(e) => setLanguage(e.target.value as Language)}
        className="w-auto cursor-pointer border-transparent pl-8 dark:bg-transparent"
      >
        {Object.entries(languages).map(([code, name]) => (
          <option key={code} value={code} lang={code}>
            {name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
