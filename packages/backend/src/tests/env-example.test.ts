import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getEnv, resetEnvCache } from "../utils/env";

const root = join(import.meta.dir, "../../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const example = read(".env.example");
const names = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);

describe(".env.example", () => {
  test("no comment stands behind a value: Docker Compose takes it for the value when that is empty", () => {
    expect(example.split("\n").filter((line) => /^[A-Z].*#/.test(line))).toEqual([]);
  });

  test("has every setting that the server reads", () => {
    const settings = [
      ...read("packages/backend/src/utils/env.ts").matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g),
    ];
    const missing = new Set(settings.map((m) => m[1]).filter((name) => !names.includes(name)));
    expect([...missing]).toEqual(["NODE_ENV"]);
  });

  test("docker-compose.yml passes on every setting", () => {
    const compose = read("docker-compose.yml");
    const fixed = ["DATABASE_PATH", "PORT", "HOST"];
    expect(names.filter((name) => !compose.includes(`\${${name}:`)).sort()).toEqual(fixed.sort());
  });
});

describe("a value that is only a comment", () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const name of ["NODE_ENV", "JWT_SECRET", "PDF_RENDERER_URL", "SMTP_HOST", "SMTP_PASS"]) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    resetEnvCache();
  });

  test("counts as not set", () => {
    process.env.PDF_RENDERER_URL = "# e.g. http://gotenberg:3000";
    process.env.SMTP_HOST = "# SMTP server hostname";
    process.env.SMTP_PASS = "#not a comment";
    resetEnvCache();
    expect(getEnv()).toMatchObject({
      PDF_RENDERER_URL: "",
      SMTP_HOST: "",
      SMTP_PASS: "#not a comment",
    });
  });

  test("is no secret to sign sessions with", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "# JWT signing secret (min 32 chars): openssl rand -base64 48";
    resetEnvCache();
    expect(() => getEnv()).toThrow("JWT_SECRET environment variable must be set");
  });
});
