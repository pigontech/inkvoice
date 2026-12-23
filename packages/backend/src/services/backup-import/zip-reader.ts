// Reads a backup zip in memory without writing anything to disk. Only the
// entries the importer asks for are inflated. The archive is refused as a
// whole when an entry name could escape a folder (absolute paths, ".."),
// when an entry is a symlink, or when the archive is larger than the limits
// below, so a crafted file cannot exhaust memory or smuggle paths through.

import { crc32, inflateRawSync } from "node:zlib";

export const ZIP_LIMITS = {
  /** Entries in the central directory. A Crater "full" backup holds the app folder. */
  maxEntries: 100_000,
  /** Sum of the uncompressed sizes the archive declares, all entries. */
  maxTotalUncompressed: 4 * 1024 * 1024 * 1024,
  /** One entry the importer inflates (the database dump is the largest). */
  maxEntryUncompressed: 512 * 1024 * 1024,
  /** Everything the importer inflates from one archive. */
  maxExtractedTotal: 768 * 1024 * 1024,
};

/** The message ends up in the server's log, so it names no file of the archive. */
export class ZipError extends Error {}

/** The database in the archive is larger than one import may unpack. */
export class DumpTooLargeError extends ZipError {}

export interface ZipEntryInfo {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc: number;
  localHeaderOffset: number;
  isDirectory: boolean;
}

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

/** A name that would land outside the folder it is unpacked into. */
export function isUnsafeEntryName(name: string): boolean {
  if (name.length === 0 || name.includes("\0")) return true;
  const normalized = name.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return true;
  return normalized.split("/").some((part) => part === "..");
}

function u64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x1_0000_0000 + lo;
}

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder("utf-8").decode(bytes);
  // Without the UTF-8 flag the name is CP437; ASCII covers the paths the
  // importer looks for, so anything else is read as Latin-1.
  return Array.from(bytes, (b) => String.fromCharCode(b)).join("");
}

export class ZipReader {
  readonly entries: ZipEntryInfo[] = [];
  private readonly files = new Map<string, ZipEntryInfo>();
  readonly view: DataView;
  private extracted = 0;

  constructor(readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.readCentralDirectory();
  }

  private readCentralDirectory(): void {
    const { data, view } = this;
    if (data.length < 22) throw new ZipError("Not a zip file");

    // The end record sits in the last 64 KB + 22 bytes (it may carry a comment).
    let eocd = -1;
    for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) {
      if (view.getUint32(i, true) === SIG_EOCD) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError("Not a zip file");

    let count = view.getUint16(eocd + 10, true);
    let cdSize = view.getUint32(eocd + 12, true);
    let cdOffset = view.getUint32(eocd + 16, true);

    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locator = eocd - 20;
      if (locator < 0 || view.getUint32(locator, true) !== SIG_ZIP64_LOCATOR) {
        throw new ZipError("Damaged zip file");
      }
      const zip64 = u64(view, locator + 8);
      if (zip64 + 56 > data.length || view.getUint32(zip64, true) !== SIG_ZIP64_EOCD) {
        throw new ZipError("Damaged zip file");
      }
      count = u64(view, zip64 + 32);
      cdSize = u64(view, zip64 + 40);
      cdOffset = u64(view, zip64 + 48);
    }

    if (count > ZIP_LIMITS.maxEntries) {
      throw new ZipError(`The backup holds too many files (${count})`);
    }
    if (cdOffset + cdSize > data.length) throw new ZipError("Damaged zip file");

    let pos = cdOffset;
    let declaredTotal = 0;
    for (let n = 0; n < count; n++) {
      if (pos + 46 > data.length || view.getUint32(pos, true) !== SIG_CENTRAL) {
        throw new ZipError("Damaged zip file");
      }
      const madeBy = view.getUint16(pos + 4, true);
      const flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const crc = view.getUint32(pos + 16, true);
      let compressedSize = view.getUint32(pos + 20, true);
      let uncompressedSize = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const externalAttrs = view.getUint32(pos + 38, true);
      let localHeaderOffset = view.getUint32(pos + 42, true);
      const nameStart = pos + 46;
      if (nameStart + nameLen + extraLen > data.length) throw new ZipError("Damaged zip file");
      const name = decodeName(data.subarray(nameStart, nameStart + nameLen), (flags & 0x800) !== 0);

      // ZIP64 extra field: the sizes and offset that did not fit in 32 bits.
      let extra = nameStart + nameLen;
      const extraEnd = extra + extraLen;
      while (extra + 4 <= extraEnd) {
        const id = view.getUint16(extra, true);
        const size = view.getUint16(extra + 2, true);
        if (id === 0x0001) {
          let p = extra + 4;
          if (uncompressedSize === 0xffffffff) {
            uncompressedSize = u64(view, p);
            p += 8;
          }
          if (compressedSize === 0xffffffff) {
            compressedSize = u64(view, p);
            p += 8;
          }
          if (localHeaderOffset === 0xffffffff) localHeaderOffset = u64(view, p);
        }
        extra += 4 + size;
      }

      if (isUnsafeEntryName(name)) {
        throw new ZipError("The backup contains an unsafe file path");
      }
      // Unix hosts keep the file mode in the high half of the attributes.
      const host = madeBy >> 8;
      const mode = externalAttrs >>> 16;
      if (host === 3 && (mode & 0o170000) === 0o120000) {
        throw new ZipError("The backup contains a symbolic link");
      }

      declaredTotal += uncompressedSize;
      if (declaredTotal > ZIP_LIMITS.maxTotalUncompressed) {
        throw new ZipError("The backup is too large once unpacked");
      }

      const entry = {
        name: name.replace(/\\/g, "/"),
        method,
        compressedSize,
        uncompressedSize,
        crc,
        localHeaderOffset,
        isDirectory: name.endsWith("/"),
      };
      this.entries.push(entry);
      if (!entry.isDirectory && !this.files.has(entry.name)) this.files.set(entry.name, entry);
      pos = extraEnd + commentLen;
    }
  }

  /** The file of that name (never a folder). */
  file(name: string): ZipEntryInfo | undefined {
    return this.files.get(name);
  }

  /** The entry's bytes, inflated and checked against its CRC. */
  read(entry: ZipEntryInfo, maxSize = ZIP_LIMITS.maxEntryUncompressed): Uint8Array {
    const { data, view } = this;
    if (entry.uncompressedSize > maxSize) {
      throw new ZipError("A file in the backup is too large to import");
    }
    if (this.extracted + entry.uncompressedSize > ZIP_LIMITS.maxExtractedTotal) {
      throw new ZipError("The backup is too large to import");
    }
    const at = entry.localHeaderOffset;
    if (at + 30 > data.length || view.getUint32(at, true) !== SIG_LOCAL) {
      throw new ZipError("Damaged zip file");
    }
    const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
    const end = start + entry.compressedSize;
    if (end > data.length) throw new ZipError("Damaged zip file");
    const raw = data.subarray(start, end);

    let out: Uint8Array;
    if (entry.method === 0) {
      out = raw;
    } else if (entry.method === 8) {
      try {
        // One byte over the declared size shows a size that lies.
        out = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.uncompressedSize + 1) });
      } catch {
        throw new ZipError("A file in the backup could not be unpacked");
      }
    } else {
      throw new ZipError("The backup uses an unsupported compression method");
    }
    if (out.length !== entry.uncompressedSize || crc32(out) >>> 0 !== entry.crc) {
      throw new ZipError("A file in the backup is damaged");
    }
    this.extracted += out.length;
    return out;
  }
}
