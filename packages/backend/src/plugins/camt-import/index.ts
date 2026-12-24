// Bank statements plugin: upload a CAMT.053, OFX or CSV file, match its
// bookings against open invoices, record the payments, and keep the rest in a
// list to book by hand. Mounted at /api/v1/plugins/camt-import. Everything
// here needs the core invoices:update permission, the names and texts of a
// bank account included, and from a scoped API token the scope for invoices on
// top of the plugin's own.

import { type Context, Hono } from "hono";
import { z } from "zod";
import { requireApiScope } from "../../middleware/api-token-scope";
import { hasPermission, requirePermission } from "../../middleware/auth";
import type { FollowUpOptions, PaidBy } from "../../services/payment-follow-up.service";
import { currencyCode } from "../../utils/currency-code";
import { HttpError } from "../../utils/http-error";
import { publicOrigin } from "../../utils/public-origin";
import { refuseUploadInDemo } from "../../utils/uploaded-file";
import { registerBackendPlugin } from "../registry";
import { TEXT_ENCODINGS } from "./bank-file";
import { COLUMN_ROLES } from "./csv-statement";
import { bankMigrations } from "./migrations";
import { importFile, lookAtFile } from "./service";
import { MAX_FILE_BYTES, StatementRefused } from "./statement";
import {
  bookTransaction,
  clearOldTexts,
  deleteFile,
  ignoreTransaction,
  linkTransaction,
  listFiles,
  listTransactions,
  searchInvoices,
} from "./transactions";

const routes = new Hono();

const ok = (data: unknown) => ({ success: true as const, data });

routes.use(requirePermission("invoices", "update"));
routes.use((c, next) =>
  requireApiScope("invoices", c.req.method === "GET" ? "read" : "write")(c, next),
);

const signedIn = (c: Context): PaidBy => ({ id: c.get("userId"), name: c.get("user")?.username });

/** Whether customers get a confirmation. Left out, the workspace's setting decides. */
function followUpOf(c: Context, confirm: boolean | undefined): FollowUpOptions {
  if (confirm && !hasPermission(c.get("user"), "invoices", "publish")) {
    throw new HttpError(403, "Forbidden", undefined, "FORBIDDEN");
  }
  return { confirm, origin: publicOrigin(c) || undefined };
}

// ---- Files ---------------------------------------------------------------

/** How a CSV is read. Left out in a preview, a part is recognised. */
const layoutSchema = z
  .object({
    encoding: z.enum(TEXT_ENCODINGS),
    separator: z.string().length(1),
    header: z.boolean(),
    columns: z.record(z.string().regex(/^\d{1,3}$/), z.enum(COLUMN_ROLES)),
    decimal: z.enum([".", ","]),
    date_order: z.enum(["dmy", "mdy"]),
    currency: z.string().refine((code) => currencyCode(code) !== null, "Unknown currency"),
  })
  .partial();

const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const uploadSchema = z.object({
  layout: z
    .string()
    .transform((text, ctx) => {
      try {
        return JSON.parse(text);
      } catch {
        ctx.addIssue({ code: "custom", message: "must be JSON" });
        return z.NEVER;
      }
    })
    .pipe(layoutSchema)
    .optional(),
  outgoing: flag.optional(),
  send_confirmation: flag.optional(),
});

/** The file of a request and what was said about it. */
async function uploadOf(c: Context) {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) {
    throw new HttpError(400, "Upload the statement as the file field");
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new StatementRefused("TOO_LARGE", "The file is too large to be a bank statement");
  }
  const { file: _file, ...fields } = Object.fromEntries(form.entries());
  return { file, bytes: new Uint8Array(await file.arrayBuffer()), ...uploadSchema.parse(fields) };
}

/** Runs what reads a file, and answers with the reason when it is refused. */
async function reading(c: Context, read: () => Promise<unknown>) {
  try {
    return c.json(ok(await read()));
  } catch (err) {
    if (!(err instanceof StatementRefused)) throw err;
    return c.json({ success: false, error: err.message, code: err.code }, 400);
  }
}

// Says what a file is and how it would be read, without taking anything in.
routes.post("/preview", (c) =>
  reading(c, async () => {
    const { bytes, layout } = await uploadOf(c);
    return lookAtFile(bytes, layout);
  }),
);

routes.post("/import", (c) =>
  reading(c, async () => {
    refuseUploadInDemo();
    const { file, bytes, layout, outgoing, send_confirmation } = await uploadOf(c);
    const followUp = followUpOf(c, send_confirmation);
    return importFile(bytes, { name: file.name, layout, outgoing, by: signedIn(c), followUp });
  }),
);

routes.get("/files", (c) => c.json(ok(listFiles())));

routes.delete("/files/:id", (c) => {
  deleteFile(c.req.param("id"));
  return c.json({ success: true });
});

// ---- Bookings ------------------------------------------------------------

const filterSchema = z.object({
  state: z.enum(["open", "booked", "ignored"]).optional(),
  direction: z.enum(["in", "out"]).optional(),
  file_id: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

routes.get("/transactions", (c) => c.json(ok(listTransactions(filterSchema.parse(c.req.query())))));

// The invoices a booking can go on: open, and in its currency.
routes.get("/invoices", (c) => {
  const { currency, search = "" } = c.req.query();
  return c.json(ok(searchInvoices(currency ?? "", search)));
});

const bookSchema = z.object({
  allocations: z
    .array(z.object({ invoice_id: z.string().min(1), amount: z.number().positive() }))
    .min(1)
    .max(200),
  send_confirmation: z.boolean().optional(),
});

routes.post("/transactions/:id/book", async (c) => {
  const { allocations, send_confirmation } = bookSchema.parse(await c.req.json());
  const followUp = followUpOf(c, send_confirmation);
  const payments = bookTransaction(c.req.param("id"), allocations, signedIn(c), followUp);
  return c.json(ok({ payments }), 201);
});

const linkSchema = z.union([
  z.strictObject({ payment_id: z.string().min(1) }),
  z.strictObject({ expense_id: z.string().min(1) }),
]);

// The booking is a payment or an expense that somebody entered by hand.
routes.post("/transactions/:id/link", async (c) => {
  linkTransaction(c.req.param("id"), linkSchema.parse(await c.req.json()));
  return c.json({ success: true });
});

routes.post("/transactions/:id/ignore", (c) => {
  ignoreTransaction(c.req.param("id"), true);
  return c.json({ success: true });
});

routes.post("/transactions/:id/reopen", (c) => {
  ignoreTransaction(c.req.param("id"), false);
  return c.json({ success: true });
});

registerBackendPlugin({
  id: "camt-import",
  version: "2.0.0",
  routes,
  migrations: bankMigrations,
  cleanUp: clearOldTexts,
  defaultEnabled: false,
});
