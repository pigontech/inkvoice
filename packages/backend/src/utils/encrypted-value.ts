import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { getEnv } from "./env";

// Values the server has to read back, so they can't be stored as a hash: kept
// under AES-256-GCM with a key made from JWT_SECRET, which is not in the
// database. A copy of the database alone does not open them.
const VERSION = "v1";
const CIPHER = "aes-256-gcm";
const TAG_BYTES = 16;

/** Every purpose has a key of its own, so a value only opens where it belongs. */
function keyFor(purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", getEnv().JWT_SECRET, "", `inkvoice ${purpose}`, 32));
}

export function encryptValue(text: string, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, keyFor(purpose), iv, { authTagLength: TAG_BYTES });
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return [VERSION, ...[iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url"))].join(
    ".",
  );
}

/** The text again, or null when it can't be opened, such as after JWT_SECRET changed. */
export function decryptValue(stored: string, purpose: string): string | null {
  const [version, iv, tag, data, ...rest] = stored.split(".");
  if (version !== VERSION || data === undefined || rest.length > 0) return null;
  try {
    const decipher = createDecipheriv(CIPHER, keyFor(purpose), Buffer.from(iv, "base64url"), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
