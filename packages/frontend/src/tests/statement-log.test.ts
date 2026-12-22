import { describe, expect, test } from "bun:test";
import { type SentStatement, unsentStatement } from "../lib/statement-log";

const row = (
  id: string,
  status: SentStatement["status"],
  period: [string, string],
  kind: SentStatement["kind"] = "auto",
): SentStatement => ({
  id,
  kind,
  period_from: period[0],
  period_to: period[1],
  sent_to: "books@client.example",
  status,
  attempts: 1,
  error: status === "failed" ? "550 No such user" : null,
  created_at: "2026-12-01 06:00:00",
  sent_at: null,
});

const OCT: [string, string] = ["2026-10-01", "2026-10-31"];
const NOV: [string, string] = ["2026-11-01", "2026-11-30"];
const YEAR: [string, string] = ["2026-01-01", "2026-12-22"];

describe("unsentStatement", () => {
  test("is the latest failed one", () => {
    expect(unsentStatement([])).toBeUndefined();
    expect(unsentStatement([row("a", "sent", NOV)])).toBeUndefined();
    expect(unsentStatement([row("b", "failed", NOV), row("a", "sent", OCT)])?.id).toBe("b");
    // Another period sent by hand does not stand in for it.
    const log = [row("c", "sent", YEAR, "manual"), row("b", "failed", NOV)];
    expect(unsentStatement(log)?.id).toBe("b");
  });

  test("is nothing once the period was sent by hand or the next one went out", () => {
    expect(
      unsentStatement([row("b", "sent", NOV, "manual"), row("a", "failed", NOV)]),
    ).toBeUndefined();
    expect(unsentStatement([row("b", "sent", NOV), row("a", "failed", OCT)])).toBeUndefined();
  });
});
