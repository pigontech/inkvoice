import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { User } from "../types/user";
import { HttpError } from "../utils/http-error";
import { hashPassword } from "../utils/password";
import { revokeAllDeviceSessions } from "./device-session.service";
import { clearTwoFactorLock } from "./two-factor.service";

/**
 * The password hash of an invited user who has not chosen a password yet.
 * It is not a bcrypt hash, so no password matches it.
 */
export const INVITED_HASH_PREFIX = "!invited-";

// Whether the user still has to accept an invitation. Never the hash itself.
const INVITED_COLUMN = `, (password_hash LIKE '${INVITED_HASH_PREFIX}%') AS invited`;

const TWO_FACTOR_COLUMN = `, EXISTS (
  SELECT 1 FROM user_two_factor t WHERE t.user_id = users.id AND t.enabled_at IS NOT NULL
) AS two_factor`;

function hasRoleColumn(): boolean {
  const db = getDb();
  const cols = db.query("PRAGMA table_info(users)").all() as Array<{ name: string }>;
  return cols.some((c) => c.name === "role");
}

export function listUsers() {
  const db = getDb();
  const roleCol = hasRoleColumn() ? ", role" : "";
  return db
    .query(
      `SELECT id, username, email, display_name, is_admin, is_active, created_at, updated_at${roleCol}${INVITED_COLUMN}${TWO_FACTOR_COLUMN} FROM users ORDER BY created_at`,
    )
    .all();
}

export function getUser(id: string) {
  const db = getDb();
  const roleCol = hasRoleColumn() ? ", role" : "";
  const user = db
    .query(
      `SELECT id, username, email, display_name, is_admin, is_active, created_at, updated_at${roleCol}${INVITED_COLUMN}${TWO_FACTOR_COLUMN} FROM users WHERE id = ?`,
    )
    .get(id);
  if (!user) return null;

  const permissions = db
    .query("SELECT resource, action FROM user_permissions WHERE user_id = ?")
    .all(id);

  return { ...(user as Record<string, unknown>), permissions };
}

/** Refuses a username that another account has. */
function refuseTakenUsername(username: string, id = ""): void {
  if (getDb().query("SELECT 1 FROM users WHERE username = ? AND id != ?").get(username, id)) {
    throw new HttpError(409, "This username is taken", undefined, "USERNAME_TAKEN");
  }
}

export async function createUser(data: {
  username: string;
  email?: string;
  display_name?: string;
  /** Required unless the user is invited to choose one. */
  password?: string;
  invite?: boolean;
  is_admin?: number;
  role?: string;
}) {
  const db = getDb();
  refuseTakenUsername(data.username);
  const id = crypto.randomBytes(16).toString("hex");
  let passwordHash: string;
  if (data.invite) {
    passwordHash = `${INVITED_HASH_PREFIX}${crypto.randomBytes(24).toString("hex")}`;
  } else if (data.password) {
    passwordHash = await hashPassword(data.password);
  } else {
    throw new HttpError(400, "Password is required");
  }

  if (hasRoleColumn()) {
    const role = data.role ?? (data.is_admin ? "Owner" : "Viewer");
    db.run(
      "INSERT INTO users (id, username, email, display_name, password_hash, is_admin, role) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        id,
        data.username,
        data.email || null,
        data.display_name || null,
        passwordHash,
        data.is_admin ?? (role === "Owner" ? 1 : 0),
        role,
      ],
    );
  } else {
    db.run(
      "INSERT INTO users (id, username, email, display_name, password_hash, is_admin) VALUES (?, ?, ?, ?, ?, ?)",
      [
        id,
        data.username,
        data.email || null,
        data.display_name || null,
        passwordHash,
        data.is_admin ?? 0,
      ],
    );
  }

  return getUser(id);
}

export async function updateUser(
  id: string,
  data: {
    username?: string;
    email?: string;
    display_name?: string;
    password?: string;
    is_admin?: number;
    is_active?: number;
    role?: string;
  },
) {
  const db = getDb();
  const existing = db.query("SELECT * FROM users WHERE id = ?").get(id) as
    | (User & { role?: string })
    | null;
  if (!existing) return null;
  // Before anything is saved, a new password included.
  if (data.username) refuseTakenUsername(data.username, id);

  // As in createUser, a role on its own says whether the account is an owner's.
  // Else a former owner would keep the rights that Users no longer shows.
  const roleFlag = data.role === undefined ? existing.is_admin : data.role === "Owner" ? 1 : 0;
  const isAdmin = data.is_admin ?? roleFlag;

  // deleteUser already keeps the last admin; demoting or deactivating that
  // account would lock everyone out of Users and Settings just the same.
  const staysAdmin = isAdmin === 1;
  const staysActive = (data.is_active ?? existing.is_active) === 1;
  if (existing.is_admin === 1 && existing.is_active === 1 && !(staysAdmin && staysActive)) {
    const others = db
      .query("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND is_active = 1 AND id != ?")
      .get(id) as { n: number };
    if (others.n === 0) {
      throw new HttpError(400, "Cannot demote or deactivate the last admin user");
    }
  }

  if (data.password) {
    const hash = await hashPassword(data.password);
    db.transaction(() => {
      db.run("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?", [
        hash,
        id,
      ]);
      // Whoever signed in with the old password stays signed out: browser
      // sessions end (session_version) and phones are signed out.
      db.run("UPDATE users SET session_version = session_version + 1 WHERE id = ?", [id]);
      revokeAllDeviceSessions(id, "password_changed");
      clearTwoFactorLock(id);
    })();
  }

  if (hasRoleColumn()) {
    const newRole = data.role ?? existing.role ?? null;
    db.run(
      `UPDATE users SET username = ?, email = ?, display_name = ?, is_admin = ?, is_active = ?, role = ?, updated_at = datetime('now') WHERE id = ?`,
      [
        data.username ?? existing.username,
        data.email ?? existing.email,
        data.display_name ?? existing.display_name,
        isAdmin,
        data.is_active ?? existing.is_active,
        newRole,
        id,
      ],
    );
  } else {
    db.run(
      `UPDATE users SET username = ?, email = ?, display_name = ?, is_admin = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`,
      [
        data.username ?? existing.username,
        data.email ?? existing.email,
        data.display_name ?? existing.display_name,
        isAdmin,
        data.is_active ?? existing.is_active,
        id,
      ],
    );
  }

  return getUser(id);
}

export function deleteUser(
  id: string,
  requestingUserId: string,
): { success: boolean; error?: string } {
  const db = getDb();

  if (id === requestingUserId) {
    return { success: false, error: "Cannot delete your own account" };
  }

  const adminCount = db
    .query("SELECT COUNT(*) as count FROM users WHERE is_admin = 1 AND is_active = 1")
    .get() as { count: number };
  const target = db.query("SELECT is_admin FROM users WHERE id = ?").get(id) as {
    is_admin: number;
  } | null;

  if (target?.is_admin && adminCount.count <= 1) {
    return { success: false, error: "Cannot delete the last admin user" };
  }

  db.transaction(() => {
    // The activity log keeps what the user did, under their name; its link
    // to the account would otherwise block the delete.
    const user = db.query("SELECT username FROM users WHERE id = ?").get(id) as {
      username: string;
    } | null;
    db.run(
      "UPDATE activity_log SET user_name = COALESCE(NULLIF(user_name, ''), ?), user_id = NULL WHERE user_id = ?",
      [user?.username ?? null, id],
    );
    db.run("DELETE FROM user_permissions WHERE user_id = ?", [id]);
    db.run("DELETE FROM users WHERE id = ?", [id]);
  })();
  return { success: true };
}

export function updatePermissions(
  userId: string,
  permissions: { resource: string; action: string }[],
) {
  const db = getDb();
  db.run("DELETE FROM user_permissions WHERE user_id = ?", [userId]);

  const stmt = db.prepare(
    "INSERT INTO user_permissions (id, user_id, resource, action) VALUES (?, ?, ?, ?)",
  );
  for (const perm of permissions) {
    const id = crypto.randomBytes(16).toString("hex");
    stmt.run(id, userId, perm.resource, perm.action);
  }

  return db.query("SELECT resource, action FROM user_permissions WHERE user_id = ?").all(userId);
}
