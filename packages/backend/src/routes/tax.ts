import { Hono } from "hono";
import { z } from "zod";
import { requirePermission } from "../middleware/auth";
import * as taxService from "../services/tax.service";

const tax = new Hono();

tax.get("/", requirePermission("tax_definitions", "read"), (c) => {
  const data = taxService.listTaxDefinitions();
  return c.json({ success: true, data });
});

const taxSchema = z.object({
  name: z.string().min(1).max(100),
  // Required unless component_ids makes it a combined tax, whose rate is the
  // sum of its parts (the service checks that).
  rate: z.number().min(0).max(100).optional(),
  // Two or more taxes make a combined tax, such as GST + QST; [] turns a
  // combined tax back into one with its own rate. Left out on an edit, the
  // parts stay.
  component_ids: z.array(z.string().min(1)).max(10).optional(),
  description: z.string().max(255).optional().or(z.literal("")),
  category_code: z.enum(["S", "Z", "E", "AE", "G", "O", "K", "L", "M"]).optional(),
  // Your registration number for this tax, such as a GST or QST number:
  // documents that charge the tax print it. Left out on an edit, it stays.
  vendor_tax_id: z.string().max(100).optional().or(z.literal("")),
  is_default: z.number().min(0).max(1).optional(),
  is_active: z.number().min(0).max(1).optional(),
});

tax.post("/", requirePermission("tax_definitions", "create"), async (c) => {
  const body = await c.req.json();
  const parsed = taxSchema.parse(body);
  const def = taxService.createTaxDefinition(parsed);
  return c.json({ success: true, data: def }, 201);
});

tax.put("/:id", requirePermission("tax_definitions", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = taxSchema.parse(body);
  const def = taxService.updateTaxDefinition(c.req.param("id"), parsed);
  if (!def) {
    return c.json({ success: false, error: "Tax definition not found" }, 404);
  }
  return c.json({ success: true, data: def });
});

tax.delete("/:id", requirePermission("tax_definitions", "delete"), (c) => {
  const result = taxService.deleteTaxDefinition(c.req.param("id"));
  if (!result.success) {
    return c.json({ success: false, error: result.error }, 409);
  }
  return c.json({ success: true });
});

export { tax };
