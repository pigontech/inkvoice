import { createHmac, timingSafeEqual } from "node:crypto";
import { getDb } from "../database/connection";
import type { QuoteKind } from "../types/quote";

// The customer portal opens by a link with a token, as long as the business has
// it switched on and the link has not expired.
//
// What the portal lists can be opened there also when it has no public link of
// its own. Such a portal link is made up from the portal's token and stored
// nowhere: the business still sees the document as not published, a public link
// it has taken back stays dead, and once the portal's link stops working, so do
// these.

/** SQL for a portal token `t` whose link still works, of a customer `c`. */
const WORKING = `c.portal_enabled = 1
  AND (t.expires_at IS NULL OR t.expires_at > datetime('now'))`;

export interface PortalCustomer {
  id: string;
  name: string;
  email: string | null;
  language: string | null;
  /** The token of the portal's link. */
  token: string;
}

/** The customer a portal link belongs to, or null when it doesn't work. */
export function portalCustomer(token: string): PortalCustomer | null {
  return getDb()
    .query(
      `SELECT c.id, c.name, c.email, NULLIF(c.language, '') AS language, t.token
       FROM portal_tokens t JOIN customers c ON c.id = t.customer_id
       WHERE t.token = ? AND ${WORKING}`,
    )
    .get(token) as PortalCustomer | null;
}

type PortalDocument = "invoice" | "quote";

const sign = (portalToken: string, kind: PortalDocument, id: string) =>
  createHmac("sha256", portalToken).update(`${kind}:${id}`).digest("base64url");

/** What stands for a share token in the link to a document that has no public link. */
export function portalLink(customer: PortalCustomer, kind: PortalDocument, id: string): string {
  return `${id}.${sign(customer.token, kind, id)}`;
}

/** The id of the document a portal link opens, or null when it is none or no longer works. */
export function openedByPortalLink(kind: PortalDocument, link: string): string | null {
  const [id, signature] = link.split(".");
  if (!id || !signature) return null;
  const owner = getDb()
    .query(
      `SELECT t.token FROM ${kind === "invoice" ? "invoices" : "quotes"} d
       JOIN customers c ON c.id = d.customer_id
       JOIN portal_tokens t ON t.customer_id = c.id
       WHERE d.id = ? AND d.deleted_at IS NULL AND ${WORKING}`,
    )
    .get(id) as { token: string } | null;
  if (!owner) return null;
  const expected = Buffer.from(sign(owner.token, kind, id));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

export interface PortalQuote {
  id: string;
  kind: QuoteKind;
  quote_number: string;
  status: string;
  total: number;
  currency: string;
  issue_date: string;
  valid_until: string | null;
  /** What opens the quote's public page. */
  share_token: string;
}

/**
 * The quotes and pro forma invoices a customer got, the newest first. A draft whose date ran out is
 * expired too, but it never went out.
 */
export function portalQuotes(customer: PortalCustomer): PortalQuote[] {
  const rows = getDb()
    .query(
      `SELECT id, kind, quote_number, status, total, currency, issue_date, valid_until,
              is_published, share_token
       FROM quotes
       WHERE customer_id = ? AND deleted_at IS NULL AND status != 'draft'
         AND (status != 'expired' OR sent_at IS NOT NULL)
       ORDER BY issue_date DESC, quote_number DESC`,
    )
    .all(customer.id) as (Omit<PortalQuote, "share_token"> & {
    is_published: number;
    share_token: string | null;
  })[];
  return rows.map(({ is_published, share_token, ...quote }) => ({
    ...quote,
    share_token: (is_published && share_token) || portalLink(customer, "quote", quote.id),
  }));
}
