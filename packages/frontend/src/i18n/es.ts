// The strings live in locales/es.json. The annotation makes tsc fail when a
// key is missing or extra compared with English.
import type { TranslationKeys } from "./en";
import dict from "./locales/es.json";

const es: TranslationKeys = dict;

export default es;
