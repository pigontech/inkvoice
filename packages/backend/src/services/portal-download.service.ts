import { getDb } from "../database/connection";
import { logger } from "../utils/logger";
import type { DocumentLanguage } from "../utils/tax-name";
import { type ZipEntry, ZipParts } from "../utils/zip";
import { documentLanguage } from "./document-words";
import { getEinvoicePdf } from "./einvoice.service";
import { htmlToPdf, isPdfRendererConfigured } from "./html-pdf.service";
import { einvoiceFileName } from "./invoice-send.service";
import { renderInvoiceHtml } from "./pdf.service";
import type { PortalCustomer } from "./portal.service";

// The documents of a year as one zip, for the customer in the portal: PDFs
// where the server can print them, else pages. It goes out while it is made, so
// neither the memory nor the renderer has more than a few documents at a time.

/** How many documents a year has at most in one download. With more it comes by the quarter. */
export const YEAR_MAX = 200;

/** How many documents are made at the same time. */
const AT_ONCE = 2;

/** After this many failures in a row the renderer is down, and the rest goes out as pages. */
const RENDERER_DOWN = 3;

export interface DownloadPeriod {
  year: number;
  /** 1 to 4, or null for the whole year. */
  quarter: number | null;
}

const QUARTER = "(CAST(substr(issue_date, 6, 2) AS INTEGER) + 2) / 3";

/** What the portal offers to download, the newest first. */
export function downloadPeriods(customerId: string): DownloadPeriod[] {
  const quarters = getDb()
    .query(
      `SELECT CAST(substr(issue_date, 1, 4) AS INTEGER) AS year, ${QUARTER} AS quarter,
              COUNT(*) AS documents
       FROM invoices
       WHERE customer_id = ? AND deleted_at IS NULL AND status != 'draft'
       GROUP BY year, quarter ORDER BY year DESC, quarter DESC`,
    )
    .all(customerId) as { year: number; quarter: number; documents: number }[];
  const inYear = new Map<number, number>();
  for (const { year, documents } of quarters) {
    inYear.set(year, (inYear.get(year) ?? 0) + documents);
  }
  return [...inYear].flatMap(([year, documents]): DownloadPeriod[] =>
    documents <= YEAR_MAX
      ? [{ year, quarter: null }]
      : quarters.filter((q) => q.year === year).map(({ quarter }) => ({ year, quarter })),
  );
}

interface Listed {
  id: string;
  invoice_number: string;
}

/** The documents of a period, the oldest first. */
export function documentsOf(customerId: string, { year, quarter }: DownloadPeriod): Listed[] {
  return getDb()
    .query(
      `SELECT id, invoice_number FROM invoices
       WHERE customer_id = $customer AND deleted_at IS NULL AND status != 'draft'
         AND substr(issue_date, 1, 4) = $year AND ($quarter IS NULL OR ${QUARTER} = $quarter)
       ORDER BY issue_date, invoice_number`,
    )
    .all({ $customer: customerId, $year: String(year), $quarter: quarter }) as Listed[];
}

/**
 * The ZUGFeRD PDF an invoice was sent with, else the last one that was made of
 * it. One from before the invoice had its number is none of them.
 */
function sentHybrid({ id, invoice_number }: Listed): Buffer | null {
  const record = getDb()
    .query(
      `SELECT id FROM einvoice_documents
       WHERE invoice_id = $id AND pdf_content IS NOT NULL AND instr(xml_content, $number) > 0
       ORDER BY created_at <= COALESCE((
                  SELECT MAX(created_at) FROM activity_log
                  WHERE resource_type = 'invoice' AND resource_id = $id AND action = 'sent'
                ), '') DESC, created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get({ $id: id, $number: invoice_number }) as { id: string } | null;
  return record && getEinvoicePdf(record.id);
}

/** What stands in for a document that could not be made, so that nobody takes the zip for complete. */
const MISSING: Record<DocumentLanguage, string> = {
  en: "This document could not be added to the download. Please open it in the portal.",
  tr: "Bu belge indirmeye eklenemedi. Lütfen portalda açın.",
  es: "Este documento no se pudo añadir a la descarga. Ábralo en el portal.",
  de: "Dieses Dokument konnte dem Download nicht hinzugefügt werden. Bitte öffnen Sie es im Portal.",
  fr: "Ce document n'a pas pu être ajouté au téléchargement. Veuillez l'ouvrir dans le portail.",
};

/** The documents as a zip that is made while it goes out. */
export function zipOf(documents: Listed[], customer: PortalCustomer): ReadableStream<Uint8Array> {
  let failures = isPdfRendererConfigured() ? 0 : RENDERER_DOWN;

  const print = async (id: string, html: string): Promise<Uint8Array | null> => {
    if (failures >= RENDERER_DOWN) return null;
    try {
      const pdf = await htmlToPdf(html);
      failures = 0;
      return pdf;
    } catch (err) {
      failures++;
      logger.warn({ err, invoiceId: id }, "A download from the portal has a page instead of a PDF");
      return null;
    }
  };

  const make = async (document: Listed): Promise<ZipEntry> => {
    const { id, invoice_number: number } = document;
    try {
      const hybrid = sentHybrid(document);
      if (hybrid) return { name: einvoiceFileName(number, "zugferd", true), data: hybrid };
      const html = renderInvoiceHtml(id);
      if (!html) throw new Error("No template to print the invoice with");
      const pdf = await print(id, html);
      return pdf ? { name: `${number}.pdf`, data: pdf } : { name: `${number}.html`, data: html };
    } catch (err) {
      logger.error({ err, invoiceId: id }, "An invoice is missing from a download of the portal");
      return { name: `${number}.txt`, data: MISSING[documentLanguage(customer.language)] };
    }
  };

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  // Not in the stream's own callbacks: here the work keeps the database of its request.
  void (async () => {
    const writer = writable.getWriter();
    const zip = new ZipParts();
    const names = new Set<string>();
    const add = async (made: Promise<ZipEntry>) => {
      const { name, data } = await made;
      for (const part of zip.add({ name: freeName(name, names), data })) await writer.write(part);
    };
    const making: Promise<ZipEntry>[] = [];
    try {
      for (const document of documents) {
        making.push(make(document));
        if (making.length === AT_ONCE) await add(making.shift() as Promise<ZipEntry>);
      }
      for (const made of making) await add(made);
      await writer.write(zip.end());
      await writer.close();
    } catch {
      // The customer stopped the download.
    }
  })();
  return readable;
}

/** The name with characters every system takes, and a number where another file has it. */
function freeName(name: string, taken: Set<string>): string {
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "_");
  const dot = safe.lastIndexOf(".");
  let free = safe;
  for (let n = 2; taken.has(free.toLowerCase()); n++) {
    free = `${safe.slice(0, dot)}_${n}${safe.slice(dot)}`;
  }
  taken.add(free.toLowerCase());
  return free;
}
