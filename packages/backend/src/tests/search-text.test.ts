// A search finds a name however it is typed. The same table is in the
// frontend's search-text.test.ts, for the lists that the browser filters.

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { resetEnvCache } from "../utils/env";
import { foldSearch, foundIn, nameKey, searchPattern } from "../utils/search-text";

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
];
const MISSES: [string, string[]][] = [
  ["Müller Straße", ["mulder", "strase", "m_ller", "m%r", "m*r", "m?ller", "[a-z]", "^", "\\"]],
];

describe("what is typed", () => {
  const db = new Database(":memory:");
  db.run("CREATE TABLE names (name TEXT)");
  const finds = (name: string, typed: string) => {
    db.run("DELETE FROM names");
    db.run("INSERT INTO names VALUES (?)", [name]);
    const found = db
      .query(`SELECT COUNT(*) AS n FROM names WHERE ${foundIn("name")}`)
      .get(searchPattern(typed)) as { n: number };
    return found.n === 1;
  };

  test("finds a name whatever its capitals, marks and signs", () => {
    for (const [name, typed] of FINDS) {
      expect([name, typed.filter((text) => !finds(name, text))]).toEqual([name, []]);
    }
  });

  test("finds no other name, and is no pattern of its own", () => {
    for (const [name, typed] of MISSES) {
      expect([name, typed.filter((text) => finds(name, text))]).toEqual([name, []]);
    }
  });

  test("is nothing to look for when no letter is left", () => {
    for (const typed of [undefined, "", "  \u00a0", "\u0307", "\0"]) {
      expect(searchPattern(typed)).toBeNull();
    }
  });

  test("never makes a pattern that SQLite refuses, however long it is", () => {
    for (let code = 0x20; code < 0x2100; code++) {
      const pattern = searchPattern(`x${String.fromCharCode(code).repeat(300)}`) ?? "";
      expect(Buffer.byteLength(pattern)).toBeLessThan(50_000);
    }
    expect(finds("ö".repeat(400), "o".repeat(3000))).toBe(true);
  });

  test("has no more calls inside each other than an SQLite before 3.46 can read", () => {
    expect(foundIn("name")).not.toMatch(/(replace\(){11}/);
  });

  test("two names are one when only their capitals differ", () => {
    expect(nameKey("ÖNCELİKLİ")).toBe(nameKey("Öncelikli"));
    expect(nameKey("YILDIZ")).toBe(nameKey("Yıldız"));
    expect(nameKey("Côte")).not.toBe(nameKey("Cote"));
    expect(foldSearch("Côte")).toBe(foldSearch("Cote"));
  });
});

describe("the lists", () => {
  const TEST_DB = "./data/test-search-text.db";
  let app: Hono;
  let token: string;
  const removeFiles = () => {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        unlinkSync(TEST_DB + suffix);
      } catch {}
    }
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect([path, res.status]).toEqual([path, method === "POST" ? 201 : 200]);
    return res.text();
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
    await seed();
    app = createApp();
    const { id } = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
      id: string;
    };
    token = createToken(id, "search", []).token;
  });

  afterAll(() => {
    closeDatabase();
    removeFiles();
  });

  test("find a name in the list, in its CSV file and in a field of one's own", async () => {
    const name = "Çelik Straße";
    const { key } = JSON.parse(
      await call("POST", "/custom-fields", { place: "customer", label: "Objekt", type: "text" }),
    ).data;
    const customer = JSON.parse(await call("POST", "/customers", { name })).data.id;
    await call("POST", "/customers", { name: "Own field", custom_fields: { [key]: name } });
    await call("POST", "/customers", { name: "Celia Strand" });
    const dates = { issue_date: "2026-12-01", due_date: "2026-12-31" };
    const items = [{ description: "x", quantity: 1, unit_price: 10 }];
    await call("POST", "/products", { name, unit_price: 1 });
    await call("POST", "/expenses", { vendor: name, amount: 5, expense_date: "2026-12-01" });
    await call("POST", "/invoices", { customer_id: customer, ...dates, items });
    await call("POST", "/quotes", { customer_id: customer, issue_date: "2026-12-01", items });

    const search = `search=${encodeURIComponent("CELIK STRASSE")}`;
    for (const list of ["customers", "products", "expenses", "invoices", "quotes"]) {
      const { total } = JSON.parse(await call("GET", `/${list}?${search}`)).data;
      expect([list, total]).toEqual([list, list === "customers" ? 2 : 1]);
      if (list === "quotes") continue;
      const csv = await call("GET", `/${list}/export/csv?${search}`);
      expect([list, csv.includes(name), csv.includes("Celia")]).toEqual([list, true, false]);
    }
  });
});
