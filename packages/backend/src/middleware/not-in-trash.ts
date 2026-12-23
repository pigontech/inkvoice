import type { Context, Next } from "hono";
import { getDb } from "../database/connection";
import { HttpError } from "../utils/http-error";

type Documents = "invoices" | "quotes";

const IN_TRASH = {
  invoices: "This invoice is in the trash. Restore it first.",
  quotes: "This quote is in the trash and can't be changed.",
};

export function refuseInTrash(table: Documents, id: string | undefined): void {
  const trashed = getDb()
    .query(`SELECT 1 FROM ${table} WHERE id = ? AND deleted_at IS NOT NULL`)
    .get(id ?? "");
  if (trashed) throw new HttpError(409, IN_TRASH[table], undefined, "IN_TRASH");
}

/**
 * For all routes under /:id. A document in the trash can only be read, restored
 * and deleted for good, so every other request that changes something is refused
 * here, also one that a later route adds.
 */
export function notInTrash(table: Documents) {
  return async (c: Context, next: Next) => {
    const id = c.req.param("id");
    const action = c.req.path.split(`/${id}`)[1];
    const allowed =
      ["GET", "HEAD"].includes(c.req.method) ||
      (c.req.method === "DELETE" && action === "") || // it says that it is there already
      action === "/restore" ||
      action === "/permanent";
    if (!allowed) refuseInTrash(table, id);
    await next();
  };
}
