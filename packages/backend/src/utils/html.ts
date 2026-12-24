// Escaping helpers for values interpolated into HTML templates via Mustache's
// unescaped triple-brace (`{{{ }}}`). Address / bank-details fields keep line
// breaks as `<br>`, so they cannot be rendered with double-brace escaping; we
// instead escape the user-supplied parts here and insert the only markup (the
// `<br>`) ourselves, so injected tags render as inert text regardless of CSP.

/** Escape the five HTML-significant characters. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escape a multi-line string, then turn newlines into `<br>` for HTML display. */
export function escapeMultiline(value: string): string {
  return escapeHtml(value).replace(/\r?\n/g, "<br>");
}

/** Collapse a multi-line address onto one line. Unescaped: render with double braces. */
export function inlineAddress(value: string): string {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(", ");
}

/** Escape each part, drop empty/nullish ones, and join with `<br>`. */
export function escapeLines(parts: Array<string | null | undefined>): string {
  return parts
    .filter((p): p is string => Boolean(p))
    .map(escapeHtml)
    .join("<br>");
}

/**
 * The policy every rendered invoice, quote and statement document runs under:
 * no scripts, no network; inline styles, data/blob images and the fonts the
 * built-in templates embed as data URIs. The HTTP
 * responses send it as a header; `withDocumentCsp` also writes it into the
 * document, so it still holds where no header travels along: a blob tab, an
 * iframe's srcdoc, a print frame, an HTML file inside the portal's zip.
 */
export const RENDERED_DOCUMENT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

export function withDocumentCsp(html: string): string {
  // A link in the notes opens a tab of its own, not inside the frame that shows the paper.
  const meta = `<meta http-equiv="Content-Security-Policy" content="${RENDERED_DOCUMENT_CSP}"><base target="_blank">`;
  // Straight after the doctype (so the page stays in standards mode) and
  // before anything the template wrote, so nothing it contains runs first.
  const doctype = html.match(/^\s*<!doctype[^>]*>/i);
  if (doctype) return doctype[0] + meta + html.slice(doctype[0].length);
  return meta + html;
}

/** CSS for a <style> element, unable to close it early. */
export function styleText(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}
