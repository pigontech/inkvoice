/** The languages the interface comes in, as in the frontend's i18n. */
export const UI_LANGUAGES = ["en", "tr", "es", "de", "fr"] as const;

export interface User {
  id: string;
  username: string;
  email: string | null;
  display_name: string | null;
  password_hash: string;
  is_admin: number;
  is_active: number;
  /** RBAC role ("Owner" | "Admin" | "Accountant" | "Viewer" | "ExternalAccountant"); null on legacy rows. */
  role: string | null;
  /** Signed into session JWTs as `sv`; bumped to end them (see middleware/auth.ts). */
  session_version?: number;
  /** The interface language they picked (UI_LANGUAGES); null until they pick one. */
  language: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserPermission {
  id: string;
  user_id: string;
  resource: string;
  action: string;
}

export type Resource =
  | "invoices"
  | "customers"
  | "products"
  | "expenses"
  | "templates"
  | "settings"
  | "tax_definitions"
  | "users";
export type Action = "read" | "create" | "update" | "delete" | "publish" | "void" | "export";
