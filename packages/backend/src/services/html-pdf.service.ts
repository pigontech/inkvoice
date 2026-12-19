// Invoice and quote PDFs for email attachments. The app has no browser of its
// own: an operator who wants PDFs points PDF_RENDERER_URL at one they run, such
// as Gotenberg or Browserless, and the rendered document is printed there.
// The URL comes from the environment only, so a plain fetch is right here.

import { getEnv } from "../utils/env";
import { RENDERED_DOCUMENT_CSP } from "../utils/html";
import { HttpError } from "../utils/http-error";
import { logger } from "../utils/logger";

/** How long the renderer gets for one document. */
const RENDER_TIMEOUT_MS = 30_000;

/** The largest PDF taken back from the renderer. */
const MAX_PDF_BYTES = 20 * 1024 * 1024;

/** Whether the server can make PDFs (email attachments, downloads): PDF_RENDERER_URL is set. */
export function isPdfRendererConfigured(): boolean {
  return getEnv().PDF_RENDERER_URL !== "";
}

/** The name a document's PDF goes out under: its number, without characters file names can't hold. */
export function documentPdfFileName(number: string): string {
  return `${number.replace(/[\\/:*?"<>|\r\n]+/g, "-")}.pdf`;
}

// A whole <meta> tag: a ">" inside a quoted value does not end it.
const META_TAG = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
// An http-equiv attribute anywhere in that tag. The HTML parser also starts an
// attribute after a "/" or straight after a quoted value, not only after a space.
const HTTP_EQUIV = /[\s/"']http-equiv\s*=/i;

/**
 * The document as the renderer gets it. The template's own http-equiv tags
 * are dropped, because a refresh would send the renderer's browser to another
 * address. Then the page declares UTF-8 and the policy every rendered document
 * runs under: no scripts and no network, only inline styles and data: images
 * and fonts.
 */
export function rendererHtml(html: string): string {
  const own = html.replace(META_TAG, (tag) => (HTTP_EQUIV.test(tag) ? "" : tag));
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${RENDERED_DOCUMENT_CSP}">`;
  // After the doctype, so the page stays in standards mode.
  const doctype = own.match(/^\s*<!doctype[^>]*>/i);
  return doctype ? doctype[0] + head + own.slice(doctype[0].length) : head + own;
}

/** The renderer's address for `path`, with credentials in the URL moved to a Basic auth header. */
function endpoint(path: string): { url: string; headers: Record<string, string> } {
  const url = new URL(getEnv().PDF_RENDERER_URL);
  const headers: Record<string, string> = {};
  if (url.username || url.password) {
    const credentials = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
    headers.Authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
    url.username = "";
    url.password = "";
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + path;
  return { url: url.toString(), headers };
}

// Gotenberg: https://gotenberg.dev/docs/routes#html-file-into-pdf-route
function gotenberg(html: string, signal: AbortSignal): Promise<Response> {
  const { url, headers } = endpoint("/forms/chromium/convert/html");
  const form = new FormData();
  form.append("files", new Blob([html], { type: "text/html" }), "index.html");
  // A4 unless the document's @page rule says otherwise, and backgrounds printed
  // the way the browser shows them. Margins come from @page too; Gotenberg's
  // own (about 1 cm, like a browser's print dialog) apply where it sets none.
  form.append("paperWidth", "8.27");
  form.append("paperHeight", "11.69");
  form.append("preferCssPageSize", "true");
  form.append("printBackground", "true");
  return fetch(url, { method: "POST", headers, body: form, signal });
}

// Browserless: https://docs.browserless.io/rest-apis/pdf (a token goes in the URL as ?token=).
function browserless(html: string, signal: AbortSignal): Promise<Response> {
  const { url, headers } = endpoint("/pdf");
  return fetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      html,
      // As for Gotenberg. Puppeteer's own margins are none, so give it 1 cm.
      options: {
        format: "A4",
        preferCSSPageSize: true,
        printBackground: true,
        margin: { top: "10mm", right: "10mm", bottom: "10mm", left: "10mm" },
      },
    }),
    signal,
  });
}

/**
 * Print a rendered invoice or quote (from `renderInvoiceHtml` or
 * `renderQuoteHtml`) to PDF with the configured renderer. Throws when there is
 * no renderer or it fails; the message is for logs, not for customers.
 */
export async function htmlToPdf(html: string): Promise<Uint8Array> {
  const env = getEnv();
  if (!env.PDF_RENDERER_URL) throw new Error("PDF_RENDERER_URL is not set");
  const document = rendererHtml(html);
  const signal = AbortSignal.timeout(RENDER_TIMEOUT_MS);

  let res: Response;
  try {
    res =
      env.PDF_RENDERER === "browserless"
        ? await browserless(document, signal)
        : await gotenberg(document, signal);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`The PDF renderer (${env.PDF_RENDERER}) could not be reached: ${reason}`);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).trim().slice(0, 200);
    throw new Error(
      `The PDF renderer (${env.PDF_RENDERER}) answered ${res.status}${detail ? `: ${detail}` : ""}`,
    );
  }
  if (Number(res.headers.get("content-length") || 0) > MAX_PDF_BYTES) {
    await res.body?.cancel();
    throw new Error("The PDF renderer sent a file over 20 MB");
  }
  const pdf = new Uint8Array(await res.arrayBuffer());
  if (pdf.byteLength > MAX_PDF_BYTES) throw new Error("The PDF renderer sent a file over 20 MB");
  if (new TextDecoder().decode(pdf.subarray(0, 5)) !== "%PDF-") {
    throw new Error("The PDF renderer sent something other than a PDF");
  }
  return pdf;
}

/** A Content-Disposition value that keeps a non-ASCII file name for browsers that read it. */
export function attachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * A rendered document as a PDF download, for the /pdf routes. 501 when no
 * renderer is set (clients then print the HTML view themselves), 502 when the
 * renderer fails.
 */
export async function documentPdfResponse(html: string, fileName: string): Promise<Response> {
  if (!isPdfRendererConfigured()) {
    throw new HttpError(
      501,
      "PDF downloads need a PDF renderer (PDF_RENDERER_URL)",
      undefined,
      "PDF_RENDERER_NOT_CONFIGURED",
    );
  }
  let pdf: Uint8Array;
  try {
    pdf = await htmlToPdf(html);
  } catch (err) {
    logger.warn({ err, fileName }, "A PDF download could not be made");
    throw new HttpError(502, "The PDF could not be made", undefined, "PDF_RENDER_FAILED");
  }
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": attachmentDisposition(fileName),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
