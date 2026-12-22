import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Codes from an authenticator app: TOTP (RFC 6238) with what every app
// understands, SHA-1, six digits and steps of 30 seconds.
const STEP_MS = 30_000;
const DIGITS = 6;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Base32 (RFC 4648) without padding: the form a key is typed in. */
export function base32(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

export function generateTotpSecret(): Buffer {
  return randomBytes(20);
}

/** The code for one 30-second step, counted from 1970. */
export function totpCode(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  const number = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * The step whose code this is, or null. One step before and after now count
 * too, for clocks that differ and a code typed as it changes. The caller
 * remembers the step, so that a code works once.
 */
export function matchTotp(secret: Uint8Array, code: string, now = Date.now()): number | null {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const given = Buffer.from(code);
  const current = Math.floor(now / STEP_MS);
  let match: number | null = null;
  // All three are always compared, so the time taken says nothing.
  for (const step of [current - 1, current, current + 1]) {
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), given)) match = step;
  }
  return match;
}

// What utils/qr-code.ts holds in a code that is still easy to scan (version 10).
const MAX_URL_BYTES = 213;

/** As much of `text` as fits into `room` when encoded, cut between characters. */
function encodeUpTo(text: string, room: number): string {
  let out = "";
  for (const char of text) {
    const next = out + encodeURIComponent(char);
    if (next.length > room) break;
    out = next;
  }
  return out;
}

/**
 * The link behind the QR code, which authenticator apps open too. The name and
 * the host only tell entries apart in the app, but there they have to: some
 * apps replace an entry that has the same name, and its key is gone then. So a
 * long name is cut and the host is not. A host that leaves the name no room is
 * left out.
 */
export function otpauthUrl(secret: Uint8Array, username: string, host = ""): string {
  const start = "otpauth://totp/Inkvoice:";
  const end = `?secret=${base32(secret)}&issuer=Inkvoice`;
  const room = MAX_URL_BYTES - start.length - end.length;
  const place = host && encodeURIComponent(` (${host})`);
  const name = encodeUpTo(username, room - place.length);
  return start + (name ? name + place : encodeUpTo(username, room)) + end;
}
