// Reads some members of a large JSON object without parsing the others: most
// of an Invoice Ninja backup is its activity log, and the logins and keys in it
// are none of our business.

export class JsonError extends Error {}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;

const isSpace = (byte: number) => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

/** The members of the object in `bytes` that are `wanted`, parsed. */
export function parseMembers(bytes: Uint8Array, wanted: Set<string>): Map<string, unknown> {
  const decoder = new TextDecoder();
  const parse = (from: number, to: number): unknown => {
    try {
      return JSON.parse(decoder.decode(bytes.subarray(from, to)));
    } catch {
      throw new JsonError(`Unreadable value at byte ${from}`);
    }
  };
  let pos = 0;
  const skipSpace = () => {
    while (pos < bytes.length && isSpace(bytes[pos])) pos++;
  };
  const expect = (byte: number) => {
    skipSpace();
    if (bytes[pos] !== byte) throw new JsonError(`Unexpected text at byte ${pos}`);
    pos++;
  };
  /** From a quote to after the one that closes the text. */
  const skipText = () => {
    for (;;) {
      const end = bytes.indexOf(QUOTE, pos + 1);
      if (end < 0) throw new JsonError("The file ends in the middle of a text");
      pos = end;
      let slashes = 0;
      while (bytes[end - 1 - slashes] === BACKSLASH) slashes++;
      if (slashes % 2 === 0) break;
    }
    pos++;
  };
  const skipValue = () => {
    let depth = 0;
    while (pos < bytes.length) {
      const byte = bytes[pos];
      if (byte === QUOTE) {
        skipText();
        continue;
      }
      if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) depth++;
      else if (depth === 0 && (byte === COMMA || byte === CLOSE_OBJECT)) return;
      else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) depth--;
      pos++;
    }
    throw new JsonError("The file ends too early");
  };

  // A byte order mark.
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) pos = 3;
  const found = new Map<string, unknown>();
  expect(OPEN_OBJECT);
  skipSpace();
  if (bytes[pos] === CLOSE_OBJECT) return found;
  for (;;) {
    skipSpace();
    const nameStart = pos;
    if (bytes[pos] !== QUOTE) throw new JsonError(`Unexpected text at byte ${pos}`);
    skipText();
    const name = String(parse(nameStart, pos));
    expect(COLON);
    const valueStart = pos;
    skipValue();
    if (wanted.has(name)) found.set(name, parse(valueStart, pos));
    if (bytes[pos] === CLOSE_OBJECT) return found;
    pos++;
  }
}
