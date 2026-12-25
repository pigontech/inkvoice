// CSV files as Excel on Windows saves them: not in UTF-8, but in the character
// set of the country. The preview reads them and gives the text to import.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import "../plugins"; // registers time-tracker so its migrations run
import { runPluginMigrations } from "../plugins/runner";
import { createToken } from "../services/api-token.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-csv-letters.db";
let app: Hono;
let token: string;

const removeFiles = () => {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeFiles();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  const { id } = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  token = createToken(id, "import", []).token;
});

afterAll(() => {
  closeDatabase();
  removeFiles();
});

beforeEach(() => updateSettings({ company_country: "", locale: "en-US" }));

/** The bytes of a text in a character set where each of its characters has one byte, or two in East Asia. */
function encode(text: string, page: string): Uint8Array {
  const decoder = new TextDecoder(page as "windows-1252");
  const letters = new Map<string, number[]>();
  const add = (...bytes: number[]) => {
    const letter = decoder.decode(Uint8Array.from(bytes));
    if (!letters.has(letter)) letters.set(letter, bytes);
  };
  for (let byte = 0; byte < 256; byte++) add(byte);
  if (/^(shift_jis|gbk|big5|euc-kr)$/.test(page)) {
    for (let lead = 0x81; lead < 0xff; lead++) {
      for (let trail = 0x40; trail < 0xff; trail++) add(lead, trail);
    }
  }
  return Uint8Array.from(
    [...text].flatMap((letter) => {
      const bytes = letters.get(letter);
      if (!bytes) throw new Error(`${page} has no ${letter}`);
      return bytes;
    }),
  );
}

const utf16 = (text: string) => new Uint8Array(Buffer.from(`\ufeff${text}`, "utf16le"));

const PATHS = {
  customers: "/customers",
  products: "/products",
  expenses: "/expenses",
  invoices: "/invoices",
  time: "/plugins/time-tracker",
};

async function post(path: string, body: FormData | string) {
  const res = await app.request(`/api/v1${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(typeof body === "string" && { "Content-Type": "application/json" }),
    },
    body,
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Record<string, any> }).data;
}

async function preview(resource: keyof typeof PATHS, ...files: Uint8Array[]) {
  const form = new FormData();
  for (const bytes of files) form.append("csv", new File([bytes as BlobPart], "file.csv"));
  return post(`${PATHS[resource]}/import/preview`, form);
}

/** Both steps as the web app does them: the text of the preview, else the file as UTF-8. */
async function importFile(resource: keyof typeof PATHS, bytes: Uint8Array) {
  const { csv, suggested_mapping } = await preview(resource, bytes);
  const done = await post(
    `${PATHS[resource]}/import`,
    JSON.stringify({
      csv: csv ?? new TextDecoder().decode(bytes),
      mapping: suggested_mapping,
      dry_run: false,
    }),
  );
  expect(done).toMatchObject({ created: 1, errors: [] });
}

const has = (table: string, column: string, value: string) =>
  !!getDb().query(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(value);

describe("the character set of the country", () => {
  test("Germany", async () => {
    updateSettings({ company_country: "DE" });
    const name = "Müller & Söhne, Größe €";
    await importFile("customers", encode(`Name;Email\r\n${name};a@b.test`, "windows-1252"));
    expect(has("customers", "name", name)).toBe(true);
  });

  test("France", async () => {
    updateSettings({ company_country: "FR" });
    const vendor = "Hôtel de l’Œuvre à Orléans";
    const csv = `Vendor;Date;Amount\r\n${vendor};28/12/2026;12,50`;
    await importFile("expenses", encode(csv, "windows-1252"));
    expect(has("expenses", "vendor", vendor)).toBe(true);
  });

  test("Türkiye", async () => {
    updateSettings({ company_country: "TR" });
    const name = "Işık Danışmanlığı";
    await importFile("products", encode(`Name;Price\r\n${name};12,50`, "windows-1254"));
    expect(has("products", "name", name)).toBe(true);
  });

  test("Poland, by the language as no country is set", async () => {
    updateSettings({ locale: "pl-PL" });
    const client = "Żółć Świętosława Łąka";
    const csv = `Invoice Number;Client;Issue Date;Total\r\nPL-1;${client};28.12.2026;100,00`;
    await importFile("invoices", encode(csv, "windows-1250"));
    expect(has("customers", "name", client)).toBe(true);
  });

  test("the country comes before the language", async () => {
    updateSettings({ company_country: "DE", locale: "tr-TR" });
    const { sample_rows } = await preview("customers", encode("Name\nÐorð", "windows-1252"));
    expect(sample_rows).toEqual([["Ðorð"]]);
  });

  test("the others", async () => {
    const names: [string, string, string][] = [
      ["GR", "windows-1253", "Καφενείο Αθήνα"],
      ["BG", "windows-1251", "Кафе София"],
      ["LT", "windows-1257", "Šiaulių kavinė"],
      ["CZ", "windows-1250", "Příliš žluťoučký kůň"],
      ["RS", "windows-1250", "Kafić Đorđe"],
      ["UA", "windows-1251", "Кав'ярня Київ"],
      ["IL", "windows-1255", "בית קפה"],
      ["AE", "windows-1256", "مقهى دبي"],
      ["VN", "windows-1258", "Cà phê Đông"],
      ["TH", "windows-874", "ร้านกาแฟ"],
      ["JP", "shift_jis", "カフェ"],
      ["CN", "gbk", "咖啡馆"],
      ["TW", "big5", "咖啡館"],
      ["KR", "euc-kr", "커피숍"],
    ];
    for (const [company_country, page, name] of names) {
      updateSettings({ company_country });
      const { sample_rows } = await preview("customers", encode(`Name\n${name}`, page));
      expect(sample_rows).toEqual([[name]]);
    }
  });

  test("the others, by the language as no country is set", async () => {
    for (const [locale, page, name] of [
      ["ja-JP", "shift_jis", "珈琲"],
      ["zh-CN", "gbk", "咖啡馆"],
      ["ar-SA", "windows-1256", "مقهى"],
    ]) {
      updateSettings({ locale });
      const { sample_rows } = await preview("customers", encode(`Name\n${name}`, page));
      expect(sample_rows).toEqual([[name]]);
    }
  });

  test("Windows in English or French writes Western letters there", async () => {
    const rows = ["Domino’s", "Müller", "Créée à Évian"];
    for (const company_country of ["SG", "HK", "AE", "MA", "IL"]) {
      updateSettings({ company_country });
      const file = encode(`Name\n${rows.join("\n")}`, "windows-1252");
      expect((await preview("customers", file)).sample_rows).toEqual(rows.map((name) => [name]));
    }
  });
});

describe("the other files", () => {
  const csv = "Date,Client,Project,Notes,Hours\n2026-12-28,Jürgen Ağaoğlu,Łódź,Entwürfe,1.5";

  test("UTF-16, as Excel's Unicode text", async () => {
    await importFile("time", utf16(csv.replaceAll(",", "\t")));
    expect(has("tt_projects", "name", "Łódź")).toBe(true);
    expect(has("customers", "name", "Jürgen Ağaoğlu")).toBe(true);
  });

  test("UTF-8 with and without its mark: the browser's own text is right", async () => {
    for (const mark of ["", "\ufeff"]) {
      for (const resource of Object.keys(PATHS) as (keyof typeof PATHS)[]) {
        const data = await preview(resource, new TextEncoder().encode(mark + csv));
        expect(data).not.toHaveProperty("csv");
        expect(data.headers[0]).toBe("Date");
        expect(data.sample_rows[0]).toContain("Jürgen Ağaoğlu");
      }
    }
  });

  test("Harvest's two files, one of them saved again by Excel", async () => {
    const report =
      "Issue Date,Last Payment Date,ID,Client,Invoice Amount\n2026-12-28,,HV-1,Käthe Groß,100.0";
    const lines =
      "Invoice ID,Client,Item Description,Item Quantity,Item Unit Price\nHV-1,Käthe Groß,Entwürfe,1.0,100.0";
    const { csv: joined, lines_without_invoice } = await preview(
      "invoices",
      new TextEncoder().encode(report),
      encode(lines, "windows-1252"),
    );
    expect(joined).toContain("Käthe Groß");
    expect(joined).toContain("Entwürfe");
    expect(lines_without_invoice).toBe(0);
  });
});
