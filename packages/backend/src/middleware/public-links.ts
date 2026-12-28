import type { Context } from "hono";
import type { Resource } from "../types/user";
import { scopeAllows } from "./api-token-scope";
import { hasPermission, isReadOnlyUser } from "./auth";

// A public link needs no sign-in, so whoever has it acts as the customer: they
// accept or reject a quote, and in the portal they write messages too. A link
// is therefore only shown to somebody who may do the same in their own name.
// An invoice's link only shows the invoice and takes a payment, so it goes to
// everybody who may read invoices.

/** Also false for a read-only role with a leftover grant of its own. */
function mayUpdate(c: Context, resource: Resource): boolean {
  const user = c.get("user");
  return !!user && hasPermission(user, resource, "update") && !isReadOnlyUser(user.sub);
}

/** Whether the request may be told a quote's link, in a field or as a QR code. */
export function mayHaveQuoteLink(c: Context): boolean {
  return mayUpdate(c, "invoices") && scopeAllows(c, "quotes", "write");
}

/** Whether the request may be told the link of a customer's portal. */
export function mayHavePortalLink(c: Context): boolean {
  return (
    mayUpdate(c, "customers") &&
    mayUpdate(c, "invoices") &&
    scopeAllows(c, "customers", "write") &&
    scopeAllows(c, "invoices", "write") &&
    scopeAllows(c, "quotes", "write")
  );
}
