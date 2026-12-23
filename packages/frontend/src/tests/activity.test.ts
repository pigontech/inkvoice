import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createT, type Language } from "../i18n";
import {
  type ActivityEntry,
  activityActor,
  activityDetail,
  activityKind,
  activityLabel,
  activityTime,
} from "../lib/activity";
import { setDisplayFormats } from "../lib/utils";

const LANGUAGES: Language[] = ["en", "tr", "es", "de", "fr"];
const plural = (key: string, count: number) => `${key}:${count}`;

function entry(over: Partial<ActivityEntry> & { meta?: Record<string, unknown> }): ActivityEntry {
  const { meta, ...rest } = over;
  return {
    id: "e1",
    user_id: "u1",
    user_name: "maria",
    action: "sent",
    resource_type: "invoice",
    resource_id: "0123456789abcdef",
    metadata: meta ? JSON.stringify(meta) : null,
    created_at: "2026-12-22 10:05:00",
    ...rest,
  };
}

/** The `resource_action` pairs that the server's logActivity calls name in their own text. */
function loggedPairs(): string[] {
  const root = join(import.meta.dir, "../../../backend/src");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".ts") && !f.startsWith("tests"),
  );
  const pairs = new Set<string>();
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    for (const call of source.split("logActivity({").slice(1)) {
      const resource = /resource_type: "(\w+)"/.exec(call)?.[1];
      const value = /^\s*action: ([^\n]+)/m.exec(call)?.[1] ?? "";
      for (const [, action] of value.matchAll(/"(\w+)"/g)) {
        if (action !== "delivered") pairs.add(`${resource}_${action}`);
      }
    }
  }
  return [...pairs];
}

// Actions the server passes on in a variable.
const PASSED_ON = [
  ...[
    "created",
    "updated",
    "deleted",
    "published",
    "sent",
    "converted",
    "accepted",
    "rejected",
  ].map((a) => `quote_${a}`),
  ...["file_added", "file_changed", "file_removed"].map((a) => `invoice_${a}`),
  ...["written_off", "write_off_undone", "refund_undone"].map((a) => `invoice_${a}`),
  ...["disputed", "dispute_note_changed", "dispute_removed"].map((a) => `invoice_${a}`),
];

describe("the activity log", () => {
  afterEach(() => setDisplayFormats(null));

  test("has a text in every language for everything the server logs", () => {
    const pairs = [...loggedPairs(), ...PASSED_ON];
    expect(pairs).toContain("invoice_exchange_rate_changed");
    expect(pairs).toContain("invoice_transmission_rejected");
    expect(pairs.length).toBeGreaterThan(50);
    for (const language of LANGUAGES) {
      const t = createT(language);
      const missing = pairs.filter((p) => t(`activity.log.${p}`) === `activity.log.${p}`);
      expect({ language, missing }).toEqual({ language, missing: [] });
    }
  });

  test("names an unknown action from its code", () => {
    const t = createT("de");
    expect(activityLabel({ action: "put_on_hold", resource_type: "invoice" }, t)).toBe(
      "Rechnung: Put on hold",
    );
    expect(activityKind("time_entry", t)).toBe("Time entry");
  });

  test("translates Client and System only where no user did it", () => {
    const t = createT("tr");
    expect(activityActor({ user_id: null, user_name: "Client" }, t)).toBe("Müşteri");
    expect(activityActor({ user_id: null, user_name: "System" }, t)).toBe("Sistem");
    expect(activityActor({ user_id: null, user_name: null }, t)).toBe("Sistem");
    expect(activityActor({ user_id: null, user_name: "Lindental AG" }, t)).toBe("Lindental AG");
    expect(activityActor({ user_id: "u1", user_name: "Client" }, t)).toBe("Client");
  });

  test("says which record it is about and what changed", () => {
    const detail = (over: Parameters<typeof entry>[0]) => activityDetail(entry(over), plural);
    expect(detail({ meta: { invoice_number: "INV-1" } })).toBe("INV-1");
    expect(detail({ meta: { invoice_number: "INV-1", file: "plan.pdf" } })).toBe(
      "INV-1 · plan.pdf",
    );
    const rates = { currency: "USD", from: 1, to: 0.92 };
    expect(detail({ meta: { invoice_number: "INV-1", ...rates } })).toBe("INV-1 · USD 1 → 0.92");
    expect(detail({ resource_id: null, meta: { currency: "USD", to: 0.92, count: 3 } })).toBe(
      "USD 0.92 · invoices.invoice_count:3",
    );
    expect(detail({ meta: { invoice_number: "INV-1", amount: 40, currency: "EUR" } })).toBe(
      "INV-1 · €40.00",
    );
    expect(detail({ resource_id: null, meta: { created: 12 } })).toBe("invoices.invoice_count:12");
    expect(detail({})).toBe("01234567");
    expect(detail({ resource_type: "user" })).toBe("");
    expect(detail({ metadata: "not json" })).toBe("01234567");
  });

  test("shows the server's UTC time on the user's clock, in the workspace's date format", () => {
    setDisplayFormats({ date_format: "DD.MM.YYYY" });
    const at = new Date("2026-12-22T10:05:00Z");
    const day = String(at.getDate()).padStart(2, "0");
    const time = at.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    expect(activityTime("2026-12-22 10:05:00")).toBe(`${day}.12.2026 ${time}`);
  });
});
