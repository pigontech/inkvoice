// The strings live in locales/en.json so translation tools can read them.
// English is the source language and the type source for every other one.
import en from "./locales/en.json";

type DeepStringify<T> = {
  [K in keyof T]: T[K] extends string ? string : DeepStringify<T[K]>;
};

export type TranslationKeys = DeepStringify<typeof en>;
export default en;
