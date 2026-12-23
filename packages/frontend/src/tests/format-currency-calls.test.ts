// Every amount on screen names its currency. formatCurrency falls back to USD,
// so a call without one shows $ in a workspace that bills in another currency.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "tests" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The arguments of each formatCurrency(...) call in a source file. */
function formatCurrencyCalls(source: string): string[][] {
  const calls: string[][] = [];
  for (const match of source.matchAll(/\bformatCurrency\(/g)) {
    const args: string[] = [];
    let depth = 0;
    let current = "";
    for (let i = match.index + match[0].length; i < source.length; i++) {
      const ch = source[i];
      if (depth === 0 && ch === ")") break;
      if (depth === 0 && ch === ",") {
        args.push(current);
        current = "";
        continue;
      }
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) depth--;
      current += ch;
    }
    args.push(current);
    calls.push(args.map((a) => a.trim()).filter(Boolean));
  }
  return calls;
}

describe("formatCurrency calls", () => {
  const calls = sourceFiles(root).flatMap((file) =>
    formatCurrencyCalls(readFileSync(file, "utf8")).map((args) => ({
      file: relative(root, file),
      args,
    })),
  );

  test("finds the calls", () => {
    expect(calls.length).toBeGreaterThan(50);
  });

  test("every call passes a currency", () => {
    expect(calls.filter((call) => call.args.length < 2)).toEqual([]);
  });

  test("what is summed over a customer's documents is in the base currency", () => {
    const sums = calls.filter((c) => /availableCredit|total_revenue|outstanding/.test(c.args[0]));
    expect(sums.length).toBeGreaterThan(2);
    expect(sums.filter((call) => !/^base_?currency$/i.test(call.args[1]))).toEqual([]);
  });
});
