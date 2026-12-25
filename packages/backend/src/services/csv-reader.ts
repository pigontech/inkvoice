import { countryCode } from "../utils/country";
import {
  amountReader,
  type DateOrder,
  type DateRead,
  detectDateOrder,
  fileDecimal,
  firstUnprovenDate,
} from "../utils/csv-values";
import { decode, decodeFile, type WindowsPage } from "../utils/decode-file";
import { getSetting } from "./settings.service";

// What a CSV file doesn't say itself, the settings of the workspace do: its
// letters, its decimal sign, and whether the day or the month comes first.

/** The character set of Windows by country, and by language where no country is set. Any other is Western. */
const WINDOWS_PAGES: [WindowsPage, countries: string, languages: string][] = [
  ["windows-1250", "PL CZ SK HU SI HR RO RS BA ME AL", "pl cs sk hu sl hr ro sr bs sq"],
  ["windows-1251", "BG UA RU BY MK KZ KG", "bg uk ru be mk kk ky"],
  ["windows-1253", "GR CY", "el"],
  ["windows-1254", "TR", "tr"],
  ["windows-1255", "IL", "he"],
  [
    "windows-1256",
    "AE BH DJ DZ EG IQ JO KM KW LB LY MA MR OM PS QA SA SD SO SY TN YE IR PK",
    "ar fa ur",
  ],
  ["windows-1257", "EE LV LT", "et lv lt"],
  ["windows-1258", "VN", "vi"],
  ["windows-874", "TH", "th"],
  ["shift_jis", "JP", "ja"],
  ["gbk", "CN SG", "zh"],
  ["big5", "TW HK MO", ""],
  ["euc-kr", "KR", "ko"],
];

/**
 * Where Windows in English or French saves Western letters too, as in Singapore,
 * Dubai and Casablanca. Of those no word has three in a row, not even "créée"
 * or "l’École", and every text in the letters of these countries does.
 */
const OR_WESTERN = new Set("windows-1255 windows-1256 windows-874 gbk big5 euc-kr".split(" "));
const THREE_IN_A_ROW = /[^\0-\x7f]{3}/;

function windowsPage(bytes: Uint8Array): WindowsPage {
  const country = countryCode(getSetting("company_country") ?? "");
  const language = (getSetting("locale") ?? "").split("-")[0].toLowerCase();
  const page = WINDOWS_PAGES.find(([, countries, languages]) =>
    country ? countries.split(" ").includes(country) : languages.split(" ").includes(language),
  )?.[0];
  const western =
    !page || (OR_WESTERN.has(page) && !THREE_IN_A_ROW.test(decode(bytes, "windows-1252")));
  return western ? "windows-1252" : page;
}

/**
 * The text of an uploaded CSV. The browser reads every file as UTF-8, so for
 * one that isn't, the preview answers with `csv`: the text that the import has
 * to send.
 */
export async function readCsvUpload(file: File): Promise<{ text: string; csv?: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { text, encoding } = decodeFile(bytes, () => windowsPage(bytes));
  return encoding === "utf-8" ? { text } : { text, csv: text };
}

/**
 * A reader for each number column of a file. When a column doesn't show its
 * decimal sign, the file's other ones do, else the number format decides.
 */
export function numberReaders(columns: string[][]): ((cell: string) => number | null)[] {
  const inFile = fileDecimal(columns);
  const inFormat = getSetting("number_format")?.endsWith(",00") ? "," : ".";
  return columns.map((column) => amountReader(column, inFile, inFormat));
}

/**
 * How the dates of a CSV file are read: by the file itself, else by the date
 * format and the region. `date_read` is for the preview, so that whoever
 * imports the file sees how one like 05/12/2026 was read.
 */
export function readDateOrder(values: string[]): { order: DateOrder; date_read: DateRead | null } {
  const order = detectDateOrder(
    values,
    getSetting("date_format") ?? undefined,
    getSetting("locale") ?? undefined,
  );
  return { order, date_read: firstUnprovenDate(values, order) };
}
