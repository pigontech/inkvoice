import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OWN_REASONS, sendError } from "../lib/send-error";

const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key} ${Object.values(params).join(" ")}` : key;

test("the server's own reasons are translated, the mail server's words stay", () => {
  expect(sendError("No recipient email address", t)).toBe("send_error.no_recipient");
  expect(sendError("Email is not configured", t)).toBe("send_error.not_configured");
  expect(sendError("The mail server refused ada@client.example", t)).toBe(
    "send_error.refused ada@client.example",
  );
  expect(sendError("550 No such user", t)).toBe("550 No such user");
});

test("the server still gives them in these words", () => {
  const services = join(import.meta.dir, "../../../backend/src/services");
  const source = ["email", "invoice-message", "payment-confirmation", "statement-send"]
    .map((name) => readFileSync(join(services, `${name}.service.ts`), "utf-8"))
    .join("\n");
  for (const reason of [...Object.keys(OWN_REASONS), "The mail server refused "]) {
    expect(source).toContain(reason);
  }
});
