// What somebody types finds a name in the lists that the browser filters. The
// same table is in the backend's search-text.test.ts, for those of the server.

import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import { bestMatches, matchesSearch, nameKey, searchScore } from "@/lib/search-text";

const FINDS: [string, string[]][] = [
  ["İstanbul Işık Ltd", ["istanbul", "ISTANBUL", "i\u0307stanbul", "ışık", "isik", "IŞIK"]],
  ["Österreichische Post", ["österr", "ÖSTERR", "osterr", "o\u0308sterr"]],
  ["Mu\u0308ller Straße", ["müller", "MULLER", "mu\u0308ller", "strasse", "STRAẞE", " straße "]],
  ["Les Sœurs Ærø", ["soeurs", "SŒURS", "aero", "ærø"]],
  ["Žółć Łódź", ["zolc", "żółć", "lodz", "ŁÓDŹ"]],
  ["Đà Nẵng", ["da nang", "ĐÀ NẴNG"]],
  ["Αθήνα Παππάς", ["αθηνα", "ΑΘΗΝΑ", "ΠΑΠΠΑΣ", "παππασ"]],
  ["Москва Ёлка", ["МОСКВА", "елка"]],
  ["서울 회사 ガラス", ["서울", "회사", "ガラス"]],
  ["ＡＢＣ商事 第Ⅱ工場", ["ＡＢＣ商事", "ａｂｃ", "第Ⅱ工場"]],
  ["ＮＴＴデータ Ⓐ", ["ＮＴＴデータ", "Ⓐ", "ⓐ"]],
  ["Արմեն Սարգսյան", ["Արմեն Սարգսյան", "արմեն", "ՍԱՐԳՍՅԱՆ"]],
  ["ᲗᲑᲘᲚᲘᲡᲘ", ["ᲗᲑᲘᲚᲘᲡᲘ", "თბილისი"]],
  ["क़लम 神社 a\u0336b", ["क़लम", "神社", "a\u0336b"]],
  ["L\u2019Atelier\u00a0d'Or", ["l'atelier d\u2019or"]],
  ["Net\u2011Shop 2024\u20132025", ["net-shop", "2024-2025"]],
  ["50% Rabatt_Shop [a-z] *neu* was? ^x \\y", ["50%", "t_s", "[a-z]", "*neu*", "s?", "^x", "\\y"]],
  ["INR Indian rupee", ["inr", "INR", "india"]],
];
const MISSES: [string, string[]][] = [
  ["Müller Straße", ["mulder", "strase", "m_ller", "m%r", "m*r", "m?ller", "[a-z]", "^", "\\"]],
];

test("a name is found whatever its capitals, marks and signs", () => {
  for (const [name, typed] of FINDS) {
    expect([name, typed.filter((text) => !matchesSearch(name, text))]).toEqual([name, []]);
  }
  for (const [name, typed] of MISSES) {
    expect([name, typed.filter((text) => matchesSearch(name, text))]).toEqual([name, []]);
  }
});

test("nothing typed is in everything, and no name holds nothing", () => {
  expect([matchesSearch(null, " "), matchesSearch(null, "a"), matchesSearch("a", "")]).toEqual([
    true,
    false,
    true,
  ]);
});

test("the better answer has the higher score", () => {
  const score = (name: string) => searchScore([name], "ÖNCE");
  expect(["önce", "Öncelikli", "En önce", "Sönce", "Son"].map(score)).toEqual([4, 3, 2, 1, 0]);
});

test("only what holds the text is left, the best match first", () => {
  const pages = ["Neue Rechnung", "Rechnungen", "Wiederkehrende Rechnungen", "Kunden"];
  const left = (typed: string) => bestMatches(pages, (page) => [page], typed);
  expect(left("RECHNUNGEN")).toEqual(["Rechnungen", "Wiederkehrende Rechnungen"]);
  expect(left("rechnung")).toEqual(["Rechnungen", "Neue Rechnung", "Wiederkehrende Rechnungen"]);
  expect([left(" "), left("xyz")]).toEqual([pages, []]);
});

test("two tags are one when only their capitals differ", () => {
  expect(nameKey("ÖNCELİKLİ")).toBe(nameKey("Öncelikli"));
  expect(nameKey("İnşaat")).toBe(nameKey("inşaat"));
  expect(nameKey("YILDIZ")).toBe(nameKey("Yıldız"));
  expect(nameKey("Côte")).not.toBe(nameKey("Cote"));
});

// Without a language these take the browser's: in Turkish "INR" becomes "ınr",
// and nobody finds the rupee.
test("no capitals in the browser's own language", async () => {
  const src = join(import.meta.dir, "..");
  const found: string[] = [];
  for await (const file of new Glob("**/*.{ts,tsx}").scan(src)) {
    if (file.startsWith("tests/")) continue;
    const text = await Bun.file(join(src, file)).text();
    if (/\.toLocale(Lower|Upper)Case\(\s*\)/.test(text)) found.push(file);
  }
  expect(found).toEqual([]);
});
