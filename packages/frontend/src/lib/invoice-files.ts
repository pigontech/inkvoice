import { ApiError } from "@/api/client";
import { MAX_RECEIPT_BYTES, receiptFileProblem } from "@/lib/receipt-file";

/** What the files of one invoice can be together, as the server has it. */
export const MAX_INVOICE_FILES = 10;
export const MAX_INVOICE_FILES_BYTES = 12 * 1024 * 1024;

/** A file as the customer gets it. */
export interface CustomerFile {
  id: string;
  file_name: string;
  content_type: string;
  size: number;
}

/** A file as the business has it on the invoice. */
export interface InvoiceFile extends CustomerFile {
  for_customer: boolean;
  created_by: string | null;
  created_at: string;
}

/** `invoice_files.*` key of why a file can't be added. */
export type InvoiceFileProblem = "wrong_type" | "empty" | "too_large" | "too_many" | "no_space";

export interface Room {
  files: number;
  bytes: number;
}

/** What still fits on an invoice with these files. */
export function roomLeft(files: { size: number }[]): Room {
  const used = files.reduce((sum, file) => sum + file.size, 0);
  return {
    files: Math.max(0, MAX_INVOICE_FILES - files.length),
    bytes: Math.max(0, MAX_INVOICE_FILES_BYTES - used),
  };
}

/** Checked before a file is sent, so the answer is instant. */
export function invoiceFileProblem(
  file: { name: string; type: string; size: number },
  room: Room,
): InvoiceFileProblem | null {
  if (receiptFileProblem(file) === "wrong_type") return "wrong_type";
  if (file.size === 0) return "empty";
  if (file.size > MAX_RECEIPT_BYTES) return "too_large";
  if (room.files === 0) return "too_many";
  if (file.size > room.bytes) return "no_space";
  return null;
}

/**
 * The same answers from the server: it reads the type from the file's bytes,
 * and somebody else may have added a file in the meantime.
 */
export function refusedInvoiceFile(err: unknown): InvoiceFileProblem | null {
  switch (err instanceof ApiError ? err.code : undefined) {
    case "FILE_TYPE_NOT_ALLOWED":
      return "wrong_type";
    case "FILE_TOO_LARGE":
      return "too_large";
    case "TOO_MANY_FILES":
      return "too_many";
    case "FILES_TOO_LARGE":
      return "no_space";
    default:
      return null;
  }
}

/** "hours.june.pdf" as "hours.june" and ".pdf": only the first part can be changed. */
export function splitFileName(name: string): { stem: string; ending: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? { stem: name.slice(0, dot), ending: name.slice(dot) }
    : { stem: name, ending: "" };
}
