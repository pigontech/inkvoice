// Reads a multipart/form-data body without copying its files. Request.formData()
// holds an upload about four times over while it reads it, which is much for a
// file of many megabytes.

export interface FormPart {
  /** The part's content: a view into the body, not a copy. */
  bytes: Uint8Array;
  /** Null for a plain field. */
  fileName: string | null;
}

/** The parts of a form by their field name; null when the body is not one. */
export function readMultipart(
  body: Uint8Array,
  contentType: string | undefined,
): Map<string, FormPart> | null {
  const found = /^multipart\/form-data;.*?boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(
    contentType ?? "",
  );
  if (!found) return null;
  const delimiter = `--${found[1] ?? found[2]}`;
  const data = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const parts = new Map<string, FormPart>();
  let at = data.indexOf(delimiter);
  while (at >= 0) {
    const headers = at + delimiter.length;
    if (data.toString("latin1", headers, headers + 2) === "--") return parts;
    const start = data.indexOf("\r\n\r\n", headers) + 4;
    // An empty part ends with the line break its headers end with.
    const end = start < 4 ? -1 : data.indexOf(`\r\n${delimiter}`, start - 2);
    if (end < 0) return null;
    const head = data.toString("utf8", headers, start);
    const name = /;\s*name="([^"]*)"/i.exec(head)?.[1];
    if (name !== undefined) {
      parts.set(name, {
        bytes: body.subarray(start, Math.max(start, end)),
        fileName: /;\s*filename="([^"]*)"/i.exec(head)?.[1] ?? null,
      });
    }
    at = end + 2;
  }
  return null;
}
