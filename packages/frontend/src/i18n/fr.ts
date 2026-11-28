// The strings live in locales/fr.json. The annotation makes tsc fail when a
// key is missing or extra compared with English.
import type { TranslationKeys } from "./en";
import dict from "./locales/fr.json";

const fr: TranslationKeys = dict;

export default fr;
