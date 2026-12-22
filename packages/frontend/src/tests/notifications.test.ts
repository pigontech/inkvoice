import { describe, expect, test } from "bun:test";
import { isUnread, NOTIFICATION_ACTIONS, NOTIFICATION_QUERY } from "../lib/notifications";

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
});
