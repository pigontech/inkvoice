import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { decryptValue, encryptValue } from "../utils/encrypted-value";
import { logger } from "../utils/logger";
import { qrToDataUri } from "../utils/qr-code";
import { base32, generateTotpSecret, matchTotp, otpauthUrl } from "../utils/totp";
import { logActivity } from "./activity.service";
import { hashToken } from "./api-token.service";
import { revokeAllDeviceSessions } from "./device-session.service";

// The second step of signing in with a password: a six-digit code from an
// authenticator app, or one of ten recovery codes when the phone is gone.
// SSO sign-ins, API tokens and sessions that already exist never come here.

const RECOVERY_CODES = 10;
const RECOVERY_CODE_LENGTH = 12;
// Without 0, 1, i, l and o, which look like one another on paper.
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_MAX_WRONG = 5;

const SETUP_TTL_MS = 30 * 60 * 1000;
const SETUP_MAX_WRONG = 10;

const LOCK_AFTER_WRONG = 10;
const FIRST_LOCK_MINUTES = 15;
const LONGEST_LOCK_MINUTES = 24 * 60;

interface TwoFactorRow {
  user_id: string;
  secret: string;
  enabled_at: string | null;
  last_used_step: number | null;
  failed_count: number;
  lock_count: number;
  locked_until: string | null;
  created_at: string;
}

export type CodeCheck =
  | { ok: true; method: "app" }
  | { ok: true; method: "recovery_code"; codesLeft: number }
  | { ok: false; reason: "wrong" }
  | { ok: false; reason: "locked"; retryAfter: number };

function find(userId: string): TwoFactorRow | null {
  return getDb()
    .query("SELECT * FROM user_two_factor WHERE user_id = ?")
    .get(userId) as TwoFactorRow | null;
}

export function twoFactorEnabled(userId: string): boolean {
  return !!find(userId)?.enabled_at;
}

export function twoFactorStatus(userId: string) {
  const enabledAt = find(userId)?.enabled_at ?? null;
  return {
    enabled: enabledAt !== null,
    enabled_at: enabledAt,
    recovery_codes_left: enabledAt ? recoveryCodesLeft(userId) : 0,
  };
}

// ---------------------------------------------------------------------------
// The app's key
// ---------------------------------------------------------------------------

/** Bound to the user, so a key copied to another row does not open there. */
function secretPurpose(userId: string): string {
  return `two-factor key of ${userId}`;
}

function openSecret(row: TwoFactorRow): Buffer | null {
  const secret = decryptValue(row.secret, secretPurpose(row.user_id));
  if (secret === null) {
    logger.warn(
      { user_id: row.user_id },
      "The two-factor key can't be opened with this JWT_SECRET; only recovery codes work",
    );
    return null;
  }
  return Buffer.from(secret, "hex");
}

/**
 * Starts over with a new key. Null when two-factor is already on. `host` is
 * where the user signs in, for the name of the entry in the app.
 */
export function startTwoFactorSetup(user: { id: string; username: string }, host = "") {
  const secret = generateTotpSecret();
  const saved = getDb().run(
    `INSERT INTO user_two_factor (user_id, secret, created_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE
     SET secret = excluded.secret, created_at = excluded.created_at, failed_count = 0
     WHERE enabled_at IS NULL`,
    [
      user.id,
      encryptValue(secret.toString("hex"), secretPurpose(user.id)),
      new Date().toISOString(),
    ],
  );
  if (saved.changes === 0) return null;
  const url = otpauthUrl(secret, user.username, host);
  return { secret: base32(secret), otpauth_url: url, qr_code: qrToDataUri(url) };
}

/**
 * Turns two-factor on with the first code from the app, and signs out every
 * browser and phone, which a password alone had let in. API tokens stay: they
 * belong to programs that can't enter a code, and their user can revoke them.
 *
 * A setup ends after half an hour or ten wrong codes. Else somebody at a
 * signed-in browser could guess the code of one that was never finished, and
 * get the recovery codes.
 */
export function enableTwoFactor(
  userId: string,
  code: string,
):
  | { ok: true; recoveryCodes: string[] }
  | { ok: false; reason: "not_started" | "already_on" | "wrong" } {
  const row = find(userId);
  if (row?.enabled_at) return { ok: false, reason: "already_on" };
  if (!row || Date.now() - Date.parse(row.created_at) >= SETUP_TTL_MS) {
    return { ok: false, reason: "not_started" };
  }
  const secret = openSecret(row);
  if (!secret) return { ok: false, reason: "not_started" };

  const db = getDb();
  const step = matchTotp(secret, normalize(code));
  if (step === null) {
    if (row.failed_count + 1 >= SETUP_MAX_WRONG) {
      db.run("DELETE FROM user_two_factor WHERE user_id = ?", [userId]);
      return { ok: false, reason: "not_started" };
    }
    db.run("UPDATE user_two_factor SET failed_count = failed_count + 1 WHERE user_id = ?", [
      userId,
    ]);
    return { ok: false, reason: "wrong" };
  }

  const recoveryCodes = db.transaction(() => {
    db.run(
      "UPDATE user_two_factor SET enabled_at = ?, last_used_step = ?, failed_count = 0 WHERE user_id = ?",
      [new Date().toISOString(), step, userId],
    );
    db.run("UPDATE users SET session_version = session_version + 1 WHERE id = ?", [userId]);
    revokeAllDeviceSessions(userId, "two_factor_enabled");
    return replaceRecoveryCodes(userId);
  })();
  return { ok: true, recoveryCodes };
}

/** Turns it off, with everything that belongs to it. False when it was not on. */
export function disableTwoFactor(userId: string): boolean {
  const db = getDb();
  return db.transaction(() => {
    const wasOn = twoFactorEnabled(userId);
    for (const table of ["user_two_factor", "user_recovery_codes", "login_challenges"]) {
      db.run(`DELETE FROM ${table} WHERE user_id = ?`, [userId]);
    }
    return wasOn;
  })();
}

// ---------------------------------------------------------------------------
// Codes
// ---------------------------------------------------------------------------

/** People type codes in groups, and copy them with spaces or dashes. */
function normalize(code: string): string {
  return code.replace(/[\s-]/g, "").toLowerCase();
}

/** Bound to the user, so equal codes of two people don't look alike. */
function hashRecoveryCode(userId: string, code: string): string {
  return hashToken(`${userId}:${code}`);
}

/** Ten new recovery codes; the ones before stop working. Shown once, stored as hashes. */
export function replaceRecoveryCodes(userId: string): string[] {
  const db = getDb();
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODES) {
    codes.add(
      Array.from(
        { length: RECOVERY_CODE_LENGTH },
        () => RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)],
      ).join(""),
    );
  }
  db.transaction(() => {
    db.run("DELETE FROM user_recovery_codes WHERE user_id = ?", [userId]);
    for (const code of codes) {
      db.run("INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)", [
        userId,
        hashRecoveryCode(userId, code),
      ]);
    }
  })();
  return [...codes].map((code) => code.replace(/(.{4})(?=.)/g, "$1-"));
}

function recoveryCodesLeft(userId: string): number {
  const row = getDb()
    .query("SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = ? AND used_at IS NULL")
    .get(userId) as { n: number };
  return row.n;
}

/** Forgets wrong codes and a lock: after a right code, or when an owner or Admin sets the password. */
export function clearTwoFactorLock(userId: string): void {
  getDb().run(
    "UPDATE user_two_factor SET failed_count = 0, lock_count = 0, locked_until = NULL WHERE user_id = ?",
    [userId],
  );
}

/**
 * Checks a code of a user who has two-factor on, and uses it up. Ten wrong
 * ones in a row lock app codes for a while, twice as long each time, since six
 * digits can be guessed. Recovery codes can't be, so they work during a lock.
 */
export function checkTwoFactorCode(userId: string, code: string): CodeCheck {
  const row = find(userId);
  if (!row?.enabled_at) return { ok: false, reason: "wrong" };
  const typed = normalize(code);
  const lockedMs = row.locked_until ? Date.parse(row.locked_until) - Date.now() : 0;

  if (typed.length === RECOVERY_CODE_LENGTH) {
    if (takeRecoveryCode(userId, typed)) {
      clearTwoFactorLock(userId);
      return { ok: true, method: "recovery_code", codesLeft: recoveryCodesLeft(userId) };
    }
    if (lockedMs > 0) return { ok: false, reason: "wrong" };
  } else {
    if (lockedMs > 0) {
      return { ok: false, reason: "locked", retryAfter: Math.ceil(lockedMs / 1000) };
    }
    const secret = openSecret(row);
    const step = secret && matchTotp(secret, typed);
    if (step !== null && takeStep(userId, step)) {
      clearTwoFactorLock(userId);
      return { ok: true, method: "app" };
    }
  }
  return countWrongCode(row);
}

/** One statement, so of two requests with the same code only one gets in. */
function takeStep(userId: string, step: number): boolean {
  const taken = getDb().run(
    `UPDATE user_two_factor SET last_used_step = ?
     WHERE user_id = ? AND enabled_at IS NOT NULL
       AND (last_used_step IS NULL OR last_used_step < ?)`,
    [step, userId, step],
  );
  return taken.changes === 1;
}

function takeRecoveryCode(userId: string, code: string): boolean {
  const taken = getDb().run(
    "UPDATE user_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL",
    [new Date().toISOString(), userId, hashRecoveryCode(userId, code)],
  );
  return taken.changes === 1;
}

function countWrongCode(row: TwoFactorRow): CodeCheck {
  const db = getDb();
  if (row.failed_count + 1 < LOCK_AFTER_WRONG) {
    db.run("UPDATE user_two_factor SET failed_count = failed_count + 1 WHERE user_id = ?", [
      row.user_id,
    ]);
    return { ok: false, reason: "wrong" };
  }

  const minutes = Math.min(FIRST_LOCK_MINUTES * 2 ** row.lock_count, LONGEST_LOCK_MINUTES);
  db.run(
    "UPDATE user_two_factor SET failed_count = 0, lock_count = lock_count + 1, locked_until = ? WHERE user_id = ?",
    [new Date(Date.now() + minutes * 60_000).toISOString(), row.user_id],
  );
  const user = db.query("SELECT username FROM users WHERE id = ?").get(row.user_id) as {
    username: string;
  } | null;
  logActivity({
    user_id: row.user_id,
    user_name: user?.username,
    action: "two_factor_locked",
    resource_type: "user",
    resource_id: row.user_id,
    metadata: { minutes },
  });
  return { ok: false, reason: "locked", retryAfter: minutes * 60 };
}

// ---------------------------------------------------------------------------
// Between the password and the code
// ---------------------------------------------------------------------------

export interface LoginChallenge {
  challenge: string;
  /** Seconds. */
  expires_in: number;
}

/**
 * What a right password gives when two-factor is on: a random string that
 * proves it for five minutes and opens nothing else. Null when it is off.
 */
export function createLoginChallenge(user: {
  id: string;
  session_version?: number;
}): LoginChallenge | null {
  if (!twoFactorEnabled(user.id)) return null;
  const db = getDb();
  const challenge = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.run("DELETE FROM login_challenges WHERE expires_at <= ?", [new Date(now).toISOString()]);
  db.run(
    "INSERT INTO login_challenges (token_hash, user_id, session_version, expires_at) VALUES (?, ?, ?, ?)",
    [
      hashToken(challenge),
      user.id,
      user.session_version ?? 0,
      new Date(now + CHALLENGE_TTL_MS).toISOString(),
    ],
  );
  return { challenge, expires_in: CHALLENGE_TTL_MS / 1000 };
}

export type ChallengeAnswer =
  | { ok: true; userId: string; check: Extract<CodeCheck, { ok: true }> }
  | { ok: false; reason: "expired" }
  | Extract<CodeCheck, { ok: false }>;

/**
 * Answers a challenge with a code. It is gone after a right one, after five
 * wrong ones, and as soon as the password it stands for no longer counts: the
 * account was deactivated, its sessions were ended or two-factor was turned off.
 */
export function answerLoginChallenge(challenge: string, code: string): ChallengeAnswer {
  const db = getDb();
  const tokenHash = hashToken(challenge);
  const row = db
    .query(
      `SELECT c.user_id, c.failed_count
       FROM login_challenges c
       JOIN users u ON u.id = c.user_id
       JOIN user_two_factor t ON t.user_id = c.user_id
       WHERE c.token_hash = ? AND c.expires_at > ? AND u.is_active = 1
         AND u.session_version = c.session_version AND t.enabled_at IS NOT NULL`,
    )
    .get(tokenHash, new Date().toISOString()) as {
    user_id: string;
    failed_count: number;
  } | null;
  const drop = () => db.run("DELETE FROM login_challenges WHERE token_hash = ?", [tokenHash]);
  if (!row) {
    drop();
    return { ok: false, reason: "expired" };
  }

  const check = checkTwoFactorCode(row.user_id, code);
  if (check.ok) {
    drop();
    return { ok: true, userId: row.user_id, check };
  }
  // A lock leaves the challenge, so a recovery code can still answer it.
  if (check.reason === "wrong") {
    if (row.failed_count + 1 >= CHALLENGE_MAX_WRONG) {
      // Not "wrong": nobody should type a sixth code that can't work.
      drop();
      return { ok: false, reason: "expired" };
    }
    db.run("UPDATE login_challenges SET failed_count = failed_count + 1 WHERE token_hash = ?", [
      tokenHash,
    ]);
  }
  return check;
}
