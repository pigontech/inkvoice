import { getDb } from "../database/connection";
import type { Action, Resource, User } from "../types/user";
import { verifyPassword } from "../utils/password";
import { ALL_ACTIONS, RESOURCES, roleAllows } from "../utils/permissions";

/**
 * Who a name typed at sign-in belongs to: the user with that username, or else
 * the one with that email address. An address that several users have belongs
 * to nobody, they sign in with their username.
 */
function findForSignIn(name: string): User | null {
  const db = getDb();
  const user = db
    .query("SELECT * FROM users WHERE username = ? AND is_active = 1")
    .get(name) as User | null;
  if (user || !name.includes("@")) return user;
  const withAddress = db
    .query("SELECT * FROM users WHERE email = ? COLLATE NOCASE AND is_active = 1 LIMIT 2")
    .all(name.trim()) as User[];
  return withAddress.length === 1 ? withAddress[0] : null;
}

/**
 * The shared password check behind every sign-in path (web login and mobile
 * device sessions). Returns null for an unknown user and a wrong password
 * alike, so callers can't tell the two apart.
 */
export async function verifyCredentials(name: string, password: string): Promise<User | null> {
  const user = findForSignIn(name);

  if (!user) {
    return null;
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return null;
  }
  return user;
}

/** Asks a signed-in user for their password again, before a change that a session alone may not make. */
export async function confirmPassword(userId: string, password: string): Promise<boolean> {
  const user = getDb()
    .query("SELECT password_hash FROM users WHERE id = ? AND is_active = 1")
    .get(userId) as { password_hash: string } | null;
  return !!user && (await verifyPassword(password, user.password_hash));
}

export function getCurrentUser(userId: string) {
  const db = getDb();
  const user = db
    .query(
      "SELECT id, username, email, display_name, is_admin, role, language FROM users WHERE id = ? AND is_active = 1",
    )
    .get(userId) as Omit<User, "password_hash" | "is_active" | "created_at" | "updated_at"> | null;

  if (!user) return null;

  const permissions = db
    .query("SELECT resource, action FROM user_permissions WHERE user_id = ?")
    .all(userId) as { resource: string; action: string }[];

  return {
    ...user,
    is_admin: !!user.is_admin,
    permissions,
    access: accessFor(!!user.is_admin, user.role, permissions),
  };
}

/** Stores the interface language a user picked for themselves; null forgets it. */
export function setUserLanguage(userId: string, language: string | null): void {
  getDb().run("UPDATE users SET language = ?, updated_at = datetime('now') WHERE id = ?", [
    language,
    userId,
  ]);
}

/**
 * What the user may do on each resource, by the rule requirePermission applies
 * (admins anything, others their role plus any legacy grant), so a client can
 * hide what the server would refuse. The server still checks every request.
 */
function accessFor(
  isAdmin: boolean,
  role: string | null,
  grants: { resource: string; action: string }[],
): Record<Resource, Action[]> {
  const allowed = (resource: Resource, action: Action) =>
    isAdmin ||
    roleAllows(role, resource, action) ||
    grants.some((g) => g.resource === resource && g.action === action);
  return Object.fromEntries(
    RESOURCES.map((resource) => [resource, ALL_ACTIONS.filter((a) => allowed(resource, a))]),
  ) as Record<Resource, Action[]>;
}
