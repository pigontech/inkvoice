import { serverTime } from "@/lib/date";
import { MESSAGES_HASH } from "@/lib/invoice-messages";

/**
 * The activity actions the bell shows. Everything else (logins, deletes, edits,
 * statements sent) goes only to the activity log, so the bell isn't flooded
 * with routine bookkeeping.
 */
export const NOTIFICATION_ACTIONS = [
  "paid",
  "accepted",
  "rejected",
  "completed",
  "viewed",
  "portal_comment",
  "create_credit_note",
  "update_permissions",
];

/** Asks the server for the bell's own entries, so that others can't push one out. */
export const NOTIFICATION_QUERY = {
  page: "1",
  limit: "12",
  action: NOTIFICATION_ACTIONS.join(","),
};

interface Entry {
  action: string;
  resource_type: string;
  resource_id: string | null;
}

/** The text for an entry: what happened, and to which kind of record. A message's needs `name`. */
export function notificationLabel({ action, resource_type }: Entry): string {
  return resource_type === "quote"
    ? `notifications.quote_${action}`
    : `notifications.action_${action}`;
}

/** The page an entry opens, or null when it has none. */
export function notificationPath({ action, resource_type, resource_id }: Entry): string | null {
  if (!resource_id) return null;
  if (resource_type === "invoice") {
    return `/invoices/${resource_id}${action === "portal_comment" ? MESSAGES_HASH : ""}`;
  }
  if (resource_type === "quote") return `/quotes/${resource_id}`;
  return resource_type === "user" ? "/users" : null;
}

/** Whether an entry is newer than the last look at the bell, an ISO timestamp. */
export function isUnread(createdAt: string, lastReadAt: string): boolean {
  return serverTime(createdAt) > serverTime(lastReadAt);
}
