import type { Context } from "hono";
import { getEnv } from "./env";
import { HttpError } from "./http-error";

// Files people upload: the receipt of an expense and the files of an invoice.
// A photo or a PDF, stored in the database and served back by this server.

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export type UploadContentType = "image/jpeg" | "image/png" | "image/heic" | "application/pdf";

/** The file extensions of each accepted type; the first is the one a file without one gets. */
export const UPLOAD_EXTENSIONS: Record<UploadContentType, readonly string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/heic": ["heic", "heif"],
  "application/pdf": ["pdf"],
};

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

/**
 * Identify an upload by its leading bytes rather than trusting the declared
 * Content-Type, so a renamed HTML or SVG file can never be stored and served
 * back as a photo or a PDF. Returns null for anything that is not one of the
 * accepted formats.
 */
export function sniffUploadType(bytes: Uint8Array): UploadContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }
  // ISO-BMFF: [size:4]["ftyp"][major brand:4]
  if (bytes.length >= 12) {
    const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (box === "ftyp" && HEIC_BRANDS.has(brand)) return "image/heic";
  }
  return null;
}

/** A readable name without path parts, control and quote characters; empty when nothing is left. */
export function cleanFileName(name: string | undefined): string {
  const last = (name || "").split(/[\\/]/).pop() ?? "";
  return Array.from(last)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f && ch !== '"';
    })
    .join("")
    .trim();
}

/**
 * Every visitor of a demo has the same account, so what one of them uploads or
 * imports would be on the pages of all the others until the next reset.
 */
export function refuseUploadInDemo(): void {
  if (getEnv().DEMO_MODE) {
    throw new HttpError(403, "The demo takes no files", undefined, "DEMO_UPLOADS_OFF");
  }
}

/**
 * The file of a multipart/form-data upload, from the first of `fields` that
 * has one, and the form's other fields. Refuses a request without a file.
 */
export async function readUpload(
  c: Context,
  ...fields: string[]
): Promise<{ file: File; form: Record<string, unknown> }> {
  let form: Record<string, unknown>;
  try {
    form = await c.req.parseBody();
  } catch {
    throw new HttpError(400, "Expected a multipart/form-data upload");
  }
  const file = fields.map((field) => form[field]).find((value) => value != null);
  if (!file || !(file instanceof File)) {
    throw new HttpError(400, "No file provided (multipart field 'file')");
  }
  return { file, form };
}

/** Answers with a stored file: shown in the browser, or saved when `download` is set. */
export function uploadResponse(
  c: Context,
  file: { file_name: string; content_type: string; size: number; content: Uint8Array<ArrayBuffer> },
  download: boolean,
) {
  const disposition = download ? "attachment" : "inline";
  const asciiName = file.file_name.replace(/[^\x20-\x7e]/g, "_");
  // c.header (not c.body's header argument) so these replace the app-wide
  // CSP the security middleware already set.
  c.header("Content-Type", file.content_type);
  c.header("Content-Length", String(file.size));
  c.header(
    "Content-Disposition",
    `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
  );
  // Browsers' PDF viewers do not run in a sandboxed document, so a PDF shown
  // inline goes without `sandbox`. It still cannot run as a page: the type is
  // the one read from the file's bytes, and nosniff holds the browser to it.
  const inlinePdf = !download && file.content_type === "application/pdf";
  c.header(
    "Content-Security-Policy",
    inlinePdf ? "default-src 'none'" : "default-src 'none'; sandbox",
  );
  c.header("Cache-Control", "private, no-store");
  return c.body(file.content);
}
