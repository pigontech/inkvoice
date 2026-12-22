/** What the server takes as an expense receipt: one photo or PDF, up to 10 MB. */
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** For the file picker. The server decides by the file's bytes, not by this. */
export const RECEIPT_ACCEPT =
  "application/pdf,image/jpeg,image/png,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.heic,.heif";

const RECEIPT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
  "image/heif",
]);
const RECEIPT_EXTENSION = /\.(pdf|jpe?g|png|heic|heif)$/i;

/**
 * Why a chosen file can't be a receipt, checked before it is sent so the
 * answer is instant. A browser may not know a HEIC photo's type, so the name
 * counts too.
 */
export function receiptFileProblem(file: {
  name: string;
  type: string;
  size: number;
}): "too_large" | "wrong_type" | null {
  if (!RECEIPT_TYPES.has(file.type) && !RECEIPT_EXTENSION.test(file.name)) return "wrong_type";
  if (file.size > MAX_RECEIPT_BYTES) return "too_large";
  return null;
}

/** A file size as people read it: "850 KB", "2.4 MB". French counts in octets: "2,4 Mo". */
export function formatFileSize(bytes: number, locale?: string): string {
  const byte = locale?.startsWith("fr") ? "o" : "B";
  const kb = bytes / 1024;
  if (kb < 1000) {
    return `${Math.max(bytes > 0 ? 1 : 0, Math.round(kb)).toLocaleString(locale)} K${byte}`;
  }
  return `${(kb / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} M${byte}`;
}
