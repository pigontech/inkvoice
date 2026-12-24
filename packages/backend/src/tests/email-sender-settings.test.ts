// Settings > Email has a From name and a Reply-To address. Both go on every
// email a mail server sends, unless the send itself says otherwise. Without a
// From name, the company's stands in for it.

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { type ResolvedSmtp, sendEmail, setTenantSmtpResolver } from "../services/email.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-email-sender-settings.db";
let server: Server;
let smtp: ResolvedSmtp;
let received = "";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ company_name: "" });
  server = createServer((sock) => {
    let inData = false;
    sock.write("220 test.example ESMTP\r\n");
    sock.on("data", (data) => {
      const text = data.toString("latin1");
      if (inData) {
        received += text;
        if (!received.endsWith("\r\n.\r\n")) return;
        inData = false;
        sock.write("250 OK\r\n");
      } else if (/^DATA/i.test(text)) {
        inData = true;
        received = "";
        sock.write("354 Go ahead\r\n");
      } else if (/^QUIT/i.test(text)) {
        sock.end("221 bye\r\n");
      } else {
        sock.write("250 OK\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  smtp = { host: "127.0.0.1", port, secure: false, fromAddress: "billing@example.com" };
});

afterEach(() => updateSettings({ email_from_name: "", email_reply_to: "", company_name: "" }));

afterAll(() => {
  setTenantSmtpResolver(null);
  server.close();
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

/** The From and Reply-To headers of an email sent now. */
async function headersOf(
  message: { from?: string; replyTo?: string } = {},
  server: Partial<ResolvedSmtp> = {},
) {
  setTenantSmtpResolver(async () => ({ ...smtp, ...server }));
  const email = {
    to: "ann@acme.test",
    subject: "Invoice",
    html: "<p>Invoice</p>",
    text: "Invoice",
  };
  expect(await sendEmail({ ...email, ...message })).toEqual({ success: true });
  const header = (name: string) =>
    received.match(new RegExp(`^${name}: (.*(?:\r\n[ \t].*)*)`, "im"))?.[1] ?? null;
  return { from: header("From"), replyTo: header("Reply-To") };
}

test("without the settings an email carries the bare address and no Reply-To", async () => {
  expect(await headersOf()).toEqual({ from: "billing@example.com", replyTo: null });
});

test("while the From name is empty, the email comes from the company", async () => {
  updateSettings({ company_name: "Acme GmbH" });
  expect((await headersOf()).from).toBe("Acme GmbH <billing@example.com>");
  const full = { fromAddress: "Billing <billing@example.com>" };
  expect((await headersOf({}, full)).from).toBe("Billing <billing@example.com>");
  updateSettings({ email_from_name: "Acme Billing" });
  expect((await headersOf()).from).toBe("Acme Billing <billing@example.com>");
  // The name of an install nobody has set up yet.
  updateSettings({ email_from_name: "", company_name: "My Company" });
  expect((await headersOf()).from).toBe("billing@example.com");
});

test("the From name and Reply-To settings go on the email", async () => {
  updateSettings({ email_from_name: "My Company", email_reply_to: "reply@example.com" });
  expect(await headersOf()).toEqual({
    from: "My Company <billing@example.com>",
    replyTo: "reply@example.com",
  });
});

test("a name with special characters is encoded, one with quotes cannot break the header", async () => {
  updateSettings({ email_from_name: "Müller & Söhne" });
  expect((await headersOf()).from).toBe(
    "=?UTF-8?Q?M=C3=BCller_=26_S=C3=B6hne?= <billing@example.com>",
  );
  updateSettings({ email_from_name: 'Ada "Billing" <x@evil.test>' });
  expect((await headersOf()).from).toBe('"Ada \\"Billing\\" <x@evil.test>" <billing@example.com>');
});

test("what the send or the mail server setup says wins", async () => {
  updateSettings({ email_from_name: "My Company", email_reply_to: "reply@example.com" });
  expect(await headersOf({ from: "ada@example.com", replyTo: "ada@example.com" })).toEqual({
    from: "My Company <ada@example.com>",
    replyTo: "ada@example.com",
  });
  expect((await headersOf({ from: "Ada <ada@example.com>" })).from).toBe("Ada <ada@example.com>");
  const full = { fromAddress: "Billing <billing@example.com>" };
  expect((await headersOf({}, full)).from).toBe("Billing <billing@example.com>");
  expect((await headersOf({}, { fromName: "Workspace" })).from).toBe(
    "Workspace <billing@example.com>",
  );
});

test("a Reply-To setting that is not an address is left out", async () => {
  updateSettings({ email_reply_to: "not an address" });
  expect((await headersOf()).replyTo).toBeNull();
});

test("the test email is in the language of whoever asks for it", async () => {
  setTenantSmtpResolver(async () => smtp);
  const app = createApp();
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/v1${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const login = await post("/auth/login", { username: "admin", password: "testpass123" });
  const { data } = (await login.json()) as { data: { token: string } };
  for (const [language, subject, text] of [
    ["de", "Test-E-Mail von Inkvoice", "Ihre E-Mail-Einstellungen funktionieren."],
    ["pt", "Test email from Inkvoice", "Your email settings work."],
  ]) {
    const headers = { Authorization: `Bearer ${data.token}`, "Accept-Language": language };
    const res = await post("/settings/test-email", { to: "ann@acme.test" }, headers);
    expect(res.status).toBe(200);
    expect(received).toContain(`Subject: ${subject}\r\n`);
    expect(received).toContain(text);
  }
});
