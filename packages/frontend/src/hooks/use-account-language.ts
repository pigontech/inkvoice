import { useCallback, useEffect } from "react";
import { api } from "@/api/client";
import { isLanguage, type Language, useTranslation } from "@/i18n";
import { useAuthStore } from "@/stores/auth.store";

/**
 * Shows the app in the language of the signed-in user's account, whatever this
 * browser showed before. An account without one keeps the browser's language.
 */
export function useAccountLanguage(): void {
  const user = useAuthStore((s) => s.user);
  const { setLanguage } = useTranslation();

  useEffect(() => {
    if (isLanguage(user?.language)) setLanguage(user.language);
  }, [user, setLanguage]);
}

/**
 * Switches the language and saves it to the account, so it follows the user to
 * other browsers and devices. Rejects when it could not be saved; the app is in
 * the new language either way, until the account is read again.
 */
export function useChooseLanguage(): (language: Language) => Promise<void> {
  const { setLanguage } = useTranslation();

  return useCallback(
    async (language) => {
      setLanguage(language);
      await api.setMyLanguage(language);
    },
    [setLanguage],
  );
}
