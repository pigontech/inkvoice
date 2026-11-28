// The strings live in locales/tr.json. The annotation makes tsc fail when a
// key is missing or extra compared with English.
import type { TranslationKeys } from "./en";
import dict from "./locales/tr.json";

const tr: TranslationKeys = dict;

export default tr;
