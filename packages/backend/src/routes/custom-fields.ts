import { type Context, Hono } from "hono";
import { z } from "zod";
import { requirePermission } from "../middleware/auth";
import { logActivity } from "../services/activity.service";
import {
  createCustomField,
  deleteCustomField,
  listCustomFields,
  orderCustomFields,
  updateCustomField,
} from "../services/custom-fields.service";
import { type CustomField, FIELD_PLACES, FIELD_TYPES } from "../types/custom-field";

const customFields = new Hono();

function log(c: Context, action: string, field: Pick<CustomField, "id" | "label" | "place">) {
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action,
    resource_type: "custom_field",
    resource_id: field.id,
    metadata: { label: field.label, place: field.place },
  });
}

// Every signed-in user reads them, as the forms ask for them.
customFields.get("/", (c) => {
  const place = z.enum(FIELD_PLACES).optional().parse(c.req.query("place"));
  return c.json({ success: true, data: listCustomFields(place) });
});

const changes = {
  options: z.array(z.string()).max(200).optional(),
  required: z.boolean().optional(),
  show_on_documents: z.boolean().optional(),
};

const createSchema = z.object({
  place: z.enum(FIELD_PLACES),
  label: z.string(),
  type: z.enum(FIELD_TYPES),
  ...changes,
});

customFields.post("/", requirePermission("settings", "update"), async (c) => {
  const field = createCustomField(createSchema.parse(await c.req.json().catch(() => null)));
  log(c, "created", field);
  return c.json({ success: true, data: field }, 201);
});

const orderSchema = z.object({ place: z.enum(FIELD_PLACES), ids: z.array(z.string()).max(1000) });

customFields.put("/order", requirePermission("settings", "update"), async (c) => {
  const { place, ids } = orderSchema.parse(await c.req.json().catch(() => null));
  return c.json({ success: true, data: orderCustomFields(place, ids) });
});

const updateSchema = z.object({
  label: z.string().optional(),
  archived: z.boolean().optional(),
  ...changes,
});

customFields.put("/:id", requirePermission("settings", "update"), async (c) => {
  const body = updateSchema.parse(await c.req.json().catch(() => null));
  const field = updateCustomField(c.req.param("id"), body);
  log(c, "updated", field);
  return c.json({ success: true, data: field });
});

customFields.delete("/:id", requirePermission("settings", "update"), (c) => {
  log(c, "deleted", deleteCustomField(c.req.param("id")));
  return c.json({ success: true });
});

export { customFields };
