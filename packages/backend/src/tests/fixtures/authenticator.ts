import { totpCode } from "../../utils/totp";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Reads a key the way an authenticator app does: base32, spaces and case ignored. */
export function base32Decode(text: string): Buffer {
  const bits = [...text.replace(/[\s=]/g, "").toUpperCase()]
    .map((ch) => ALPHABET.indexOf(ch).toString(2).padStart(5, "0"))
    .join("");
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2)));
}

/** The code an authenticator app shows for this key, `steps` half minutes from now. */
export function appCode(key: string, steps = 0): string {
  return totpCode(base32Decode(key), Math.floor(Date.now() / 30_000) + steps);
}
