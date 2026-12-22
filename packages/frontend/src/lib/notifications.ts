import { serverTime } from "@/lib/date";

/**
 * The activity actions the bell shows. Everything else (logins, deletes, edits,
 * statements sent) goes only to the activity log, so the bell isn't flooded
 * with routine bookkeeping.
 */
export const NOTIFICATION_ACTIONS = [
  "paid",
  "voided",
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

/** Whether an entry is newer than the last look at the bell, an ISO timestamp. */
export function isUnread(createdAt: string, lastReadAt: string): boolean {
  return serverTime(createdAt) > serverTime(lastReadAt);
}
