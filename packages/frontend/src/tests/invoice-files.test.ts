// The files card checks what is picked before sending it, and says how much still fits.

import { describe, expect, test } from "bun:test";
import { ApiError } from "@/api/client";
import {
  invoiceFileProblem,
  MAX_INVOICE_FILES_BYTES,
  refusedInvoiceFile,
  roomLeft,
  splitFileName,
} from "@/lib/invoice-files";

const MB = 1024 * 1024;
const pdf = (size: number) => ({ name: "hours.pdf", type: "application/pdf", size });

describe("roomLeft", () => {
  test("counts files and bytes down to nothing", () => {
    expect(roomLeft([])).toEqual({ files: 10, bytes: 12 * MB });
    expect(roomLeft([{ size: 4 * MB }, { size: MB }])).toEqual({ files: 8, bytes: 7 * MB });
    expect(roomLeft(Array(11).fill({ size: 2 * MB }))).toEqual({ files: 0, bytes: 0 });
  });
});

describe("invoiceFileProblem", () => {
  const empty = roomLeft([]);

  test("takes a photo or a PDF that fits", () => {
    expect(invoiceFileProblem(pdf(10 * MB), empty)).toBeNull();
    expect(invoiceFileProblem({ name: "IMG_1.HEIC", type: "", size: 10 }, empty)).toBeNull();
    expect(invoiceFileProblem(pdf(2 * MB), { files: 1, bytes: 2 * MB })).toBeNull();
  });

  test("says why a file can't be added", () => {
    expect(invoiceFileProblem({ name: "a.svg", type: "image/svg+xml", size: 9 }, empty)).toBe(
      "wrong_type",
    );
    expect(invoiceFileProblem(pdf(0), empty)).toBe("empty");
    expect(invoiceFileProblem(pdf(10 * MB + 1), empty)).toBe("too_large");
    expect(invoiceFileProblem(pdf(1), { files: 0, bytes: MB })).toBe("too_many");
    expect(invoiceFileProblem(pdf(2 * MB + 1), { files: 1, bytes: 2 * MB })).toBe("no_space");
  });
});

test("refusedInvoiceFile reads the server's codes and leaves other errors alone", () => {
  const refused = (code?: string) => refusedInvoiceFile(new ApiError("No", 400, undefined, code));
  expect(refused("FILE_TYPE_NOT_ALLOWED")).toBe("wrong_type");
  expect(refused("FILE_TOO_LARGE")).toBe("too_large");
  expect(refused("TOO_MANY_FILES")).toBe("too_many");
  expect(refused("FILES_TOO_LARGE")).toBe("no_space");
  expect(refused("FORBIDDEN")).toBeNull();
  expect(refusedInvoiceFile(new Error("offline"))).toBeNull();
});

test("the limits are the server's", async () => {
  const server = await import("../../../backend/src/services/invoice-attachment.service");
  expect(MAX_INVOICE_FILES_BYTES).toBe(server.MAX_BYTES_PER_INVOICE);
  expect(roomLeft([]).files).toBe(server.MAX_FILES_PER_INVOICE);
});

test("splitFileName keeps the ending apart", () => {
  expect(splitFileName("hours.june.pdf")).toEqual({ stem: "hours.june", ending: ".pdf" });
  expect(splitFileName("file")).toEqual({ stem: "file", ending: "" });
});
