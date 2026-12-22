// The expense form checks a chosen receipt before sending it, and shows its size.

import { describe, expect, test } from "bun:test";
import { formatFileSize, MAX_RECEIPT_BYTES, receiptFileProblem } from "@/lib/receipt-file";

describe("receiptFileProblem", () => {
  test("takes photos and PDFs up to 10 MB", () => {
    expect(receiptFileProblem({ name: "a.pdf", type: "application/pdf", size: 1200 })).toBeNull();
    expect(
      receiptFileProblem({ name: "a.jpg", type: "image/jpeg", size: MAX_RECEIPT_BYTES }),
    ).toBeNull();
  });

  test("goes by the name when the browser does not know the type", () => {
    expect(receiptFileProblem({ name: "IMG_0042.HEIC", type: "", size: 5000 })).toBeNull();
  });

  test("refuses other files and files over 10 MB", () => {
    expect(receiptFileProblem({ name: "notes.txt", type: "text/plain", size: 10 })).toBe(
      "wrong_type",
    );
    expect(
      receiptFileProblem({ name: "a.pdf", type: "application/pdf", size: MAX_RECEIPT_BYTES + 1 }),
    ).toBe("too_large");
  });
});

describe("formatFileSize", () => {
  test("shows kilobytes whole and megabytes to one decimal", () => {
    expect(formatFileSize(300, "en-US")).toBe("1 KB");
    expect(formatFileSize(870_400, "en-US")).toBe("850 KB");
    expect(formatFileSize(2_516_582, "en-US")).toBe("2.4 MB");
    expect(formatFileSize(2_516_582, "de-DE")).toBe("2,4 MB");
    expect(formatFileSize(0, "en-US")).toBe("0 KB");
  });

  test("counts in octets in French", () => {
    expect(formatFileSize(870_400, "fr-FR")).toBe("850 Ko");
    expect(formatFileSize(2_516_582, "fr-FR")).toBe("2,4 Mo");
  });
});
