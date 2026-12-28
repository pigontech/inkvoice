// Resuming a schedule after its end date ends it, and the toast still said "Schedule resumed".

import { expect, test } from "bun:test";
import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import es from "@/i18n/locales/es.json";
import fr from "@/i18n/locales/fr.json";
import tr from "@/i18n/locales/tr.json";
import { resumedMessage } from "@/lib/resumed-toast";

test("a schedule that runs again is resumed, one past its end date is over", () => {
  expect(resumedMessage("active")).toBe("recurring.schedule_resumed");
  expect(resumedMessage("completed")).toBe("recurring.schedule_ended");
});

test("every language says the two apart", () => {
  for (const { recurring } of [en, de, es, fr, tr]) {
    expect(recurring.schedule_ended).toBeTruthy();
    expect(recurring.schedule_ended).not.toBe(recurring.schedule_resumed);
  }
});
