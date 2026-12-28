/** The roles a user can have, in the order the user dialog offers them. */
export const ROLES = ["Owner", "Admin", "Accountant", "Viewer", "ExternalAccountant"] as const;
export type Role = (typeof ROLES)[number];

const KEY: Record<Role, string> = {
  Owner: "owner",
  Admin: "admin",
  Accountant: "accountant",
  Viewer: "viewer",
  ExternalAccountant: "external_accountant",
};

type Translate = (key: string) => string;

/** A user's role. The server gives an owner's rights to every account with
 *  is_admin, whatever role is stored with it, so such an account shows as an
 *  Owner: else Users would hide who owns the workspace. */
export function userRole(
  user: { role?: string | null; is_admin?: unknown } | null | undefined,
): string {
  return user?.is_admin ? "Owner" : user?.role || "Viewer";
}

/** Whether the user owns the workspace. Owners alone see the activity log,
 *  handle backups and manage other owners. */
export function isOwner(user: { is_admin?: unknown } | null | undefined): boolean {
  return !!user?.is_admin;
}

/** Whether the user runs the workspace: an owner, or someone with the Admin
 *  role. Both open Settings and Users. */
export function managesWorkspace(
  user: { role?: string | null; is_admin?: unknown } | null | undefined,
): boolean {
  return isOwner(user) || user?.role === "Admin";
}

/** The role's name in the UI language; a role this app doesn't know shows as stored. */
export function roleName(role: string, t: Translate): string {
  const key = KEY[role as Role];
  return key ? t(`users.role_${key}`) : role;
}

/** One line on what the role may do. */
export function roleDescription(role: Role, t: Translate): string {
  return t(`users.role_${KEY[role]}_desc`);
}
