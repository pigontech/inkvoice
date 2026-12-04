import { Hono } from "hono";
import { z } from "zod";
import {
  API_SCOPE_ACTIONS,
  API_SCOPE_RESOURCES,
  isValidApiScope,
} from "../middleware/api-token-scope";
import { getEnabledPluginIds } from "../plugins/settings";
import { createToken, listTokens, revokeToken } from "../services/api-token.service";

const apiTokens = new Hono();

const createSchema = z.object({
  name: z.string().min(1).max(100),
  // Empty/omitted = full-access token (acts as the owner). Otherwise a list of
  // "resource:action" grants validated against the known scope vocabulary,
  // which includes "plugins:<id>" for every registered plugin.
  scopes: z.array(z.string().refine(isValidApiScope, "Unknown scope")).optional(),
});

// Advertises the scope vocabulary so the UI can render checkboxes. `plugins`
// lists the enabled plugin ids; each is granted as "plugins:<id>:<action>".
apiTokens.get("/scopes", (c) => {
  return c.json({
    success: true,
    data: {
      resources: API_SCOPE_RESOURCES,
      actions: API_SCOPE_ACTIONS,
      plugins: getEnabledPluginIds(),
    },
  });
});

apiTokens.get("/", (c) => {
  return c.json({ success: true, data: listTokens(c.get("userId")) });
});

apiTokens.post("/", async (c) => {
  const { name, scopes } = createSchema.parse(await c.req.json());
  const { token, record } = createToken(c.get("userId"), name, scopes ?? []);
  // `token` is the only time the plain value is ever returned.
  return c.json({ success: true, data: { ...record, token } }, 201);
});

apiTokens.delete("/:id", (c) => {
  const ok = revokeToken(c.req.param("id"), c.get("userId"));
  if (!ok) return c.json({ success: false, error: "Token not found" }, 404);
  return c.json({ success: true });
});

export { apiTokens };
