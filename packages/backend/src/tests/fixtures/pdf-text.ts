import { inflateSync } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

/** A text on a page that pdf-lib drew, with the left end of its baseline. */
export interface DrawnText {
  text: string;
  x: number;
  y: number;
  size: number;
}

function inflate(stream: PDFRawStream): string {
  const filter = stream.dict.lookup(PDFName.of("Filter"));
  const bytes =
    filter === PDFName.of("FlateDecode") ? inflateSync(stream.contents) : stream.contents;
  return new TextDecoder("latin1").decode(bytes);
}

/** The characters of the page's embedded fonts by glyph, from their ToUnicode maps. */
function charactersOf(pdf: PDFDocument, resources: PDFDict): Map<number, string> {
  const characters = new Map<number, string>();
  const hex = (digits: string) => Number.parseInt(digits, 16);
  for (const [, ref] of resources.lookup(PDFName.of("Font"), PDFDict).entries()) {
    const map = pdf.context.lookup(ref, PDFDict).lookup(PDFName.of("ToUnicode"));
    if (!(map instanceof PDFRawStream)) continue;
    const cmap = inflate(map);
    for (const [, block] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const [, glyph, units] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
        characters.set(hex(glyph), String.fromCharCode(...units.match(/.{4}/g)!.map(hex)));
      }
    }
    for (const [, block] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const [, from, to, first] of block.matchAll(
        /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g,
      )) {
        for (let glyph = hex(from); glyph <= hex(to); glyph++) {
          characters.set(glyph, String.fromCodePoint(hex(first) + glyph - hex(from)));
        }
      }
    }
  }
  return characters;
}

/** Everything written on a page, in the order it was drawn. */
export async function drawnTexts(pdfBytes: Uint8Array, pageIndex = 0): Promise<DrawnText[]> {
  const pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const { node } = pdf.getPage(pageIndex);
  const characters = charactersOf(pdf, node.lookup(PDFName.of("Resources"), PDFDict));
  const contents = node.lookup(PDFName.of("Contents"));
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => pdf.context.lookup(ref))
      : [contents];
  const content = streams.map((stream) => inflate(stream as PDFRawStream)).join("\n");
  const texts = content.matchAll(
    /\/\S+ ([\d.]+) Tf\s[^<]*?1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm\s*<([0-9A-Fa-f]*)>\s*Tj/g,
  );
  return [...texts].map(([, size, x, y, glyphs]) => ({
    text: (glyphs.match(/.{4}/g) ?? [])
      .map((glyph) => characters.get(Number.parseInt(glyph, 16)) ?? "")
      .join(""),
    x: Number(x),
    y: Number(y),
    size: Number(size),
  }));
}

/** The same without the places. */
export const pdfTextRuns = async (pdfBytes: Uint8Array, pageIndex = 0): Promise<string[]> =>
  (await drawnTexts(pdfBytes, pageIndex)).map(({ text }) => text);
