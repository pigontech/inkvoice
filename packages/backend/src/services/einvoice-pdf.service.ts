import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  AFRelationship,
  type Color,
  PDFDocument,
  type PDFFont,
  PDFHexString,
  PDFName,
  type PDFPage,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setLineWidth,
  setStrokingColor,
  setTextRenderingMode,
  TextRenderingMode,
} from "pdf-lib";
import { formatCurrency, formatQuantity } from "../utils/currency";
import { formatDateStr } from "../utils/date";
import { formatUnitPrice } from "../utils/unit-price";
import { percent, smallBusinessNote } from "../xml/en16931";
import type { XmlInvoiceData, XmlOtherLine } from "../xml/types";
import { isSubtotalText } from "./document-words";
import { printedFrenchNotes } from "./french-notes";

// Lightweight A4 renderer for the ZUGFeRD hybrid PDF. It embeds the Factur-X
// CII XML as an associated file (PDF/A-3 "Alternative" relationship) while the
// visible page stays simple (pdf-lib, no headless Chrome). The app's printable
// HTML templates get their say through the optional template path: when a PDF
// renderer is configured, the template-rendered invoice is stamped into the
// hybrid instead (see stampRendererPdf and einvoice.service.ts); this layout
// is the fallback whenever that path is unavailable or fails.
// The file is PDF/A-3b, which ZUGFeRD and Factur-X require: the font is
// embedded (a DejaVu Sans subset), an sRGB output intent is set, and the XMP
// metadata carries the PDF/A identification plus the Factur-X extension schema
// that tells readers where the XML is. Bold text is the same font drawn with a
// thin outline, so only one font file ships.

const ASSETS = join(import.meta.dir, "..", "assets", "einvoice");
let fontBytes: Uint8Array | null = null;
let iccBytes: Uint8Array | null = null;
function assets(): { font: Uint8Array; icc: Uint8Array } {
  fontBytes ??= new Uint8Array(readFileSync(join(ASSETS, "DejaVuSans.ttf")));
  iccBytes ??= new Uint8Array(readFileSync(join(ASSETS, "sRGB2014.icc")));
  return { font: fontBytes, icc: iccBytes };
}

/** File name and conformance level of the embedded XML (Factur-X 1.0 / ZUGFeRD 2.x). */
export const FACTURX_FILE_NAME = "factur-x.xml";
const FACTURX_LEVEL = "EN 16931";

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const MARGIN = 50;
const WIDTH = PAGE_W - MARGIN * 2; // 495
const TABLE_X = MARGIN;
const TABLE_W = WIDTH;
const RIGHT = PAGE_W - MARGIN; // right margin, 545
const META_LABEL_X = RIGHT - 170;
/** The lowest baseline of the content: below it sits the footer. */
const BOTTOM = 54;

const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.45, 0.45, 0.45);
const FAINT = rgb(0.6, 0.6, 0.6);

// Column x-offsets (from TABLE_X): pos, description, quantity, unit price, total
// (quantity, unit price and total are right edges)
const COL_POS = 0;
const COL_DESC = 30;
const COL_QTY = 315;
const COL_PRICE = 405;
const COL_TOTAL = TABLE_W;
const TOTALS_LABEL = 285;

interface EinvoicePdfInput {
  data: XmlInvoiceData;
  /** Factur-X XML (CII) to embed as an associated file. */
  facturXml: string;
  /** Name used for the embedded file stream (default: factur-x.xml). */
  xmlFileName?: string;
  /** Name of the generated PDF (default: <invoice_number>.pdf). */
  pdfName?: string;
}

interface EinvoicePdfResult {
  pdfBytes: Uint8Array;
  pdfName: string;
}

export async function buildEinvoicePdf(input: EinvoicePdfInput): Promise<EinvoicePdfResult> {
  const { data, facturXml } = input;
  const isCredit = data.type === "credit_note";
  const currency = data.currency || "EUR";
  const localeOverride = normalizeEinvoiceLocale(data.locale);
  const numberFormat = data.number_format || undefined;
  const dateFormat = data.date_format || "DD.MM.YYYY";
  const money = (n: number) => formatCurrency(n, currency, numberFormat, localeOverride);
  const fdate = (iso: string) => formatDateStr(iso, dateFormat, localeOverride);

  // PDF/A compares the Info dictionary with the XMP metadata, so both get the
  // same values (dates to the second).
  const created = new Date(Math.floor(Date.now() / 1000) * 1000);
  const title = `${isCredit ? "Rechnungskorrektur" : "Rechnung"} ${data.invoice_number}`;
  const subject = `${isCredit ? "Credit note" : "Invoice"} ${data.invoice_number}`;
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(title);
  pdf.setSubject(subject);
  pdf.setCreator("Inkvoice");
  pdf.setProducer("Inkvoice");
  pdf.setCreationDate(created);
  pdf.setModificationDate(created);

  pdf.registerFontkit(fontkit);
  const { font: ttf } = assets();
  const font = await pdf.embedFont(ttf, { subset: true });
  let page = pdf.addPage([PAGE_W, PAGE_H]);
  // Goes on at the top of a new page when the next `height` points don't fit.
  const fit = (at: number, height = 0): number => {
    if (at - height >= BOTTOM) return at;
    page = pdf.addPage([PAGE_W, PAGE_H]);
    return PAGE_H - MARGIN;
  };

  let y = PAGE_H - MARGIN;

  // ---------- Seller block (left) ----------
  const kind = isCredit ? "RECHNUNGSKORREKTUR" : "RECHNUNG";
  const kindSize = isCredit ? 13 : 18;
  // A long company name goes on a second line before it runs into the title beside it.
  const name = String(data.supplier.name || "").toUpperCase();
  const nameWidth = WIDTH - font.widthOfTextAtSize(kind, kindSize) - 16;
  const nameLines =
    font.widthOfTextAtSize(name, 13) > nameWidth
      ? wrapText(page, name, font, 13, nameWidth).split("\n")
      : [name];
  for (const line of nameLines) {
    text(page, line, 13, MARGIN, y, font, INK, true);
    y -= 17;
  }
  const structuredAddr = [
    data.supplier.street?.trim(),
    [data.supplier.postal_code?.trim(), data.supplier.city?.trim()].filter(Boolean).join(" "),
  ].filter(Boolean);
  const sellerAddr = [
    ...(structuredAddr.length ? structuredAddr : [data.supplier.address?.trim()]),
    data.supplier.country?.trim(),
  ].filter((v): v is string => !!v);
  if (sellerAddr.length) y = lines(page, sellerAddr.join("\n"), 10, MARGIN, y, font, INK, 13);
  const contact = [
    data.supplier.email && `E-Mail: ${data.supplier.email}`,
    data.supplier.phone && `Telefon: ${data.supplier.phone}`,
  ].filter(Boolean);
  if (contact.length) y = lines(page, contact.join("\n"), 9, MARGIN, y, font, MUTED, 12);
  const taxLines = [
    data.supplier.tax_id && `USt-IdNr.: ${data.supplier.tax_id}`,
    data.supplier.tax_number && `Steuernummer: ${data.supplier.tax_number}`,
  ].filter(Boolean);
  if (taxLines.length) y = lines(page, taxLines.join("\n"), 9, MARGIN, y, font, MUTED, 12);

  // ---------- Document meta (right) ----------
  right(page, kind, kindSize, RIGHT, PAGE_H - MARGIN, font, INK, true);
  const meta: Array<[string, string]> = [
    [isCredit ? "Beleg-Nr." : "Rechnungs-Nr.", data.invoice_number],
    ["Datum", fdate(data.issue_date)],
    ...(isCredit && data.preceding_invoice
      ? ([
          ["Zur Rechnung", data.preceding_invoice.number],
          ...(data.preceding_invoice.issue_date
            ? [["", `vom ${fdate(data.preceding_invoice.issue_date)}`]]
            : []),
        ] as Array<[string, string]>)
      : []),
    ...(data.due_date && !isCredit
      ? [["Fällig am", fdate(data.due_date)] as [string, string]]
      : []),
    ...(data.service_date
      ? [["Leistungsdatum", fdate(data.service_date)] as [string, string]]
      : []),
    // The period takes two rows: both dates on one row would run into the label.
    ...(data.service_period
      ? ([
          ["Leistungszeitraum", fdate(data.service_period.start)],
          ["", `bis ${fdate(data.service_period.end)}`],
        ] as Array<[string, string]>)
      : []),
    ["Währung", currency.toUpperCase()],
  ];
  let metaY = PAGE_H - MARGIN - 28;
  for (const [label, value] of meta) {
    if (label) text(page, label, 8, META_LABEL_X, metaY, font, MUTED);
    right(page, value, 9, RIGHT, metaY, font, INK);
    metaY -= 15;
  }

  // ---------- Buyer block ----------
  const buyerLines = [
    data.customer.name,
    data.customer.address_line1,
    data.customer.address_line2,
    [data.customer.postal_code, data.customer.city].filter(Boolean).join(" "),
    data.customer.country,
    data.customer.tax_id && `USt-IdNr.: ${data.customer.tax_id}`,
  ].filter(Boolean);

  const buyerTop = Math.min(y, metaY + 15) - 26;
  lines(page, "Rechnungsempfänger", 8, MARGIN, buyerTop, font, MUTED, 11);
  lines(page, buyerLines.join("\n"), 10, MARGIN, buyerTop - 12, font, INK, 13);
  const buyerHeight = buyerLines.length * 13 + 12;

  // ---------- Line items table ----------
  const tableTop = (at: number): number => {
    hline(page, at, true);
    tableHeader(page, font, at - 13);
    hline(page, at - 28, false);
    return at - 48;
  };
  let tableY = tableTop(buyerTop - buyerHeight - 6);

  const items = (data.items || []).map((it, i) => ({
    no: String(i + 1),
    desc: it.description,
    qty: data.before_0_9
      ? fmtQty(it.quantity)
      : formatQuantity(it.quantity, numberFormat, localeOverride),
    price: data.before_0_9
      ? money(it.unit_price)
      : formatUnitPrice(it, !!data.prices_include_tax, currency, numberFormat, localeOverride),
    total: money(it.line_total),
  }));

  /** A heading, a text or a subtotal, over the columns of the numbers. */
  const drawOther = ({ kind, text: words, amount }: XmlOtherLine) => {
    const bold = kind !== "text";
    const own = kind === "subtotal" && isSubtotalText(words) ? "Zwischensumme" : words;
    const width = amount === undefined ? TABLE_W - COL_DESC : COL_PRICE - COL_DESC;
    const rows = wrapText(page, own, font, 9, width).split("\n");
    // A heading keeps the first line of what is below it.
    const height = kind === "heading" ? rows.length * 12 + 8 : 0;
    for (const [i, line] of rows.entries()) {
      const at = fit(tableY, i === 0 ? height : 0);
      tableY = at === tableY ? at : tableTop(at);
      if (i === 0 && amount !== undefined)
        right(page, money(amount), 9, MARGIN + COL_TOTAL, tableY, font, INK, true);
      text(page, line, 9, MARGIN + COL_DESC, tableY, font, bold ? INK : MUTED, bold);
      tableY -= 12;
    }
    tableY -= 8;
  };
  const others = (after: number) =>
    (data.between ?? []).filter((line) => line.after === after).forEach(drawOther);

  others(0);
  for (const [n, it] of items.entries()) {
    const descLines = wrapText(page, it.desc, font, 9, COL_QTY - COL_DESC - 45).split("\n");
    for (const [i, line] of descLines.entries()) {
      const at = fit(tableY);
      tableY = at === tableY ? at : tableTop(at);
      // Numbers sit on the first line of the description.
      if (i === 0) {
        text(page, it.no, 9, MARGIN + COL_POS, tableY, font, INK);
        right(page, it.qty, 9, MARGIN + COL_QTY, tableY, font, INK);
        right(page, it.price, 9, MARGIN + COL_PRICE, tableY, font, INK);
        right(page, it.total, 9, MARGIN + COL_TOTAL, tableY, font, INK);
      }
      text(page, line, 9, MARGIN + COL_DESC, tableY, font, INK);
      tableY -= 12;
    }
    tableY -= 8;
    others(n + 1);
  }

  // ---------- Totals ----------
  // A Kleinunternehmer charges no VAT; the sentence on § 19 UStG says so instead.
  const taxRows: Array<[string, string]> = data.kleinunternehmer
    ? []
    : data.tax_breakdown.map((tax) => [taxLabel(tax), money(tax.tax_amount)]);

  const totalRows: Array<[string, string]> = [
    ["Zwischensumme", money(data.subtotal)],
    ...(data.discount_amount
      ? [
          [
            "Rabatt",
            discountText(data.discount_amount, currency, localeOverride, numberFormat),
          ] as [string, string],
          ["Netto nach Rabatt", money(data.subtotal - data.discount_amount)] as [string, string],
        ]
      : []),
    ...taxRows,
  ];
  // Paid before the invoice was issued, as the XML says (BT-113 and BT-115).
  const prepaid = data.prepaid_amount ?? 0;
  // The totals stay together on one page.
  tableY = fit(tableY - 8, totalRows.length * 13 + (prepaid ? 27 : 0));
  tableY = drawTotals(page, font, tableY, totalRows);
  tableY = drawTotal(page, font, tableY, "Gesamtbetrag", money(data.total), 10);
  if (prepaid) {
    const paidRow = discountText(prepaid, currency, localeOverride, numberFormat);
    tableY = drawTotals(page, font, tableY, [["Bereits beglichen", paidRow]]);
    tableY = drawTotal(page, font, tableY, "Offener Betrag", money(data.total - prepaid), 10);
  }

  const smallBusiness =
    data.kleinunternehmer && data.before_0_9
      ? "Kleinunternehmer gemäß §19 Abs.1 UStG: keine Umsatzsteuer ausgewiesen."
      : smallBusinessNote(data);
  if (smallBusiness) {
    tableY = fit(tableY - 6);
    tableY = lines(page, smallBusiness, 8, MARGIN, tableY, font, MUTED, 11);
  }

  // ---------- Notes / payment terms ----------
  const reverseCharge = data.tax_breakdown.some(
    (t) => (t.category_code || "").toUpperCase() === "AE",
  );
  const notes = [
    reverseCharge && "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).",
    // A credit note asks for no money.
    !isCredit && data.payment_terms && `Zahlungsbedingungen: ${data.payment_terms}`,
    ...printedFrenchNotes(data.type, data.french, !!data.early_payment),
    data.notes,
    !isCredit && data.supplier.bank_details,
  ].filter((v): v is string => !!v);
  if (notes.length) {
    // The heading keeps its first line below it.
    tableY = fit(tableY - 10, 13);
    tableY = lines(page, "Anmerkungen", 8, MARGIN, tableY, font, MUTED, 11);
    for (const n of notes) {
      tableY -= 2;
      for (const line of wrapText(page, n, font, 9, TABLE_W).split("\n")) {
        tableY = fit(tableY);
        tableY = lines(page, line, 9, MARGIN, tableY, font, INK, 12);
      }
    }
  }

  // ---------- Footer ----------
  const pages = pdf.getPages();
  for (const [i, sheet] of pages.entries()) {
    sheet.drawLine({
      start: { x: MARGIN, y: 40 },
      end: { x: MARGIN + TABLE_W, y: 40 },
      thickness: 0.3,
      color: FAINT,
    });
    text(
      sheet,
      `E-Rechnung (${isCredit ? "Rechnungskorrektur" : "Rechnung"} · ZUGFeRD/Factur-X) mit eingebettetem XML. Gesamt ${money(data.total)}`,
      7,
      MARGIN,
      28,
      font,
      MUTED,
    );
    if (pages.length > 1) {
      right(sheet, `Seite ${i + 1} von ${pages.length}`, 7, RIGHT, 28, font, MUTED);
    }
  }

  // ---------- Embed Factur-X XML (PDF/A-3 associated file) ----------
  await embedFacturXmlAndStampPdfA3(pdf, {
    data,
    facturXml,
    xmlFileName: input.xmlFileName,
    title,
    subject,
    created,
  });

  return { pdfBytes: await pdf.save(), pdfName: input.pdfName || `${data.invoice_number}.pdf` };
}

interface PdfA3Meta {
  data: XmlInvoiceData;
  /** Factur-X XML (CII) to embed as an associated file. */
  facturXml: string;
  /** Name used for the embedded file stream (default: factur-x.xml). */
  xmlFileName?: string;
  title: string;
  subject: string;
  created: Date;
}

/**
 * Embeds the Factur-X XML as a PDF/A-3 associated file and stamps the PDF/A-3
 * metadata (output intent, XMP with the Factur-X extension schema, trailer
 * identifier). The built-in renderer draws its own pages and then calls this;
 * the template path calls it on a renderer's output, so both end up as the
 * same hybrid.
 */
async function embedFacturXmlAndStampPdfA3(pdf: PDFDocument, meta: PdfA3Meta): Promise<void> {
  const { data, facturXml } = meta;
  const isCredit = data.type === "credit_note";
  const xmlFileName = meta.xmlFileName || FACTURX_FILE_NAME;
  await pdf.attach(utf8Bytes(facturXml), xmlFileName, {
    mimeType: "application/xml",
    description: `Factur-X ${isCredit ? "Rechnungskorrektur" : "Rechnung"} ${data.invoice_number}`,
    creationDate: meta.created,
    modificationDate: meta.created,
    afRelationship: AFRelationship.Alternative,
  });
  makePdfA3(pdf, {
    title: meta.title,
    subject: meta.subject,
    created: meta.created,
    icc: assets().icc,
    xmlFileName,
    fingerprint: facturXml,
  });
}

/**
 * Stamps a renderer-produced PDF into the ZUGFeRD hybrid: the Factur-X XML as
 * a PDF/A-3 associated file, the PDF/A-3 metadata, and a document info that
 * tells the same story as the XMP. Throws when the renderer's output cannot
 * be loaded as a PDF; the caller then falls back to the built-in renderer.
 */
export async function stampRendererPdf(input: {
  data: XmlInvoiceData;
  facturXml: string;
  /** The visible layer: the renderer's PDF of the template-rendered invoice. */
  pdfBytes: Uint8Array;
  /** Name used for the embedded file stream (default: factur-x.xml). */
  xmlFileName?: string;
}): Promise<Uint8Array> {
  const { data } = input;
  const isCredit = data.type === "credit_note";
  const created = new Date(Math.floor(Date.now() / 1000) * 1000);
  const title = `${isCredit ? "Rechnungskorrektur" : "Rechnung"} ${data.invoice_number}`;
  const subject = `${isCredit ? "Credit note" : "Invoice"} ${data.invoice_number}`;
  const pdf = await PDFDocument.load(input.pdfBytes, { updateMetadata: false });
  pdf.setTitle(title);
  pdf.setSubject(subject);
  pdf.setCreator("Inkvoice");
  pdf.setProducer("Inkvoice");
  pdf.setCreationDate(created);
  pdf.setModificationDate(created);
  await embedFacturXmlAndStampPdfA3(pdf, { ...input, title, subject, created });
  return pdf.save();
}

// ---------- PDF/A-3b + Factur-X metadata ----------

function makePdfA3(
  pdf: PDFDocument,
  meta: {
    title: string;
    subject: string;
    created: Date;
    icc: Uint8Array;
    xmlFileName: string;
    fingerprint: string;
  },
): void {
  const ctx = pdf.context;

  // Output intent: device RGB colours are interpreted as sRGB.
  const iccRef = ctx.register(ctx.flateStream(meta.icc, { N: 3 }));
  const intent = ctx.obj({
    Type: "OutputIntent",
    S: "GTS_PDFA1",
    OutputConditionIdentifier: PDFString.of("sRGB IEC61966-2.1"),
    Info: PDFString.of("sRGB IEC61966-2.1"),
    DestOutputProfile: iccRef,
  });
  pdf.catalog.set(PDFName.of("OutputIntents"), ctx.obj([ctx.register(intent)]));

  // XMP metadata, uncompressed as PDF/A requires.
  const xmp = new TextEncoder().encode(buildXmp(meta));
  const metadata = ctx.stream(xmp, { Type: "Metadata", Subtype: "XML", Length: xmp.length });
  pdf.catalog.set(PDFName.of("Metadata"), ctx.register(metadata));

  // PDF/A needs a file identifier in the trailer.
  const id = createHash("sha256").update(meta.fingerprint).digest("hex").slice(0, 32);
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(id), PDFHexString.of(id)]);
}

function xmlText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildXmp(meta: {
  title: string;
  subject: string;
  created: Date;
  xmlFileName: string;
}): string {
  const date = meta.created.toISOString().replace(/\.\d{3}Z$/, "Z");
  const fxProperty = (name: string, description: string) => `
              <rdf:li rdf:parseType="Resource">
                <pdfaProperty:name>${name}</pdfaProperty:name>
                <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                <pdfaProperty:category>external</pdfaProperty:category>
                <pdfaProperty:description>${description}</pdfaProperty:description>
              </rdf:li>`;
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>3</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlText(meta.title)}</rdf:li></rdf:Alt></dc:title>
      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlText(meta.subject)}</rdf:li></rdf:Alt></dc:description>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <xmp:CreatorTool>Inkvoice</xmp:CreatorTool>
      <xmp:CreateDate>${date}</xmp:CreateDate>
      <xmp:ModifyDate>${date}</xmp:ModifyDate>
      <xmp:MetadataDate>${date}</xmp:MetadataDate>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
      <pdf:Producer>Inkvoice</pdf:Producer>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
      <fx:DocumentType>INVOICE</fx:DocumentType>
      <fx:DocumentFileName>${xmlText(meta.xmlFileName)}</fx:DocumentFileName>
      <fx:Version>1.0</fx:Version>
      <fx:ConformanceLevel>${FACTURX_LEVEL}</fx:ConformanceLevel>
    </rdf:Description>
    <rdf:Description rdf:about=""
        xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/"
        xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#"
        xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
      <pdfaExtension:schemas>
        <rdf:Bag>
          <rdf:li rdf:parseType="Resource">
            <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
            <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
            <pdfaSchema:prefix>fx</pdfaSchema:prefix>
            <pdfaSchema:property>
              <rdf:Seq>${fxProperty("DocumentFileName", "The name of the embedded XML document")}${fxProperty("DocumentType", "The type of the hybrid document in capital letters, e.g. INVOICE or ORDER")}${fxProperty("Version", "The actual version of the standard applying to the embedded XML document")}${fxProperty("ConformanceLevel", "The conformance level of the embedded XML document")}
              </rdf:Seq>
            </pdfaSchema:property>
          </rdf:li>
        </rdf:Bag>
      </pdfaExtension:schemas>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

// ---------- drawing helpers ----------

function text(
  page: PDFPage,
  txt: string,
  size: number,
  x: number,
  y: number,
  font: PDFFont,
  color = INK,
  strong = false,
): void {
  if (!strong) {
    page.drawText(txt, { x, y, size, font, color });
    return;
  }
  // Bold: fill plus a thin outline in the text colour.
  page.pushOperators(
    pushGraphicsState(),
    setTextRenderingMode(TextRenderingMode.FillAndOutline),
    setLineWidth(size * 0.035),
    setStrokingColor(color as Color),
  );
  page.drawText(txt, { x, y, size, font, color });
  page.pushOperators(popGraphicsState());
}

function right(
  page: PDFPage,
  txt: string,
  size: number,
  rightX: number,
  y: number,
  font: PDFFont,
  color = INK,
  strong = false,
): void {
  text(page, txt, size, rightX - font.widthOfTextAtSize(txt, size), y, font, color, strong);
}

function lines(
  page: PDFPage,
  txt: string,
  size: number,
  x: number,
  y: number,
  font: PDFFont,
  color = INK,
  lineHeight: number,
): number {
  for (const line of txt.split(/\r?\n/)) {
    page.drawText(line, { x, y, size, font, color });
    y -= lineHeight;
  }
  return y;
}

function wrapText(
  page: PDFPage,
  txt: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string {
  const out: string[] = [];
  // Line breaks the user typed are kept; each line wraps on its own.
  for (const paragraph of txt.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !line) {
        line = candidate;
      } else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

function hline(page: PDFPage, y: number, strong: boolean): number {
  page.drawLine({
    start: { x: TABLE_X, y },
    end: { x: TABLE_X + TABLE_W, y },
    thickness: strong ? 0.8 : 0.3,
    color: strong ? INK : FAINT,
  });
  return y;
}

function tableHeader(page: PDFPage, font: PDFFont, y: number): void {
  const cols: Array<[string, number, boolean]> = [
    ["Pos.", COL_POS, false],
    ["Beschreibung", COL_DESC, false],
    ["Menge", COL_QTY, true],
    ["Einzelpreis", COL_PRICE, true],
    ["Gesamt", COL_TOTAL, true],
  ];
  for (const [label, x, alignRight] of cols) {
    if (alignRight) right(page, label, 8, MARGIN + x, y, font, MUTED);
    else text(page, label, 8, MARGIN + x, y, font, MUTED);
  }
}

function drawTotals(
  page: PDFPage,
  font: PDFFont,
  y: number,
  rows: Array<[string, string]>,
): number {
  for (const [label, value] of rows) {
    text(page, label, 9, MARGIN + TOTALS_LABEL, y, font, INK);
    right(page, value, 9, MARGIN + COL_TOTAL, y, font, INK);
    y -= 13;
  }
  return y;
}

function drawTotal(
  page: PDFPage,
  bold: PDFFont,
  y: number,
  label: string,
  value: string,
  size: number,
): number {
  text(page, label, size, MARGIN + TOTALS_LABEL, y, bold, INK, true);
  right(page, value, size, MARGIN + COL_TOTAL, y, bold, INK, true);
  return y - size - 4;
}

// ---------- formatting helpers ----------

function taxLabel(tax: XmlInvoiceData["tax_breakdown"][number]): string {
  if (tax.tax_rate === 0) {
    const zero: Record<string, string> = {
      E: "Steuerbefreit",
      AE: "Reverse Charge",
      K: "Steuerfreie innergem. Lieferung",
      G: "Steuerfreie Ausfuhr",
      O: "Nicht steuerbar",
    };
    return zero[(tax.category_code || "").toUpperCase()] || "Umsatzsteuer 0 %";
  }
  // Written the German way, without trailing zeros: 19 %, 5,5 %, 9,975 %.
  return `Umsatzsteuer ${percent(tax.tax_rate).replace(".", ",")} %`;
}

function normalizeEinvoiceLocale(locale: string | null | undefined): string | undefined {
  const tag = (locale || "").trim();
  if (!tag) return undefined;
  // Bare language tags like "de" have no region, so Intl keeps prefix € ("€ 1.234,56")
  // instead of Germany's suffix ("1.234,56 €").
  if (tag.toLowerCase() === "de") return "de-DE";
  return tag;
}

/** A quantity on an invoice from before 0.9.0, which stays as it went out. */
function fmtQty(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(3).replace(/\.?0+$/, "");
}

/**
 * The discount row of the totals. An invoice's discount is positive and is
 * shown as "- 100,00". A credit note's is negative like its other amounts, so
 * it is shown as "+ 100,00" and the column still adds up (-1.000 + 100 - 180).
 */
export function discountText(
  amount: number,
  currency: string,
  localeOverride?: string,
  numberFormat?: string,
): string {
  return amount < 0
    ? `+ ${formatCurrency(-amount, currency, numberFormat, localeOverride)}`
    : `- ${formatCurrency(amount, currency, numberFormat, localeOverride)}`;
}

function utf8Bytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
