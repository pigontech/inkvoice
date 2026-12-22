import { Hono } from "hono";
import { getWorkspaceDefaults } from "../services/settings.service";

/** The settings the app needs for every role; GET /settings is for owners and Admins. */
export const workspaceDefaults = new Hono();

workspaceDefaults.get("/", (c) => c.json({ success: true, data: getWorkspaceDefaults() }));
