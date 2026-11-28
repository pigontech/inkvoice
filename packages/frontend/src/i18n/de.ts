// The strings live in locales/de.json. The annotation makes tsc fail when a
// key is missing or extra compared with English.
import type { TranslationKeys } from "./en";
import dict from "./locales/de.json";

const de: TranslationKeys = dict;

export default de;
