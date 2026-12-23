import { createHash, randomBytes } from "node:crypto";
import { getDb } from "../database/connection";
import { logger } from "../utils/logger";
import { buildXmlInvoiceData } from "../xml/build-data";
import { getProfile } from "../xml/profile-registry";
import type { XmlInvoiceData } from "../xml/types";
import { buildEinvoicePdf, stampRendererPdf } from "./einvoice-pdf.service";
import { type EinvoiceIssue, refusalIssue, validateEinvoice } from "./einvoice-validator.service";
import { htmlToPdf, isPdfRendererConfigured } from "./html-pdf.service";
import { renderInvoiceHtml } from "./pdf.service";
import { getAllSettings } from "./settings.service";

// E-invoice emission (Germany). Decides the target format per invoice
// (customer override -> setting -> default ZUGFeRD; B2G customers with a
// Leitweg-ID are emitted as XRechnung), builds the XML, wraps it into a
// ZUGFeRD hybrid PDF when applicable, stores the revision in
// einvoice_documents and returns it for download/delivery.

export type EinvoiceFormat = "zugferd" | "xrechnung-ubl" | "xrechnung-cii" | "peppol";

/** Maps the UI/storage format name to the registered XML profile id. */
function formatToProfileId(format: EinvoiceFormat): string {
  if (format === "zugferd") return "facturx-zugferd";
  if (format === "peppol") return "ubl-peppol";
  return format; // xrechnung-ubl (and xrechnung-cii if a profile exists later)
}

export interface EinvoiceEmitResult {
  id: string;
  invoice_id: string;
  format: string;
  hash: string;
  xml: string;
  /** PDF/A-3 hybrid bytes (ZUGFeRD only, null otherwise). */
  pdf: Uint8Array | null;
  issues: EinvoiceIssue[];
  created_at: string;
}

/** No e-invoice can be made for this invoice, whatever its other issues (refusalIssue). */
export class EinvoiceRefusedError extends Error {
  readonly issue: EinvoiceIssue;
  constructor(issue: EinvoiceIssue) {
    super(issue.message);
    this.name = "EinvoiceRefusedError";
    this.issue = issue;
  }
}

export function resolveEinvoiceFormat(opts: {
  customerFormat?: string | null;
  settingFormat?: string | null;
  leitwegId?: string | null;
}): EinvoiceFormat {
  const requested = normalizeFormat(opts.customerFormat || opts.settingFormat || null);
  if (opts.leitwegId && requested === "zugferd") return "xrechnung-ubl";
  return requested;
}

/**
 * What an e-invoice for this invoice would be missing, in the format it would
 * use, without storing anything. The send dialog warns with these and names
 * the file an email would attach: the hybrid PDF or bare XML, or null when the
 * format can't be emitted (nothing would be attached).
 */
export function checkEinvoice(invoiceId: string): {
  format: EinvoiceFormat;
  file: "pdf" | "xml" | null;
  issues: EinvoiceIssue[];
} {
  const data = buildXmlInvoiceData(invoiceId);
  const settings = getAllSettings();
  const format = resolveEinvoiceFormat({
    customerFormat: data.customer.einvoice_format,
    settingFormat: settings.einvoice_format,
    leitwegId: data.customer.leitweg_id,
  });
  let file: "pdf" | "xml" | null = null;
  if (getProfile(formatToProfileId(format)) && !refusalIssue(data)) {
    file = wantsHybridPdf(format, settings) ? "pdf" : "xml";
  }
  return { format, file, issues: validateEinvoice(data, format) };
}

function normalizeFormat(fmt: string | null | undefined): EinvoiceFormat {
  const f = (fmt || "").trim().toLowerCase();
  if (f === "xrechnung" || f === "xrechnung-ubl") return "xrechnung-ubl";
  if (f === "xrechnung-cii") return "xrechnung-cii";
  if (f === "peppol") return "peppol";
  return "zugferd";
}

/** ZUGFeRD goes out as the hybrid PDF unless the workspace turned that off. */
function wantsHybridPdf(format: EinvoiceFormat, settings: Record<string, string>): boolean {
  return format === "zugferd" && settings.einvoice_attach_pdf !== "false";
}

/**
 * The hybrid's visible layer: the invoice's template rendered through the
 * configured PDF renderer when there is one, so the ZUGFeRD file carries the
 * workspace's branding. The built-in pdf-lib layout is the default and the
 * fallback — e-invoicing never depends on the optional renderer, which may be
 * unreachable or hand back something unusable. Either way it says what the XML
 * says, so a payment or credit note after the invoice date is not on it.
 */
async function buildHybridPdf(
  invoiceId: string,
  data: XmlInvoiceData,
  xml: string,
): Promise<Uint8Array> {
  if (isPdfRendererConfigured()) {
    try {
      const html = renderInvoiceHtml(invoiceId, { asIssued: true });
      if (html) {
        return await stampRendererPdf({
          data,
          facturXml: xml,
          pdfBytes: await htmlToPdf(html),
        });
      }
    } catch (err) {
      logger.warn(
        { err, invoiceId },
        "The template-rendered e-invoice PDF could not be made; using the built-in layout",
      );
    }
  }
  const { pdfBytes } = await buildEinvoicePdf({ data, facturXml: xml });
  return pdfBytes;
}

export async function emitEinvoice(
  invoiceId: string,
  opts: { forceFormat?: EinvoiceFormat } = {},
): Promise<EinvoiceEmitResult> {
  const data = buildXmlInvoiceData(invoiceId);
  const settings = getAllSettings();

  const format =
    opts.forceFormat ??
    resolveEinvoiceFormat({
      customerFormat: data.customer.einvoice_format,
      settingFormat: settings.einvoice_format,
      leitwegId: data.customer.leitweg_id,
    });
  const issues = validateEinvoice(data, format);
  const refused = refusalIssue(data);
  if (refused) throw new EinvoiceRefusedError(refused);

  const profile = getProfile(formatToProfileId(format));
  if (!profile) {
    throw new Error(
      `E-invoice format "${format}" is not supported (available: zugferd, xrechnung-ubl).`,
    );
  }

  const xml = profile.generateXml(data);

  // ZUGFeRD is always delivered as a hybrid PDF (XML embedded, PDF/A-3).
  // Standalone XRechnung stays an XML document; the UI offers both.
  let pdf: Uint8Array | null = null;
  if (wantsHybridPdf(format, settings)) {
    pdf = await buildHybridPdf(invoiceId, data, xml);
  }

  const hash = createHash("sha256").update(xml).digest("hex");
  const id = randomBytes(16).toString("hex");

  getDb()
    .query(
      `INSERT INTO einvoice_documents (id, invoice_id, format, xml_content, pdf_content, hash)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, invoiceId, format, xml, pdf ? Buffer.from(pdf) : null, hash);

  return {
    id,
    invoice_id: invoiceId,
    format,
    hash,
    xml,
    pdf,
    issues,
    created_at: new Date().toISOString(),
  };
}

export interface EinvoiceRecord {
  id: string;
  invoice_id: string;
  format: string;
  hash: string;
  created_at: string;
  has_xml: number;
  has_pdf: number;
}

export function listEinvoiceRecords(invoiceId: string): EinvoiceRecord[] {
  const rows = getDb()
    .query(
      `SELECT id, invoice_id, format, hash, created_at,
              (xml_content IS NOT NULL AND xml_content != '') AS has_xml,
              (pdf_content IS NOT NULL) AS has_pdf
       FROM einvoice_documents
       WHERE invoice_id = ?
       ORDER BY created_at DESC`,
    )
    .all(invoiceId) as unknown as EinvoiceRecord[];
  return rows;
}

export function getEinvoiceXml(recordId: string): string | null {
  const row = getDb()
    .query("SELECT xml_content FROM einvoice_documents WHERE id = ?")
    .get(recordId) as { xml_content: string | null } | undefined;
  return row?.xml_content || null;
}

export function getEinvoicePdf(recordId: string): Buffer | null {
  const row = getDb()
    .query("SELECT pdf_content FROM einvoice_documents WHERE id = ?")
    .get(recordId) as { pdf_content: Uint8Array | null } | undefined;
  return row?.pdf_content ? Buffer.from(row.pdf_content) : null;
}

export function deleteEinvoiceRecord(recordId: string): boolean {
  const res = getDb().query("DELETE FROM einvoice_documents WHERE id = ?").run(recordId);
  return Number(res.changes) > 0;
}
