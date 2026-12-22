import { create } from "zustand";

// A palette is the color theme (the tokens in styles/globals.css). It is
// separate from the light/dark color scheme in use-theme.ts: every palette has
// a light and a dark variant.
//
// Which palette a browser shows is resolved in this order:
//   1. the personal pick made in the account menu (this browser only),
//   2. the install default an admin sets under Settings, General,
//   3. the built-in default.
export const PALETTES = [
  // `swatch` is [ground, accent], fixed colors that picture the palette in the picker.
  { id: "classic", labelKey: "header.palette_classic", swatch: ["#f9fafc", "#2571ec"] },
  { id: "highlighter", labelKey: "header.palette_highlighter", swatch: ["#f3f2ef", "#fad622"] },
  {
    id: "classic-high-contrast",
    labelKey: "header.palette_classic_high_contrast",
    swatch: ["#eaeef4", "#2571ec"],
  },
] as const;

export type Palette = (typeof PALETTES)[number]["id"];

/** What an install shows until an admin picks something else: the blue look. */
export const BUILT_IN_PALETTE: Palette = "classic";

/** The personal pick. Present only after an explicit choice in the account menu. */
export const PALETTE_STORAGE_KEY = "inkvoice-palette";
/** The install default as the server last reported it. A cache, so the first
 *  paint already has the right colors; the server stays the source of truth. */
export const INSTALL_PALETTE_STORAGE_KEY = "inkvoice-palette-install";

/** A known palette id, or null. Classic was called "default" for one day, and
 *  that build stored the value on every visit without anyone picking it, so a
 *  stored "default" is not a pick: it reads as null and follows the install. */
export function parsePalette(value: unknown): Palette | null {
  return PALETTES.find((p) => p.id === value)?.id ?? null;
}

/** Read a palette out of a raw localStorage value. Values are JSON strings (the
 *  format the personal pick has always had); a bare id is accepted too. */
export function parseStoredPalette(raw: string | null): Palette | null {
  if (raw === null) return null;
  try {
    return parsePalette(JSON.parse(raw));
  } catch {
    return parsePalette(raw);
  }
}

/** Personal pick first, then the install default, then the built-in one. */
export function resolvePalette(personal: unknown, installDefault: unknown): Palette {
  return parsePalette(personal) ?? parsePalette(installDefault) ?? BUILT_IN_PALETTE;
}

interface PaletteSources {
  /** This browser's own pick, or null while it follows the install default. */
  personal: Palette | null;
  /** The install default, or null until the server (or the cache) has said. */
  installDefault: Palette | null;
}

const usePaletteSources = create<PaletteSources>(() => ({
  personal: null,
  installDefault: null,
}));

function readStored(key: string): Palette | null {
  try {
    return parseStoredPalette(localStorage.getItem(key));
  } catch {
    // storage is blocked: behave as if nothing was stored
    return null;
  }
}

function writeStored(key: string, palette: Palette | null): void {
  try {
    if (palette === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(palette));
  } catch {
    // ignore quota / privacy errors: the choice then lasts until the page closes
  }
}

/** Put the palette on <html>. Classic is the absence of the attribute, because
 *  its tokens are the :root ones in globals.css. */
export function applyPalette(palette: Palette): void {
  const root = document.documentElement;
  if (palette === "classic") root.removeAttribute("data-palette");
  else root.setAttribute("data-palette", palette);
}

function update(sources: Partial<PaletteSources>): void {
  usePaletteSources.setState(sources);
  const { personal, installDefault } = usePaletteSources.getState();
  applyPalette(resolvePalette(personal, installDefault));
}

function loadFromStorage(): void {
  update({
    personal: readStored(PALETTE_STORAGE_KEY),
    installDefault: readStored(INSTALL_PALETTE_STORAGE_KEY),
  });
}

/** Apply the stored palette. Called once before the first render so the app
 *  never paints in the other palette first. Nothing is written here: only an
 *  explicit pick may end up in storage. */
export function initPalette(): void {
  loadFromStorage();
  // Follow a pick, or a new install default, that another tab stored.
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key === PALETTE_STORAGE_KEY || e.key === INSTALL_PALETTE_STORAGE_KEY) {
      loadFromStorage();
    }
  });
}

/** Store this browser's own pick. null goes back to following the install default. */
export function setPersonalPalette(palette: Palette | null): void {
  writeStored(PALETTE_STORAGE_KEY, palette);
  update({ personal: palette });
}

/** Take the install default from the server (the public config, or the settings
 *  an admin just saved). Anything unknown is ignored, so a server that does not
 *  report one leaves the last known value alone. */
export function setInstallPalette(value: unknown): void {
  const palette = parsePalette(value);
  if (!palette) return;
  writeStored(INSTALL_PALETTE_STORAGE_KEY, palette);
  update({ installDefault: palette });
}

export function usePalette() {
  const personal = usePaletteSources((s) => s.personal);
  const installDefault = usePaletteSources((s) => s.installDefault) ?? BUILT_IN_PALETTE;
  return { personal, installDefault, setPersonalPalette };
}
