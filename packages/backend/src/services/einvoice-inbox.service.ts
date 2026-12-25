import { createHash } from "node:crypto";
import { join } from "node:path";
import { getDb } from "../database/connection";
import { decodeFile } from "../utils/decode-file";
import { firstTag, inside, split, textOf, upToEnd } from "../utils/xml-tags";
import { EXIT, MAX_PDF_BYTES, MAX_XML_BYTES } from "./einvoice-pdf-reader";

// E-invoice inbox (receiving side, Germany). Incoming XRechnung/ZUGFeRD XML
// documents are stored as-is (hash for dedupe) and parsed with a targeted,
// dependency-free extractor for the CII (Factur-X) and UBL (XRechnung) shapes
// this app emits and that are common in the German market. A ZUGFeRD/Factur-X
// hybrid PDF is stored as-is too, and the XML embedded in it goes through the
// same extractor. Full EN 16931 validation of received documents is out of
// scope for now; parse errors are surfaced per document so the user can still
// archive the raw file.

export type InboxStatus = "inbox" | "processed" | "archived";
export type ParseStatus = "pending" | "ok" | "error";

export interface InboxItem {
  id: string;
  document_number: string | null;
  issue_date: string | null;
  supplier_name: string | null;
  supplier_vat_id: string | null;
  total: number | null;
  currency: string | null;
  file_name: string;
  content_type: string | null;
  status: InboxStatus;
  customer_id: string | null;
  parse_status: ParseStatus;
  parse_error: string | null;
  /** "upload" (manual) or "peppol" (network arrival). */
  source: string;
  transport_id: string | null;
  provider_message_id: string | null;
  sender_scheme: string | null;
  sender_id: string | null;
  created_at: string;
  processed_at: string | null;
}

export interface ParsedEinvoice {
  document_number: string | null;
  issue_date: string | null;
  supplier_name: string | null;
  supplier_vat_id: string | null;
  total: number | null;
  currency: string | null;
}

export async function importEinvoiceFile(opts: {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
  /** "upload" (default) or "peppol". */
  source?: string;
  transportId?: string;
  providerMessageId?: string;
  senderScheme?: string;
  senderId?: string;
}): Promise<{ id: string; duplicate: boolean }> {
  const db = getDb();
  const raw = Buffer.from(opts.bytes);
  const hash = createHash("sha256").update(raw).digest("hex");
  const findDuplicate = () =>
    db.query("SELECT id FROM einvoice_inbox WHERE raw_hash = ?").get(hash) as {
      id: string;
    } | null;

  let existing = findDuplicate();
  if (existing) return { id: existing.id, duplicate: true };

  const isXml = opts.contentType.includes("xml") || /\.xml$/i.test(opts.fileName);
  // Content decides first: a PDF starts with %PDF- (readers allow 1 KB of junk before it).
  const isPdf =
    raw.subarray(0, 1024).includes("%PDF-") ||
    (!isXml && (opts.contentType.includes("pdf") || /\.pdf$/i.test(opts.fileName)));

  let text: string | null = null;
  let pdfError: string | null = null;
  if (isPdf) {
    const read = await readPdfXml(raw);
    if ("xml" in read) text = read.xml;
    else pdfError = read.error;
    // The same file may have been imported while the PDF was being read.
    existing = findDuplicate();
    if (existing) return { id: existing.id, duplicate: true };
  } else if (isXml) {
    text = xmlText(raw);
  }
  const fields = text ? parseEinvoiceXml(text) : null;
  // An XML that is no invoice has none of them.
  const parsed = fields && Object.values(fields).some((value) => value !== null) ? fields : null;

  const id = createHash("sha1").update(`${hash}${Date.now()}`).digest("hex").slice(0, 32);
  db.query(
    `INSERT INTO einvoice_inbox
       (id, document_number, issue_date, supplier_name, supplier_vat_id, total, currency,
        file_name, content_type, raw_content, raw_hash, status, parse_status, parse_error,
        source, transport_id, provider_message_id, sender_scheme, sender_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'inbox', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    parsed?.document_number ?? null,
    parsed?.issue_date ?? null,
    parsed?.supplier_name ?? null,
    parsed?.supplier_vat_id ?? null,
    parsed?.total ?? null,
    parsed?.currency ?? null,
    opts.fileName,
    opts.contentType,
    raw,
    hash,
    parsed ? "ok" : "error",
    parsed
      ? null
      : (pdfError ??
          (text
            ? "Could not extract invoice data from XML (unsupported structure)."
            : "Only XML and PDF e-invoices can be read; the raw file was stored for archiving.")),
    opts.source ?? "upload",
    opts.transportId ?? null,
    opts.providerMessageId ?? null,
    opts.senderScheme ?? null,
    opts.senderId ?? null,
  );
  return { id, duplicate: false };
}

export function listInboxItems(status?: InboxStatus): InboxItem[] {
  const db = getDb();
  const rows = status
    ? db.query("SELECT * FROM einvoice_inbox WHERE status = ? ORDER BY created_at DESC").all(status)
    : db.query("SELECT * FROM einvoice_inbox ORDER BY created_at DESC").all();
  return (rows as Record<string, unknown>[]).map(toItem);
}

export function getInboxItem(id: string): InboxItem | null {
  const row = getDb().query("SELECT * FROM einvoice_inbox WHERE id = ?").get(id) as Record<
    string,
    unknown
  > | null;
  return row ? toItem(row) : null;
}

export function getInboxRaw(id: string): { bytes: Uint8Array; fileName: string } | null {
  const row = getDb()
    .query("SELECT raw_content, file_name FROM einvoice_inbox WHERE id = ?")
    .get(id) as { raw_content: Uint8Array; file_name: string } | undefined;
  if (!row) return null;
  return { bytes: new Uint8Array(row.raw_content), fileName: row.file_name };
}

export function updateInboxStatus(id: string, status: InboxStatus): boolean {
  const res = getDb()
    .query(
      `UPDATE einvoice_inbox SET status = ?, processed_at = CASE WHEN ? = 'processed' THEN datetime('now') ELSE processed_at END WHERE id = ?`,
    )
    .run(status, status, id);
  return Number(res.changes) > 0;
}

export function linkInboxToCustomer(id: string, customerId: string | null): boolean {
  const res = getDb()
    .query("UPDATE einvoice_inbox SET customer_id = ? WHERE id = ?")
    .run(customerId, id);
  return Number(res.changes) > 0;
}

export function deleteInboxItem(id: string): boolean {
  const res = getDb().query("DELETE FROM einvoice_inbox WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

function toItem(row: Record<string, unknown>): InboxItem {
  return {
    id: String(row.id),
    document_number: row.document_number != null ? String(row.document_number) : null,
    issue_date: row.issue_date != null ? isoDate(String(row.issue_date)) : null,
    supplier_name: row.supplier_name != null ? String(row.supplier_name) : null,
    supplier_vat_id: row.supplier_vat_id != null ? String(row.supplier_vat_id) : null,
    total: row.total != null ? Number(row.total) : null,
    currency: row.currency != null ? String(row.currency) : null,
    file_name: String(row.file_name),
    content_type: row.content_type != null ? String(row.content_type) : null,
    status: row.status as InboxStatus,
    customer_id: row.customer_id != null ? String(row.customer_id) : null,
    parse_status: row.parse_status as ParseStatus,
    parse_error: row.parse_error != null ? String(row.parse_error) : null,
    source: row.source != null ? String(row.source) : "upload",
    transport_id: row.transport_id != null ? String(row.transport_id) : null,
    provider_message_id: row.provider_message_id != null ? String(row.provider_message_id) : null,
    sender_scheme: row.sender_scheme != null ? String(row.sender_scheme) : null,
    sender_id: row.sender_id != null ? String(row.sender_id) : null,
    created_at: String(row.created_at),
    processed_at: row.processed_at != null ? String(row.processed_at) : null,
  };
}

// ---------- hybrid PDFs (ZUGFeRD / Factur-X) ----------

const PDF_READER = join(import.meta.dir, "einvoice-pdf-reader.ts");
/** A hybrid PDF reads in well under a second; this only stops a stuck reader. */
const PDF_READ_TIMEOUT_MS = 10_000;
/** PDFs read at the same time; more uploads wait for a free slot. */
const PDF_READ_SLOTS = 2;
let pdfReads = 0;
const pdfReadWaiting: Array<() => void> = [];

const PDF_ERRORS = {
  no_xml: "No XRechnung or ZUGFeRD XML found in this PDF; the raw file was stored for archiving.",
  encrypted:
    "The PDF is encrypted, so its embedded XML cannot be read; the raw file was stored for archiving.",
  too_large:
    "The PDF or its embedded XML is too large to read; the raw file was stored for archiving.",
  unreadable: "The PDF could not be read; the raw file was stored for archiving.",
};

/**
 * Reads the embedded XML in a child process (einvoice-pdf-reader.ts), so a
 * malformed or hostile PDF can cost that process its memory or time, never
 * the server's.
 */
async function readPdfXml(pdf: Uint8Array): Promise<{ xml: string } | { error: string }> {
  if (pdf.length > MAX_PDF_BYTES) return { error: PDF_ERRORS.too_large };
  while (pdfReads >= PDF_READ_SLOTS) {
    await new Promise<void>((resolve) => pdfReadWaiting.push(resolve));
  }
  pdfReads++;
  try {
    const child = Bun.spawn([process.execPath, "--smol", "--no-install", PDF_READER], {
      stdin: pdf,
      stdout: "pipe",
      stderr: "ignore",
      env: {},
      timeout: PDF_READ_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of child.stdout) {
      size += chunk.length;
      if (size > MAX_XML_BYTES) {
        child.kill("SIGKILL");
        break;
      }
      chunks.push(chunk);
    }
    const code = await child.exited;
    if (size > MAX_XML_BYTES || code === EXIT.too_large) return { error: PDF_ERRORS.too_large };
    if (code === EXIT.ok) return { xml: xmlText(Buffer.concat(chunks)) };
    if (code === EXIT.no_xml) return { error: PDF_ERRORS.no_xml };
    if (code === EXIT.encrypted) return { error: PDF_ERRORS.encrypted };
    return { error: PDF_ERRORS.unreadable };
  } catch {
    return { error: PDF_ERRORS.unreadable };
  } finally {
    pdfReads--;
    pdfReadWaiting.shift()?.();
  }
}

// ---------- targeted XML extraction (CII Factur-X + UBL XRechnung) ----------

/** Some programs write their XML in the Windows character set. */
const xmlText = (bytes: Uint8Array) => decodeFile(bytes, () => "windows-1252").text;

export function parseEinvoiceXml(xml: string): ParsedEinvoice {
  const text = plainXml(xml);
  if (/<(?:[\w.-]+:)?CrossIndustryInvoice[\s>]/.test(text)) return parseCii(text);
  if (!text.includes("urn:oasis:names:specification:ubl")) return parseUbl("");
  // An envelope can stand before the document, and signatures before its number.
  const start = text.search(/<(?:[\w.-]+:)?(?:Invoice|CreditNote)[\s>]/);
  if (start < 0) return parseUbl(""); // an order or a reminder
  const additions = text.search(/<\/(?:[\w.-]+:)?UBLExtensions>/);
  return parseUbl(text.slice(Math.max(start, additions)));
}

/** Without comments, and with the text of a CDATA block as any other text. */
function plainXml(xml: string): string {
  const starts = /<!(--|\[CDATA\[)/g;
  let text = "";
  let from = 0;
  for (let start = starts.exec(xml); start; start = starts.exec(xml)) {
    const cdata = start[1] !== "--";
    const end = xml.indexOf(cdata ? "]]>" : "-->", starts.lastIndex);
    if (end < 0) break;
    text += xml.slice(from, start.index);
    if (cdata) {
      const block = xml.slice(starts.lastIndex, end);
      text += block.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    }
    from = end + 3;
    starts.lastIndex = from;
  }
  return text + xml.slice(from);
}

function parseCii(xml: string): ParsedEinvoice {
  const document = inside(xml, "ExchangedDocument");
  const seller = inside(xml, "SellerTradeParty");
  // A line can have a grand total of its own.
  const totals = inside(xml, "SpecifiedTradeSettlementHeaderMonetarySummation");
  const vatId = seller.match(/<(?:[\w.-]+:)?ID\s+schemeID\s*=\s*["']VA["'](?:\s[^<>]*)?>([^<]+)</);
  return {
    document_number: firstTag(document, "ID"),
    issue_date: isoDate(firstTag(inside(document, "IssueDateTime"), "DateTimeString")),
    supplier_name: firstTag(seller, "Name"),
    supplier_vat_id: vatId
      ? textOf(vatId[1])
      : firstTag(inside(seller, "SpecifiedTaxRegistration"), "ID"),
    total: amount(firstTag(totals, "GrandTotalAmount")),
    currency: currency(firstTag(xml, "InvoiceCurrencyCode")),
  };
}

function parseUbl(xml: string): ParsedEinvoice {
  const supplier = inside(xml, "AccountingSupplierParty");
  const company = inside(supplier, "PartyLegalEntity");
  const taxes = split(supplier, "PartyTaxScheme")
    .slice(0, 5)
    .map((part) => upToEnd(part, "PartyTaxScheme") ?? "")
    .map((tax) => ({
      number: firstTag(tax, "CompanyID"),
      kind: firstTag(inside(tax, "TaxScheme"), "ID")?.toUpperCase(),
    }));
  return {
    document_number: firstTag(xml, "ID"),
    issue_date: isoDate(firstTag(xml, "IssueDate")),
    supplier_name:
      firstTag(company, "RegistrationName") ?? firstTag(inside(supplier, "PartyName"), "Name"),
    // Sweden writes "Godkänd för F-skatt" where a tax number stands.
    supplier_vat_id:
      taxes.find((tax) => tax.kind === "VAT")?.number ??
      taxes.find((tax) => /\d/.test(tax.number ?? ""))?.number ??
      firstTag(company, "CompanyID"),
    total: amount(firstTag(inside(xml, "LegalMonetaryTotal"), "TaxInclusiveAmount")),
    currency: currency(firstTag(xml, "DocumentCurrencyCode")),
  };
}

const currency = (text: string | null) => (text && /^[A-Z]{3}$/.test(text) ? text : null);

/** Corrections have a minus. */
const amount = (text: string | null) =>
  text !== null && Number.isFinite(Number(text)) ? Number(text) : null;

/**
 * CII dates use format 102 (YYYYMMDD), and a UBL date can name its time zone
 * ("2026-12-24+01:00"); the inbox keeps the day. Also applied when reading, for
 * rows imported in the raw form.
 */
function isoDate(date: string | null): string | null {
  return date?.replace(/^(\d{4})-?(\d{2})-?(\d{2}).*$/, "$1-$2-$3") ?? null;
}
