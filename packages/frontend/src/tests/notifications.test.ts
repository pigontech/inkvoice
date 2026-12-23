import { describe, expect, test } from "bun:test";
import { createT } from "../i18n";
import {
  isUnread,
  NOTIFICATION_ACTIONS,
  NOTIFICATION_QUERY,
  notificationLabel,
  notificationPath,
} from "../lib/notifications";

describe("the bell", () => {
  test("an entry from later the same day is unread", () => {
    const lastRead = "2026-12-22T10:00:00.000Z";
    // The server writes UTC without a zone and with a space, which sorts before "T".
    expect(isUnread("2026-12-22 10:25:43", lastRead)).toBe(true);
    expect(isUnread("2026-12-22 09:59:59", lastRead)).toBe(false);
    expect(isUnread("2026-12-23 00:00:01", lastRead)).toBe(true);
    expect(isUnread("2026-12-22 10:25:43", "1970-01-01T00:00:00Z")).toBe(true);
  });

  test("asks only for the entries it shows", () => {
    expect(NOTIFICATION_QUERY.action.split(",")).toEqual(NOTIFICATION_ACTIONS);
    expect(NOTIFICATION_ACTIONS).toContain("paid");
    expect(NOTIFICATION_ACTIONS).not.toContain("statement_sent");
  });

  test("an answered quote has its own words and opens the quote", () => {
    const entry = { action: "accepted", resource_type: "quote", resource_id: "q1" };
    expect(notificationLabel(entry)).toBe("notifications.quote_accepted");
    expect(notificationPath(entry)).toBe("/quotes/q1");
    const paid = { action: "paid", resource_type: "invoice", resource_id: "i1" };
    expect(notificationLabel(paid)).toBe("notifications.action_paid");
    expect(notificationPath(paid)).toBe("/invoices/i1");
    expect(notificationPath({ ...paid, resource_id: null })).toBeNull();
  });

  test("a customer's message names them and opens the messages of the invoice", () => {
    const entry = { action: "portal_comment", resource_type: "invoice", resource_id: "i1" };
    expect(notificationPath(entry)).toBe("/invoices/i1#messages");
    for (const lang of ["en", "tr", "es", "de", "fr"] as const) {
      expect(createT(lang)(notificationLabel(entry), { name: "Ada" })).toContain("Ada");
    }
  });
});
