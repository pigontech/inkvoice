import { type Context, Hono } from "hono";
import { setCookie } from "hono/cookie";
import { z } from "zod";
import { currentSessionVersion } from "../middleware/auth";
import { bucketRateLimiter } from "../middleware/rate-limiter";
import { logActivity } from "../services/activity.service";
import { revokeAllDeviceSessions } from "../services/device-session.service";
import { sendEmail } from "../services/email.service";
import { accountEmailLanguage, userInviteEmail } from "../services/email-templates";
import { getSetting } from "../services/settings.service";
import { getSystemMailSender } from "../services/system-mail";
import { disableTwoFactor } from "../services/two-factor.service";
import * as userService from "../services/user.service";
import { getEnv } from "../utils/env";
import { HttpError } from "../utils/http-error";
import { signToken } from "../utils/jwt";
import { INVITE_TTL_MS, passwordResetAvailable, setPasswordLink } from "./auth";
import { browserSessionOnly } from "./two-factor";

const users = new Hono();

/**
 * The seeded admin of a public demo instance, or null — including for every
 * user when DEMO_MODE is off.
 *
 * A demo hands the same account to every visitor and the login page advertises
 * its credentials (GET /public/config), so renaming it, changing its password,
 * deactivating it or deleting it locks out everyone who arrives afterwards,
 * until the next scheduled reset (DEMO_RESET_INTERVAL, 24h by default).
 *
 * Matched on the seeded username, falling back to the admin+Owner shape `seed()`
 * gives the account in case ADMIN_USER changed after it was created.
 */
function getDemoAccount(id: string): { username: string; is_active: number } | null {
  const env = getEnv();
  if (!env.DEMO_MODE) return null;

  const user = userService.getUser(id) as {
    username: string;
    is_active: number;
    is_admin: number;
    role?: string;
  } | null;
  if (!user) return null;

  const isSeededAdmin =
    user.username === env.ADMIN_USER || (user.is_admin === 1 && user.role === "Owner");
  return isSeededAdmin ? user : null;
}

const DEMO_LOCKED_ERROR = {
  success: false,
  error:
    "This is the shared demo account. Its username, password and status are locked so the next visitor can still sign in, and it cannot be deleted.",
  code: "DEMO_ACCOUNT_LOCKED",
} as const;

/**
 * Owners' accounts are the owners' business. An Admin runs Settings and Users
 * alongside them, but can't make someone an owner, or change, sign out or
 * remove one: either would hand over the workspace.
 */
const OWNER_ONLY_ERROR = {
  success: false,
  error: "Only an owner can add, change or remove an owner",
  code: "OWNER_ONLY",
} as const;

function actsAsOwner(c: Context): boolean {
  return !!c.get("user")?.is_admin;
}

function isOwnerAccount(id: string | undefined): boolean {
  const user = id
    ? (userService.getUser(id) as { is_admin?: number; role?: string | null } | null)
    : null;
  return !!user && (!!user.is_admin || user.role === "Owner");
}

/**
 * Whether these fields would make the account an owner's. Signing in takes any
 * is_admin but 0 for an owner, so this does too.
 */
function makesOwner(data: { is_admin?: number; role?: string }): boolean {
  return !!data.is_admin || data.role === "Owner";
}

users.get("/", (c) => {
  const data = userService.listUsers();
  return c.json({ success: true, data });
});

users.get("/:id", (c) => {
  const user = userService.getUser(c.req.param("id"));
  if (!user) {
    return c.json({ success: false, error: "User not found" }, 404);
  }
  return c.json({ success: true, data: user });
});

const ROLE_ENUM = z.enum(["Owner", "Admin", "Accountant", "Viewer", "ExternalAccountant"]);

/** A switch as the database keeps it: 0 or 1, and no number in between. */
const switchSchema = z.union([z.literal(0), z.literal(1)]);

const createUserSchema = z
  .object({
    username: z.string().min(1).max(50),
    email: z.string().email().optional().or(z.literal("")),
    display_name: z.string().max(100).optional().or(z.literal("")),
    password: z.string().min(12, "Password must be at least 12 characters").optional(),
    /** Email the user a link to choose their own password instead. */
    invite: z.boolean().optional(),
    is_admin: switchSchema.optional(),
    role: ROLE_ENUM.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.invite && !data.email) {
      ctx.addIssue({
        code: "custom",
        path: ["email"],
        message: "An invite needs an email address",
      });
    }
    if (!data.invite && !data.password) {
      ctx.addIssue({ code: "custom", path: ["password"], message: "Password is required" });
    }
  });

const INVITE_UNAVAILABLE = {
  success: false,
  error: "Invites need email to be set up, so set a password instead",
  code: "INVITE_UNAVAILABLE",
} as const;

interface InvitedUser {
  id: string;
  username: string;
  email: string | null;
  role?: string;
}

/** Email `user` a link to choose a password. True when it went out. */
async function sendInvite(c: Context, user: InvitedUser): Promise<boolean> {
  if (!user.email) return false;
  const url = `${setPasswordLink(c, user.id, INVITE_TTL_MS)}&invite=1`;
  const me = userService.getUser(c.get("userId")) as {
    username?: string;
    display_name?: string | null;
  } | null;
  const inviter = me?.display_name || me?.username || "Inkvoice";
  const company = getSetting("company_name") || "Inkvoice";
  // In the business's language, also where a hosting deployment sends its own invitation.
  const locale = accountEmailLanguage();
  const sendMail = getSystemMailSender();
  if (sendMail) {
    const result = await sendMail({
      to: user.email,
      template: "workspace-invite",
      locale,
      vars: {
        workspace: company,
        inviter,
        url,
        email: user.email,
        username: user.username,
        role: user.role ?? "",
      },
    });
    return result.success;
  }
  const result = await sendEmail({
    to: user.email,
    ...userInviteEmail({ inviter, company, username: user.username, url, locale }),
  });
  return result.success;
}

users.post("/", async (c) => {
  const body = await c.req.json();
  const { invite, ...parsed } = createUserSchema.parse(body);
  if (!actsAsOwner(c) && makesOwner(parsed)) {
    return c.json(OWNER_ONLY_ERROR, 403);
  }
  if (invite && !(await passwordResetAvailable())) {
    return c.json(INVITE_UNAVAILABLE, 400);
  }
  const user = (await userService.createUser({ ...parsed, invite })) as InvitedUser | null;
  if (!invite || !user) return c.json({ success: true, data: user }, 201);
  // The account stays when the email fails: the invite can be sent again.
  const inviteSent = await sendInvite(c, user);
  return c.json({ success: true, data: { ...user, invite_sent: inviteSent } }, 201);
});

// Send an invitation again, for someone who has not chosen a password yet.
users.post("/:id/invite", bucketRateLimiter("user-invite", 20, 3600), async (c) => {
  if (!actsAsOwner(c) && isOwnerAccount(c.req.param("id"))) {
    return c.json(OWNER_ONLY_ERROR, 403);
  }
  const user = userService.getUser(c.req.param("id") ?? "") as
    | (InvitedUser & { invited: number })
    | null;
  if (!user) {
    return c.json({ success: false, error: "User not found" }, 404);
  }
  if (!user.invited) {
    return c.json({ success: false, error: "This user has already chosen a password" }, 409);
  }
  if (!user.email) {
    return c.json({ success: false, error: "Add an email address to send an invite" }, 400);
  }
  if (!(await passwordResetAvailable())) {
    return c.json(INVITE_UNAVAILABLE, 400);
  }
  if (!(await sendInvite(c, user))) {
    return c.json({ success: false, error: "The invite email could not be sent" }, 502);
  }
  return c.json({ success: true, data: { email: user.email } });
});

const updateUserSchema = z.object({
  username: z.string().min(1).max(50).optional(),
  email: z.string().email().optional().or(z.literal("")),
  display_name: z.string().max(100).optional().or(z.literal("")),
  password: z.string().min(12, "Password must be at least 12 characters").optional(),
  is_admin: switchSchema.optional(),
  is_active: switchSchema.optional(),
  role: ROLE_ENUM.optional(),
});

users.put("/:id", async (c) => {
  const body = await c.req.json();
  const parsed = updateUserSchema.parse(body);
  const id = c.req.param("id");
  if (!actsAsOwner(c) && (isOwnerAccount(id) || makesOwner(parsed))) {
    return c.json(OWNER_ONLY_ERROR, 403);
  }

  // Only the sign-in fields are locked on a demo account; everything else stays
  // editable so the demo still shows off user management. Compared against the
  // current row rather than tested for presence, because the edit form always
  // submits the whole user, changed or not.
  const demoAccount = getDemoAccount(id);
  if (
    demoAccount &&
    (!!parsed.password ||
      (parsed.username !== undefined && parsed.username !== demoAccount.username) ||
      (parsed.is_active !== undefined && parsed.is_active !== demoAccount.is_active))
  ) {
    return c.json(DEMO_LOCKED_ERROR, 403);
  }

  const user = await userService.updateUser(id, parsed);
  if (!user) {
    return c.json({ success: false, error: "User not found" }, 404);
  }

  // A new password ends the user's browser sessions, the one making this
  // request included. When admins change their own password from a browser,
  // hand that browser a fresh session so saving the form does not sign them out.
  // An impersonation token gets none: the new session would be the account's own,
  // without the mark and for the full SESSION_TTL. It has no `sv`, so it goes on
  // until it expires.
  const session = c.get("user");
  if (
    parsed.password &&
    id === c.get("userId") &&
    !c.get("apiToken") &&
    !c.get("deviceSession") &&
    !session.impersonator_id
  ) {
    const env = getEnv();
    const token = await signToken({
      sub: session.sub,
      username: String((user as Record<string, unknown>).username),
      is_admin: session.is_admin,
      tenant_id: session.tenant_id,
      sv: currentSessionVersion(id),
    });
    setCookie(c, "session", token, {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: "Strict",
      maxAge: env.SESSION_TTL,
      path: "/",
    });
    return c.json({ success: true, data: { ...user, session_token: token } });
  }
  return c.json({ success: true, data: user });
});

users.delete("/:id", (c) => {
  const userId = c.get("userId");
  if (!actsAsOwner(c) && isOwnerAccount(c.req.param("id"))) {
    return c.json(OWNER_ONLY_ERROR, 403);
  }
  if (getDemoAccount(c.req.param("id"))) {
    return c.json(DEMO_LOCKED_ERROR, 403);
  }
  const result = userService.deleteUser(c.req.param("id"), userId);
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 400);
  }
  return c.json({ success: true });
});

// Signs a user out of every mobile device. Owners and Admins, via the /users
// guard; only an owner signs out an owner.
users.delete("/:id/device-sessions", (c) => {
  const id = c.req.param("id");
  if (!actsAsOwner(c) && isOwnerAccount(id)) {
    return c.json(OWNER_ONLY_ERROR, 403);
  }
  if (!userService.getUser(id)) {
    return c.json({ success: false, error: "User not found" }, 404);
  }
  const revoked = revokeAllDeviceSessions(id, "revoked_by_admin");
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "revoke_device_sessions",
    resource_type: "user",
    resource_id: id,
    metadata: { revoked },
  });
  return c.json({ success: true });
});

// For somebody who lost the phone and the recovery codes. Never for oneself:
// that takes the password and a code (routes/two-factor.ts), which whoever
// found a signed-in browser does not have.
users.delete("/:id/two-factor", browserSessionOnly, (c) => {
  const id = c.req.param("id");
  if (id === c.get("userId")) {
    return c.json(
      {
        success: false,
        error: "Turn off your own two-factor sign-in under My account",
        code: "OWN_ACCOUNT",
      },
      403,
    );
  }
  if (!actsAsOwner(c) && isOwnerAccount(id)) {
    return c.json(OWNER_ONLY_ERROR, 403);
  }
  const user = userService.getUser(id) as { username: string } | null;
  if (!user) {
    return c.json({ success: false, error: "User not found" }, 404);
  }
  if (disableTwoFactor(id)) {
    logActivity({
      user_id: c.get("userId"),
      user_name: c.get("user")?.username,
      action: "two_factor_disabled_by_admin",
      resource_type: "user",
      resource_id: id,
      metadata: { target_username: user.username },
    });
  }
  return c.json({ success: true });
});

const batchSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  action: z.enum(["delete", "activate", "deactivate"]),
});

users.post("/batch", async (c) => {
  const body = await c.req.json();
  const parsed = batchSchema.parse(body);
  const userId = c.get("userId");
  const errors: { id: string; reason: string }[] = [];
  let succeeded = 0;

  for (const id of parsed.ids) {
    if (id === userId) {
      errors.push({ id, reason: "Cannot modify own account" });
      continue;
    }
    if (!actsAsOwner(c) && isOwnerAccount(id)) {
      errors.push({ id, reason: OWNER_ONLY_ERROR.error });
      continue;
    }
    // Same lockout as the single-user routes, reachable here by an admin the
    // visitor created themselves. Activating is always safe.
    if (parsed.action !== "activate" && getDemoAccount(id)) {
      errors.push({ id, reason: DEMO_LOCKED_ERROR.error });
      continue;
    }
    try {
      if (parsed.action === "delete") {
        const result = userService.deleteUser(id, userId);
        if (result.success) {
          succeeded++;
        } else {
          errors.push({ id, reason: result.error || "Cannot delete" });
        }
      } else if (parsed.action === "activate") {
        await userService.updateUser(id, { is_active: 1 });
        succeeded++;
      } else if (parsed.action === "deactivate") {
        await userService.updateUser(id, { is_active: 0 });
        succeeded++;
      }
    } catch (err) {
      errors.push({ id, reason: err instanceof HttpError ? err.message : "Unexpected error" });
    }
  }

  return c.json({ success: true, data: { succeeded, failed: errors.length, errors } });
});

const permissionsSchema = z.object({
  permissions: z.array(
    z.object({
      resource: z.enum([
        "invoices",
        "customers",
        "products",
        "templates",
        "settings",
        "tax_definitions",
        "users",
      ]),
      action: z.enum(["read", "create", "update", "delete", "publish", "void", "export"]),
    }),
  ),
});

// Legacy per-user grants widen a role, so they stay with owners.
users.put("/:id/permissions", async (c) => {
  if (!actsAsOwner(c)) {
    return c.json(OWNER_ONLY_ERROR, 403);
  }
  const body = await c.req.json();
  const parsed = permissionsSchema.parse(body);
  const targetId = c.req.param("id");
  const target = userService.getUser(targetId) as { username?: string } | null;
  const data = userService.updatePermissions(targetId, parsed.permissions);

  // Audit log: who changed which user's permissions, with the new set as
  // metadata so the change is reconstructable from the log alone.
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: "update_permissions",
    resource_type: "user",
    resource_id: targetId,
    metadata: {
      target_username: target?.username,
      permissions: parsed.permissions,
    },
  });

  return c.json({ success: true, data });
});

export { users };
