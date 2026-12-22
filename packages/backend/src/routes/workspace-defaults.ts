import { Hono } from "hono";
import { isEmailConfigured } from "../services/email.service";
import { getWorkspaceDefaults } from "../services/settings.service";

/** The settings the app needs for every role; GET /settings is for owners and Admins. */
export const workspaceDefaults = new Hono();

workspaceDefaults.get("/", async (c) => {
  const emailConfigured = await isEmailConfigured();
  return c.json({
    success: true,
    data: { ...getWorkspaceDefaults(), email_configured: emailConfigured ? "true" : "false" },
  });
});
