// What the import panel says about a backup that a limit stops.

import { describe, expect, test } from "bun:test";
import { ApiError } from "@/api/client";
import { createT } from "@/i18n";
import { backupProblem, uploadBrokeOff } from "@/lib/backup-import";

const MB = 1024 * 1024;
const limits = { backup_import_bytes: 50 * MB, backup_import_database_bytes: 100 * MB };
const en = createT("en");

describe("backupProblem", () => {
  test("names the server's own limit, in the reader's units", () => {
    const tooLarge = new ApiError("too large", 413, undefined, "BACKUP_TOO_LARGE");
    expect(backupProblem(tooLarge, limits, en, "en-US")).toContain("larger than 50 MB");
    expect(backupProblem(tooLarge, limits, createT("fr"), "fr-FR")).toContain("50 Mo");
    const database = new ApiError("too large", 413, undefined, "BACKUP_DATABASE_TOO_LARGE");
    expect(backupProblem(database, limits, en, "en-US")).toContain("larger than 100 MB");
  });

  test("counts what a refused preview holds too much of", () => {
    for (const refusal of [
      { error: "x", code: "BACKUP_TOO_MANY_DOCUMENTS", documents: 12500, limit: 9000 },
      { error: "x", code: "BACKUP_TOO_MANY_RECORDS", records: 12500, limit: 9000 },
    ]) {
      const text = backupProblem(refusal, limits, en, "en-US");
      expect(text).toContain("12,500");
      expect(text).toContain("9,000");
    }
  });

  test("passes on what it does not know", () => {
    const refusal = { error: "The workspace is full", code: "SOMETHING_ELSE" };
    expect(backupProblem(refusal, limits, en, "en-US")).toBe("The workspace is full");
    const err = new ApiError("Not a backup", 400, undefined, "BACKUP_UNREADABLE");
    expect(backupProblem(err, null, en, "en-US")).toBe("Not a backup");
  });
});

describe("uploadBrokeOff", () => {
  test("a lost connection, or a proxy that gave up", () => {
    // What fetch throws in Chrome, Safari and Firefox.
    for (const text of ["Failed to fetch", "Load failed", "NetworkError when attempting"])
      expect(uploadBrokeOff(new TypeError(text))).toBe(true);
    for (const status of [408, 499, 502, 504])
      expect(uploadBrokeOff(new ApiError("Request failed", status))).toBe(true);
  });

  test("not an answer of the server itself", () => {
    expect(uploadBrokeOff(new ApiError("Not a backup", 400, undefined, "BAD_ZIP"))).toBe(false);
    expect(uploadBrokeOff(new ApiError("Refused", 502, undefined, "UPSTREAM"))).toBe(false);
    expect(uploadBrokeOff(new ApiError("Request failed", 500))).toBe(false);
    expect(uploadBrokeOff(new ApiError("Request failed", 413))).toBe(false);
  });
});
