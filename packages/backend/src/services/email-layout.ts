import { escapeHtml } from "../utils/html";

// The email design: one layout and the blocks that go in it, shared by every
// email the app sends. Tables and inline styles only, so it renders alike in
// Gmail, Outlook, Apple Mail and on phones, and one short style block adds
// dark mode and phone spacing (Gmail keeps a style block under 8 KB). No web
// fonts and no remote CSS: the mark is the only image, and every email reads
// in full with images off.
//
// Text parameters are HTML that the caller already escaped (see `esc`), so a
// block can hold a link or a bold name. URLs are raw: each block checks them
// for http(s) and escapes them itself.

export const EMAIL_COLORS = {
  ground: "#f9fafc",
  card: "#ffffff",
  muted: "#f1f3f8",
  border: "#dee0e4",
  ink: "#020307",
  ink2: "#2e333c",
  ink3: "#51555e",
  blue: "#2571ec",
  link: "#1664de",
  info: "#1447e6",
  infoSoft: "#e8f1ff",
  ok: "#067857",
  // One step darker than the app's warning colour, to pass 4.5:1 on its fill.
  warn: "#a14900",
  warnSoft: "#fdf0e3",
  bad: "#bf000f",
  badSoft: "#ffe2e2",
} as const;

const C = EMAIL_COLORS;
const SANS =
  "'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const BRAND =
  "Geist, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO =
  "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

/** Escape a value for the HTML of an email. */
export const esc = (value: string | number | null | undefined): string =>
  escapeHtml(String(value ?? ""));

/** An http(s) URL ready for an href or src attribute, or "" for anything else. */
export function safeUrl(url: string | null | undefined): string {
  if (!url) return "";
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? escapeHtml(url) : "";
  } catch {
    return "";
  }
}

// --- Inline pieces -------------------------------------------------------------

export function strong(html: string): string {
  return `<strong class="ik-t1" style="color:${C.ink};font-weight:600;">${html}</strong>`;
}

/** A text link. An address that isn't http(s) leaves the text unlinked. */
export function link(html: string, url: string | null | undefined): string {
  const href = safeUrl(url);
  if (!href) return html;
  return `<a class="ik-a" href="${href}" style="color:${C.link};text-decoration:underline;">${html}</a>`;
}

/** A short value in a mono pill, such as a workspace address. */
export function chip(html: string): string {
  return `<span class="ik-mut ik-ln ik-t1" style="font-family:${MONO};font-size:13px;background-color:${C.muted};border:1px solid ${C.border};border-radius:4px;padding:1px 6px;color:${C.ink};white-space:nowrap;">${html}</span>`;
}

export function mono(html: string, size = 13): string {
  return `<span style="font-family:${MONO};font-size:${size}px;">${html}</span>`;
}

/** Text in the colour that says money came in. */
export function positive(html: string): string {
  return `<span class="ik-ok" style="color:${C.ok};font-weight:600;">${html}</span>`;
}

export function muted(html: string): string {
  return `<span class="ik-t3" style="color:${C.ink3};">${html}</span>`;
}

// --- Blocks ------------------------------------------------------------------

const LABEL = `font-family:${MONO};font-size:11px;line-height:16px;letter-spacing:0.1em;text-transform:uppercase;color:${C.ink3};`;

/** The small label above a headline. */
export function eyebrow(html: string): string {
  return `<p class="ik-t3" style="margin:0 0 12px;${LABEL}">${html}</p>`;
}

export function heading(html: string): string {
  return `<h1 class="ik-t1 ik-h1" style="margin:0 0 16px;font-family:${SANS};font-size:24px;line-height:32px;font-weight:600;letter-spacing:-0.01em;color:${C.ink};">${html}</h1>`;
}

export interface ParagraphOptions {
  /** Space below: 16 by default, 8 before a list, 0 for the last block. */
  space?: number;
}

export function paragraph(html: string, opts: ParagraphOptions = {}): string {
  return `<p class="ik-t2" style="margin:0 0 ${opts.space ?? 16}px;font-size:15px;line-height:24px;color:${C.ink2};">${html}</p>`;
}

/** Small print: expiry, why the email came, what to do if it was not expected. */
export function note(html: string, opts: ParagraphOptions = {}): string {
  return `<p class="ik-t3" style="margin:0 0 ${opts.space ?? 12}px;font-size:13px;line-height:20px;color:${C.ink3};">${html}</p>`;
}

/** A mono label over a group of rows. */
export function sectionLabel(html: string, top = 8): string {
  return `<p class="ik-t3" style="margin:${top}px 0 6px;${LABEL}">${html}</p>`;
}

export interface ButtonOptions {
  /**
   * The line that repeats the address as text, for account emails, such as
   * "If the button doesn't work, copy this link into your browser:".
   */
  fallback?: string;
  top?: number;
  space?: number;
}

/** The one action of an email: 44 px tall. Nothing when the URL isn't http(s). */
export function button(
  label: string,
  url: string | null | undefined,
  opts: ButtonOptions = {},
): string {
  const href = safeUrl(url);
  if (!href) return "";
  const html = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:${opts.top ?? 4}px 0 ${opts.space ?? 24}px;"><tr><td bgcolor="${C.blue}" style="background-color:${C.blue};border-radius:6px;mso-padding-alt:12px 20px;"><a href="${href}" target="_blank" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:15px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;">${label}</a></td></tr></table>`;
  if (!opts.fallback) return html;
  return `${html}<p class="ik-t3" style="margin:0 0 16px;font-size:13px;line-height:20px;color:${C.ink3};">${opts.fallback}<br><span class="ik-a" style="font-family:${MONO};font-size:12px;line-height:18px;color:${C.link};word-break:break-all;">${href}</span></p>`;
}

function labelCell(html: string, border: string): string {
  return `<td class="ik-t3 ik-ln ik-lbl" width="150" style="padding:10px 14px;vertical-align:top;width:150px;font-family:${MONO};font-size:11px;line-height:20px;letter-spacing:0.08em;text-transform:uppercase;color:${C.ink3};${border}">${html}</td>`;
}

const BOX = `width:100%;border-collapse:separate;border-spacing:0;border:1px solid ${C.border};border-radius:8px;`;

/** Label and value rows in a bordered box, such as Workspace, Role, Username. */
export function facts(rows: Array<[label: string, value: string]>, space = 24): string {
  const body = rows
    .map(([label, value], i) => {
      const border = i ? `border-top:1px solid ${C.border};` : "";
      return `<tr>${labelCell(label, border)}<td class="ik-t1 ik-ln" style="padding:10px 14px;vertical-align:top;font-size:14px;line-height:20px;color:${C.ink};${border}">${value}</td></tr>`;
    })
    .join("");
  return `<table role="presentation" class="ik-ln" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}margin:0 0 ${space}px;">${body}</table>`;
}

/** A large amount on a muted panel, with optional rows under it. */
export function amountPanel(
  label: string,
  amount: string,
  unit: string,
  rows: Array<[label: string, value: string]> = [],
  space = 24,
): string {
  const radius = rows.length ? "8px 8px 0 0" : "8px";
  // An amount from 10 million up is too wide for a phone, so there it gets the heading's size.
  const phone = amount.length > 13 ? " ik-h1" : "";
  const top = `<tr><td colspan="2" class="ik-mut" style="padding:18px 16px 16px;background-color:${C.muted};border-radius:${radius};"><p class="ik-t3" style="margin:0 0 4px;${LABEL}">${label}</p><p class="ik-t1${phone}" style="margin:0;font-size:32px;line-height:40px;font-weight:600;letter-spacing:-0.02em;color:${C.ink};font-variant-numeric:tabular-nums;">${amount}${unit ? `<span class="ik-t3" style="font-size:15px;font-weight:500;letter-spacing:0;color:${C.ink3};"> ${unit}</span>` : ""}</p></td></tr>`;
  const border = `border-top:1px solid ${C.border};`;
  const body = rows
    .map(
      ([l, v]) =>
        `<tr>${labelCell(l, border)}<td class="ik-t1 ik-ln" style="padding:10px 14px;text-align:right;font-size:14px;line-height:20px;color:${C.ink};${border}">${v}</td></tr>`,
    )
    .join("");
  return `<table role="presentation" class="ik-ln" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}margin:0 0 ${space}px;">${top}${body}</table>`;
}

export type CalloutKind = "info" | "warn" | "bad";

const CALLOUT: Record<CalloutKind, { fill: string; text: string }> = {
  info: { fill: C.infoSoft, text: C.info },
  warn: { fill: C.warnSoft, text: C.warn },
  bad: { fill: C.badSoft, text: C.bad },
};

/** A tinted box for a tip, a billing problem or a deletion date. */
export function callout(kind: CalloutKind, html: string, space = 20): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;margin:0 0 ${space}px;"><tr><td class="ik-${kind} ik-t2" style="padding:14px 16px;background-color:${CALLOUT[kind].fill};border-radius:8px;font-size:14px;line-height:22px;color:${C.ink2};">${html}</td></tr></table>`;
}

/** The words a callout leads with, in its colour. */
export function lead(kind: CalloutKind, html: string): string {
  return `<strong class="ik-${kind}-t" style="color:${CALLOUT[kind].text};font-weight:600;">${html}</strong>`;
}

/** Numbered steps: 01, 02, 03. */
export function steps(items: string[], space = 20): string {
  const rows = items
    .map((item, i) => {
      const border = i ? `border-top:1px solid ${C.border};` : "";
      return `<tr><td class="ik-t3 ik-ln" width="40" style="${border}padding:10px 0;width:40px;vertical-align:top;font-family:${MONO};font-size:12px;line-height:24px;color:${C.ink3};">${String(i + 1).padStart(2, "0")}</td><td class="ik-t2 ik-ln" style="${border}padding:10px 0;vertical-align:top;font-size:15px;line-height:24px;color:${C.ink2};">${item}</td></tr>`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 ${space}px;">${rows}</table>`;
}

export interface ListRow {
  /** A document number, in mono. Rows without one leave the column out. */
  id?: string;
  text: string;
  /** Right-aligned, such as an amount. */
  value?: string;
}

/** Rows between hairlines: number, name, amount. */
export function rowsList(rows: ListRow[], space = 20): string {
  const withId = rows.some((row) => row.id);
  const body = rows
    .map((row, i) => {
      const border = i ? `border-top:1px solid ${C.border};` : "";
      const id = withId
        ? `<td class="ik-t1 ik-ln" width="128" style="${border}padding:10px 12px 10px 0;vertical-align:top;width:128px;font-family:${MONO};font-size:12.5px;line-height:20px;color:${C.ink};">${row.id ?? ""}</td>`
        : "";
      return `<tr>${id}<td class="ik-t2 ik-ln" style="${border}padding:10px 0;vertical-align:top;font-size:14px;line-height:20px;color:${C.ink2};">${row.text}</td><td class="ik-t1 ik-ln" style="${border}padding:10px 0 10px 12px;vertical-align:top;text-align:right;white-space:nowrap;font-size:14px;line-height:20px;color:${C.ink};font-variant-numeric:tabular-nums;">${row.value ?? ""}</td></tr>`;
    })
    .join("");
  return `<table role="presentation" class="ik-ln" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;border-top:1px solid ${C.border};border-bottom:1px solid ${C.border};margin:0 0 ${space}px;">${body}</table>`;
}

/** Up to three figures side by side: Invoiced, Paid, Outstanding. */
export function tiles(items: Array<[label: string, value: string]>, space = 16): string {
  const width = Math.floor(100 / Math.max(items.length, 1));
  const cells = items
    .map(([label, value], i) => {
      const border = i ? `border-left:1px solid ${C.border};` : "";
      return `<td class="ik-ln" width="${width}%" style="${border}padding:14px 16px;vertical-align:top;width:${width}%;"><p class="ik-t3" style="margin:0 0 6px;${LABEL}">${label}</p><p class="ik-t1" style="margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-0.01em;color:${C.ink};font-variant-numeric:tabular-nums;">${value}</p></td>`;
    })
    .join("");
  return `<table role="presentation" class="ik-ln" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}margin:0 0 ${space}px;"><tr>${cells}</tr></table>`;
}

/** An error message or other machine text. */
export function codeBlock(html: string, space = 16): string {
  return `<p class="ik-mut ik-ln ik-t1" style="margin:0 0 ${space}px;padding:10px 14px;background-color:${C.muted};border:1px solid ${C.border};border-radius:6px;font-family:${MONO};font-size:13px;line-height:20px;color:${C.ink};word-break:break-all;">${html}</p>`;
}

/** A file that came with the email: its name and a short note such as DATEV. */
export function attachment(name: string, meta: string, space = 20): string {
  return `<table role="presentation" class="ik-ln" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}margin:0 0 ${space}px;"><tr><td class="ik-t1" style="padding:12px 14px;vertical-align:middle;font-family:${MONO};font-size:13px;line-height:20px;color:${C.ink};word-break:break-all;">${name}</td><td class="ik-t3" style="padding:12px 14px;vertical-align:middle;text-align:right;white-space:nowrap;font-family:${MONO};font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:${C.ink3};">${meta}</td></tr></table>`;
}

export interface Entry {
  date: string;
  title: string;
  body: string;
}

/** Dated entries between hairlines, as in a product update. */
export function entries(items: Entry[], space = 20): string {
  const rows = items
    .map((item, i) => {
      const border = i ? `border-top:1px solid ${C.border};` : "";
      return `<tr><td class="ik-ln" style="${border}padding:14px 0;"><p class="ik-t3" style="margin:0 0 4px;${LABEL}letter-spacing:0.08em;">${item.date}</p><p class="ik-t1" style="margin:0 0 2px;font-size:15px;line-height:24px;font-weight:600;color:${C.ink};">${item.title}</p><p class="ik-t2" style="margin:0;font-size:14px;line-height:22px;color:${C.ink2};">${item.body}</p></td></tr>`;
    })
    .join("");
  return `<table role="presentation" class="ik-ln" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;border-top:1px solid ${C.border};border-bottom:1px solid ${C.border};margin:0 0 ${space}px;">${rows}</table>`;
}

export interface StatementTableLine {
  date: string;
  reference: string;
  description: string;
  charge: string;
  credit: string;
  balance: string;
}

/** A statement of account: opening balance, the lines, closing balance. */
export function statementTable(
  head: [
    date: string,
    reference: string,
    description: string,
    charges: string,
    credits: string,
    balance: string,
  ],
  opening: [label: string, amount: string],
  lines: StatementTableLine[],
  closing: [label: string, amount: string],
  space = 20,
): string {
  const cell =
    "padding:8px 6px;vertical-align:top;font-size:12.5px;line-height:18px;font-variant-numeric:tabular-nums;";
  const line = `border-bottom:1px solid ${C.border};`;
  const th = head
    .map(
      (label, i) =>
        `<th class="ik-t3 ik-ln" style="padding:8px 6px;text-align:${i >= 3 ? "right" : "left"};font-family:${MONO};font-size:10px;line-height:14px;font-weight:500;letter-spacing:0.06em;text-transform:uppercase;color:${C.ink3};${line}">${label}</th>`,
    )
    .join("");
  const td = (html: string, cls: string, opts: { mono?: boolean; nowrap?: boolean } = {}) =>
    `<td class="ik-t2 ik-ln ${cls}" style="${cell}text-align:left;color:${C.ink2};${line}${opts.mono ? `font-family:${MONO};font-size:12px;` : ""}${opts.nowrap ? "white-space:nowrap;" : ""}">${html}</td>`;
  const amount = (html: string, cls = "") =>
    `<td class="ik-t2 ik-ln ${html ? cls : "ik-st0"}" style="${cell}text-align:right;white-space:nowrap;color:${C.ink2};${line}">${html}</td>`;
  const total = (label: string, value: string, last: boolean) =>
    `<tr${last ? ' class="ik-ln"' : ""}><td colspan="5" class="ik-t1 ik-ln ik-stl" style="${cell}font-weight:${last ? 700 : 600};color:${C.ink};${last ? "" : line}">${label}</td><td class="ik-t1 ik-ln" style="${cell}text-align:right;white-space:nowrap;font-weight:${last ? 700 : 600};color:${C.ink};${last ? "" : line}">${value}</td></tr>`;
  // Shown on phones only, where the headings are gone.
  const balance = `<span class="ik-t3 ik-stn" style="display:none;mso-hide:all;">${head[5]}</span>`;
  const rows = lines
    .map(
      (l) =>
        `<tr class="ik-ln">${td(l.date, "ik-stl", { mono: true, nowrap: true })}${td(l.reference, "", { mono: true })}${td(l.description, "ik-stl")}${amount(l.charge)}${amount(l.credit)}${amount(balance + l.balance, "ik-stb")}</tr>`,
    )
    .join("");
  return `<table role="presentation" class="ik-ln ik-st" width="100%" cellpadding="0" cellspacing="0" border="0" style="${BOX}margin:0 0 ${space}px;"><thead><tr class="ik-mut" style="background-color:${C.muted};">${th}</tr></thead><tbody>${total(...opening, false)}${rows}${total(...closing, true)}</tbody></table>`;
}

// --- Header, footer and the page ---------------------------------------------

/** The mark's address on a server that serves the app, or null without one. */
export function emailMarkUrls(
  origin: string | null | undefined,
): { light: string; dark: string } | null {
  if (!origin) return null;
  const base = origin.replace(/\/+$/, "");
  return { light: `${base}/email-mark.png`, dark: `${base}/email-mark-dark.png` };
}

function markImage(src: string, size: number, cls: string, hidden: boolean): string {
  const hide = hidden
    ? "display:none;max-height:0;overflow:hidden;mso-hide:all;"
    : "display:block;";
  return `<img class="${cls}" src="${src}" width="${size}" height="${size}" alt="" style="${hide}border:0;outline:none;width:${size}px;height:${size}px;">`;
}

export interface InkvoiceHeaderOptions {
  /** Shown on the right in small capitals, such as the workspace's name. */
  context?: string;
  /** From `emailMarkUrls`; without them the wordmark stands alone. */
  mark?: { light: string; dark: string } | null;
}

/** The Inkvoice mark and wordmark, the wordmark as live text. */
export function inkvoiceHeader(opts: InkvoiceHeaderOptions = {}): string {
  const light = opts.mark ? safeUrl(opts.mark.light) : "";
  const dark = opts.mark ? safeUrl(opts.mark.dark) : "";
  const mark = light
    ? `<td width="34" style="width:34px;vertical-align:middle;">${markImage(light, 24, "ik-ml", false)}${dark ? markImage(dark, 24, "ik-md", true) : ""}</td>`
    : "";
  const context = opts.context
    ? `<td class="ik-t3" align="right" style="vertical-align:middle;text-align:right;font-family:${MONO};font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:${C.ink3};">${opts.context}</td>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tr>${mark}<td class="ik-t1" style="vertical-align:middle;font-family:${BRAND};font-size:18px;line-height:24px;font-weight:600;letter-spacing:-0.01em;color:${C.ink};">ink<span class="ik-t3" style="color:${C.ink3};">voice</span></td>${context}</tr></table>`;
}

/** The business's name, for mail a business sends its customers. */
export function businessHeader(name: string): string {
  return `<p class="ik-t1" style="margin:0;font-family:${SANS};font-size:18px;line-height:28px;font-weight:600;letter-spacing:-0.01em;color:${C.ink};">${name}</p>`;
}

/** A line under the card. */
export function footerLine(html: string): string {
  return `<p class="ik-t3" style="margin:0;font-family:${SANS};font-size:12px;line-height:19px;color:${C.ink3};">${html}</p>`;
}

/** A text link in the footer. */
export function footerLink(html: string, url: string | null | undefined): string {
  const href = safeUrl(url);
  if (!href) return html;
  return `<a class="ik-t3" href="${href}" style="color:${C.ink3};text-decoration:underline;">${html}</a>`;
}

/**
 * Where a host adds its own lines under the card (a hosted plan's "Sent with"
 * line, say): replace it with HTML such as `footerLine(...)`.
 */
export const EMAIL_FOOTER_SLOT = "<!--inkvoice:footer-->";

const STYLE = [
  ":root{color-scheme:light dark;supported-color-schemes:light dark}",
  "body{margin:0;padding:0}",
  "@media (max-width:620px){.ik-wrap{padding:16px 8px 24px!important}.ik-pad{padding:24px 20px 12px!important}.ik-h1{font-size:22px!important;line-height:30px!important}.ik-lbl{width:104px!important}}",
  // Six columns don't fit a phone. There a row of a statement is three lines, each with a
  // text on the left and a value on the right: date and reference, description and amount, balance.
  "@media (max-width:580px){.ik-st,.ik-st tbody,.ik-st tr,.ik-st td{display:block!important}",
  ".ik-st thead,.ik-st .ik-st0{display:none!important}",
  `.ik-st tr.ik-ln{border-top:1px solid ${C.border}}`,
  ".ik-st td{padding:4px 6px!important;border:0!important;text-align:right!important}",
  ".ik-st .ik-stl{float:left;clear:left;text-align:left!important}.ik-st .ik-stb{clear:left}",
  `.ik-st .ik-stn{display:inline!important;float:left;color:${C.ink3}}}`,
  "@media (prefers-color-scheme:dark){",
  ".ik-bg{background-color:#0e1014!important}",
  ".ik-card{background-color:#171a20!important}",
  ".ik-ln{border-color:#2c3038!important}",
  ".ik-mut{background-color:#20242b!important}",
  ".ik-t1{color:#f2f4f7!important}",
  ".ik-t2{color:#d3d7de!important}",
  ".ik-t3{color:#a4aab4!important}",
  ".ik-a{color:#8ab4ff!important}",
  ".ik-ok{color:#4fd69c!important}",
  ".ik-info{background-color:#172540!important}.ik-info-t{color:#8ab4ff!important}",
  ".ik-warn{background-color:#35260f!important}.ik-warn-t{color:#ffb766!important}",
  ".ik-bad{background-color:#3b1519!important}.ik-bad-t{color:#ff8c8c!important}",
  ".ik-ml{display:none!important}.ik-md{display:block!important;max-height:none!important;overflow:visible!important}",
  "}",
].join("");

// Keeps the body's first words out of the inbox preview after the preheader.
const PREHEADER_FILL = "&#847;&zwnj;&nbsp;".repeat(60);

export interface EmailDocumentOptions {
  /** The document's language, such as "en". */
  lang?: string;
  /** The subject, as the document's title. Plain text. */
  title: string;
  /** The line inbox lists show after the subject. Plain text. */
  preheader?: string;
  /** `inkvoiceHeader()` or `businessHeader()`. */
  header: string;
  /** The card's blocks. */
  body: string;
  /** Lines under the card, each from `footerLine()`. */
  footer?: string[];
}

/** The whole email: ground, header, the white card and the lines under it. */
export function emailDocument(opts: EmailDocumentOptions): string {
  const lang = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(opts.lang ?? "") ? opts.lang : "en";
  const preheader = opts.preheader
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${C.ground};">${esc(opts.preheader)}${PREHEADER_FILL}</div>`
    : "";
  const footer = `${(opts.footer ?? []).join("")}${EMAIL_FOOTER_SLOT}`;
  // Webmail takes <html> and <body> away. Without a language of its own the text gets the one of
  // the mailbox, and an "INVOICE" in small capitals is "İNVOİCE" in a Turkish one.
  return `<!DOCTYPE html>
<html lang="${lang}" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(opts.title)}</title>
<style>${STYLE}</style>
<!--[if mso]><style>body,table,td,th,p,a,span,h1,strong{font-family:Arial,Helvetica,sans-serif!important;}</style><![endif]-->
</head>
<body class="ik-bg" style="margin:0;padding:0;width:100%;background-color:${C.ground};-webkit-text-size-adjust:100%;">
${preheader}<table lang="${lang}" dir="ltr" role="presentation" class="ik-bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background-color:${C.ground};"><tr><td class="ik-wrap" align="center" style="padding:28px 16px 32px;">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;border-collapse:collapse;">
<tr><td style="padding:0 4px 16px;text-align:left;">${opts.header}</td></tr>
<tr><td><table role="presentation" class="ik-card ik-ln" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;border-spacing:0;background-color:${C.card};border:1px solid ${C.border};border-radius:10px;"><tr><td class="ik-pad ik-t2" style="padding:32px 32px 16px;text-align:left;font-family:${SANS};color:${C.ink2};">${opts.body}</td></tr></table></td></tr>
<tr><td style="padding:18px 4px 0;text-align:left;">${footer}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
}
