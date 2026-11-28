// Display names for invoice languages and e-invoice formats. Language names
// are written in their own language, so they need no translation.

/** Languages an invoice can be rendered in (the invoice `locale` field). */
export const INVOICE_LOCALES = [
  "en-US",
  "en-GB",
  "de-DE",
  "fr-FR",
  "es-ES",
  "it-IT",
  "pt-BR",
  "nl-NL",
  "tr-TR",
  "ja-JP",
  "zh-CN",
] as const;

const LOCALE_NAMES: Record<string, string> = {
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  "de-DE": "Deutsch",
  "fr-FR": "Français",
  "es-ES": "Español",
  "it-IT": "Italiano",
  "pt-BR": "Português (Brasil)",
  "pt-PT": "Português",
  "nl-NL": "Nederlands",
  "tr-TR": "Türkçe",
  "ja-JP": "日本語",
  "zh-CN": "中文",
};

export function localeName(code: string): string {
  return LOCALE_NAMES[code] ?? code;
}

const EINVOICE_FORMAT_NAMES: Record<string, string> = {
  zugferd: "ZUGFeRD",
  xrechnung: "XRechnung",
  peppol: "PEPPOL",
};

export function einvoiceFormatName(format: string): string {
  return EINVOICE_FORMAT_NAMES[format] ?? format;
}
