/** The character sets of Windows that programs save a plain text file in, each for some languages. */
export type WindowsPage =
  | `windows-${874 | 1250 | 1251 | 1252 | 1253 | 1254 | 1255 | 1256 | 1257 | 1258}`
  | "shift_jis"
  | "gbk"
  | "big5"
  | "euc-kr";

export const decode = (bytes: Uint8Array, encoding: "utf-8" | "utf-16le" | WindowsPage) =>
  new TextDecoder(encoding as ConstructorParameters<typeof TextDecoder>[0]).decode(bytes);

/**
 * The characters of a file. One that is neither UTF-16 nor UTF-8 comes from
 * Windows. It is valid in most of its character sets and only has wrong letters
 * in the others, so `windowsPage` says which one to take.
 */
export function decodeFile<Page extends WindowsPage>(
  bytes: Uint8Array,
  windowsPage: () => Page,
): { text: string; encoding: "utf-8" | "utf-16le" | Page } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: decode(bytes, "utf-16le"), encoding: "utf-16le" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    const encoding = windowsPage();
    return { text: decode(bytes, encoding), encoding };
  }
}
