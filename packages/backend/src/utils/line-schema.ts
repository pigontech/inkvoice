import { z } from "zod";
import { customFieldValues } from "../services/custom-fields.service";
import { isItem, LINE_KINDS } from "./line-kinds";

const line = z
  .object({
    kind: z.enum(LINE_KINDS).optional(),
    product_id: z.string().optional().nullable(),
    description: z.string().max(500),
    quantity: z.number().min(0),
    unit_price: z.number().min(0),
    unit: z.string().max(20).optional(),
    tax_id: z.string().optional().nullable(),
    tax_rate: z.number().min(0).max(100).optional(),
    // A combined tax's parts with the rates the line was priced with, as GET
    // returns them; the server works the parts out from tax_id either way.
    taxes: z
      .array(
        z.object({
          tax_id: z.string().optional().nullable(),
          tax_rate: z.number().min(0).max(100).optional().nullable(),
        }),
      )
      .max(10)
      .optional()
      .nullable(),
    sort_order: z.number().optional(),
    // Quotes only: the customer decides whether to take it.
    is_optional: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
    custom_fields: customFieldValues("line_item"),
  })
  .superRefine((value, ctx) => {
    const text = isItem(value) ? value.description : value.description.trim();
    // A subtotal without a text says "Subtotal".
    if (!text && value.kind !== "subtotal") {
      ctx.addIssue({
        code: "too_small",
        origin: "string",
        minimum: 1,
        inclusive: true,
        path: ["description"],
        input: value.description,
      });
    }
  });

/** One line of an invoice or quote. Only an item has a quantity and a price. */
export const lineSchema = z.preprocess((value) => {
  if (!value || typeof value !== "object") return value;
  const { kind } = value as { kind?: unknown };
  if (!kind || kind === "item") return value;
  return { description: "", ...value, quantity: 0, unit_price: 0 };
}, line);
