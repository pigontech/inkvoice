/**
 * For the frames that show an invoice, a quote or a statement. The document runs
 * no scripts, and a link in it opens as an ordinary page in a tab of its own.
 */
export const DOCUMENT_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

/** The margins of a printed document, the same from its page in the app and from the customer's link. */
export const PRINT_STYLE = "<style>@page { size: A4; margin: 5mm; } body { padding: 5mm; }</style>";

/** Below this width a document is laid out for a phone. */
const PHONE = 640;

const PHONE_STYLE = `
  html, body { width: auto !important; min-width: 0 !important; margin: 0 !important; }
  body { padding: 16px !important; overflow-wrap: anywhere; }
  body * { max-width: 100% !important; min-height: 0 !important; box-sizing: border-box !important; }
  body *:not(img) { min-width: 0 !important; }
  td, th { padding-left: 3px !important; padding-right: 3px !important; overflow-wrap: normal; }
  th { font-size: 10px !important; letter-spacing: 0 !important; }
  [data-fit~="long"] { overflow-wrap: anywhere; }
  td:first-child, th:first-child { padding-left: 0 !important; }
  td:last-child, th:last-child { padding-right: 0 !important; }
  [data-fit~="mark"] { display: none !important; }
  [data-fit~="flow"] { position: static !important; height: auto !important; width: auto !important; margin-bottom: 16px !important; }
  [data-fit~="pad"] { padding: 0 !important; }
  [data-fit~="shift"] { margin: 0 0 16px !important; width: auto !important; min-height: 0 !important; }
  [data-fit~="right"] { margin-left: auto !important; }
  [data-fit~="row"] { flex-wrap: wrap !important; gap: 12px !important; }
  [data-fit~="squeezed"] > * { flex-basis: auto !important; }
`;

const isRow = (style: CSSStyleDeclaration) =>
  style.display === "flex" && style.flexDirection === "row";

/** Whether a part of the row, such as the bank details, has no room left beside a wide one. */
const isSqueezed = (row: HTMLElement) =>
  [...row.children].some(
    (part) =>
      part.clientWidth < row.clientWidth / 3 &&
      part.scrollHeight > row.clientWidth / 3 &&
      (part.textContent?.trim().length ?? 0) > 20,
  );

/** Marks what a template puts at a fixed place of the sheet, so that the phone style can undo it. */
function markFixedParts(doc: Document) {
  const view = doc.defaultView!;
  for (const el of doc.body.querySelectorAll<HTMLElement>("*")) {
    const style = view.getComputedStyle(el);
    const marks: string[] = [];
    if (style.position === "absolute" || style.position === "fixed") {
      marks.push(el.textContent?.trim() || el.querySelector("img, svg") ? "flow" : "mark");
    }
    // Rows that only fill the sheet, and words that would push the amounts out.
    if (el.tagName === "TR" && !el.textContent?.trim() && !el.querySelector("img, svg")) {
      marks.push("mark");
    }
    if (/^T[DH]$/.test(el.tagName) && /\S{15,}/.test(el.textContent ?? "")) marks.push("long");
    const cell = /^(TD|TH|LI|UL|OL)$/.test(el.tagName);
    const sides = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
    if (!cell && sides > 60) marks.push("pad");
    if (!cell && Number.parseFloat(style.marginLeft) > 100) {
      marks.push(Number.parseFloat(style.marginTop) < 0 ? "shift" : "right");
    }
    if (marks.length) el.dataset.fit = marks.join(" ");
  }
}

/**
 * Makes the document in a frame as wide as the frame, and with `grow` the frame
 * as high as the document. On a phone the parts of the sheet go below each other
 * and the margins shrink. What is still too wide then, or on a tablet, is scaled
 * down. Only the frame changes: a print or a PDF is made from the document itself.
 */
export function fitDocument(frame: HTMLIFrameElement, grow: boolean) {
  const doc = frame.contentDocument;
  if (!doc?.body || !frame.clientWidth) return;
  doc.getElementById("fit-document")?.remove();
  for (const el of doc.querySelectorAll<HTMLElement>("[data-fit]")) delete el.dataset.fit;
  doc.body.style.removeProperty("transform");
  doc.body.style.removeProperty("width");
  // The document is measured in a frame of the least height, as one that fills
  // its frame would never get smaller. The page keeps its height meanwhile.
  const before = frame.offsetHeight;
  frame.style.removeProperty("height");
  frame.style.removeProperty("min-height");
  frame.style.marginBottom = `${before - frame.offsetHeight}px`;
  // Nor is there a scrollbar in it once it has its height.
  if (grow) doc.documentElement.style.overflow = "hidden";

  const phone = frame.clientWidth < PHONE;
  const style = doc.createElement("style");
  style.id = "fit-document";
  if (phone) {
    markFixedParts(doc);
    for (const el of doc.body.querySelectorAll<HTMLElement>("*")) {
      if (isRow(doc.defaultView!.getComputedStyle(el)) && el.scrollWidth > el.clientWidth + 1)
        el.dataset.fit = `${el.dataset.fit ?? ""} row`.trim();
    }
    style.textContent = PHONE_STYLE;
    doc.head.append(style);
    for (const el of doc.body.querySelectorAll<HTMLElement>("*")) {
      if (isRow(doc.defaultView!.getComputedStyle(el)) && isSqueezed(el))
        el.dataset.fit = `${el.dataset.fit ?? ""} row squeezed`.trim();
    }
  }

  const width = doc.documentElement.clientWidth;
  if (phone && doc.documentElement.scrollWidth > width + 1) {
    style.textContent += "td, th { white-space: normal !important; }";
  }
  const needed = doc.documentElement.scrollWidth;
  const scale = needed > width + 1 ? width / needed : 1;
  if (scale < 1) {
    style.textContent += `
      html { overflow-x: hidden; }
      body { width: ${needed}px !important; transform-origin: 0 0; }`;
    doc.head.append(style);
  }
  const full = doc.documentElement.scrollHeight;
  const height = full * scale;
  if (scale < 1) {
    // What is scaled down still takes its full height, and would end in a gap.
    style.textContent += `
      body { transform: scale(${scale}); margin-bottom: ${height - full}px !important; }`;
  }
  if (grow) {
    const { bottom } = doc.body.getBoundingClientRect();
    // A short document on a phone leaves no gap below it.
    const end = phone ? bottom + doc.documentElement.scrollTop : height;
    frame.style.height = `${Math.ceil(end) + 1}px`;
    if (phone) frame.style.minHeight = "0";
  }
  doc.documentElement.style.removeProperty("overflow");
  frame.style.removeProperty("margin-bottom");
}
