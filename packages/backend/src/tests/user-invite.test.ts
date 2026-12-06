import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetRateLimitsForTesting } from "../middleware/rate-limiter";
import { userInviteEmail } from "../services/email-templates";
import { setSystemMailSender } from "../services/system-mail";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-user-invite.db";
let app: Hono;
let token: string;

const sentMail: Array<{ to: string; template: string; vars: Record<string, string> }> = [];

const fromAddress = (address: string) => ({ requestIP: () => ({ address }) });

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass1234";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.PUBLIC_BASE_URL = "https://invoices.example.com";
  resetEnvCache();
  resetRateLimitsForTesting();

  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass1234" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  setSystemMailSender(null);
  delete process.env.PUBLIC_BASE_URL;
  closeDatabase();
  for (const ext of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${ext}`);
    } catch {}
  }
});

beforeEach(() => {
  sentMail.length = 0;
  setSystemMailSender(async (input) => {
    sentMail.push({ to: input.to, template: input.template, vars: input.vars });
    return { success: true };
  });
});

function call(path: string, method: string, body?: unknown) {
  return app.request(
    `/api/v1${path}`,
    {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    fromAddress("10.3.0.1"),
  );
}

function login(username: string, password: string) {
  return app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

describe("inviting a user", () => {
  test("the invited user chooses a password from the emailed link", async () => {
    const res = await call("/users", "POST", {
      username: "ines",
      email: "ines@test.example",
      role: "Viewer",
      invite: true,
    });
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as {
      data: { id: string; invited: number; invite_sent: boolean };
    };
    expect(data.invite_sent).toBe(true);
    expect(data.invited).toBe(1);

    expect(sentMail).toHaveLength(1);
    expect(sentMail[0].to).toBe("ines@test.example");
    expect(sentMail[0].template).toBe("workspace-invite");
    expect(sentMail[0].vars.username).toBe("ines");
    expect(sentMail[0].vars.url).toMatch(
      /^https:\/\/invoices\.example\.com\/reset-password\?token=[a-f0-9]{64}&invite=1$/,
    );

    // No password works before one is chosen.
    expect((await login("ines", "")).status).not.toBe(200);
    expect((await login("ines", "!invited-")).status).toBe(401);

    // The link works for a week.
    const row = getDb()
      .query("SELECT expires_at FROM password_reset_tokens WHERE user_id = ?")
      .get(data.id) as { expires_at: string };
    const days = (new Date(row.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);

    const linkToken = (sentMail[0].vars.url.match(/token=([a-f0-9]+)/) ?? [])[1];
    const set = await app.request(
      "/api/v1/auth/reset-password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: linkToken, password: "inespassword12" }),
      },
      fromAddress("10.3.0.2"),
    );
    expect(set.status).toBe(200);
    expect((await login("ines", "inespassword12")).status).toBe(200);

    const after = (await (await call(`/users/${data.id}`, "GET")).json()) as {
      data: { invited: number };
    };
    expect(after.data.invited).toBe(0);
    // A user who chose a password gets no invite.
    expect((await call(`/users/${data.id}/invite`, "POST")).status).toBe(409);
  });

  test("an invite can be sent again", async () => {
    const res = await call("/users", "POST", {
      username: "otto",
      email: "otto@test.example",
      invite: true,
    });
    const { data } = (await res.json()) as { data: { id: string } };
    const again = await call(`/users/${data.id}/invite`, "POST");
    expect(again.status).toBe(200);
    expect(sentMail).toHaveLength(2);
    expect(sentMail[1].vars.url).not.toBe(sentMail[0].vars.url);
  });

  test("an invite needs an email address, a password does not", async () => {
    expect((await call("/users", "POST", { username: "noemail", invite: true })).status).toBe(400);
    expect((await call("/users", "POST", { username: "nopass" })).status).toBe(400);
    expect(
      (await call("/users", "POST", { username: "withpass", password: "longenough123" })).status,
    ).toBe(201);
  });

  test("no invite where email is not set up", async () => {
    setSystemMailSender(null);
    const res = await call("/users", "POST", {
      username: "nomail",
      email: "nomail@test.example",
      invite: true,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVITE_UNAVAILABLE");
    const user = getDb().query("SELECT id FROM users WHERE username = 'nomail'").get();
    expect(user).toBeNull();
  });
});

test("the built-in invitation escapes what it shows", () => {
  const mail = userInviteEmail({
    inviter: "<b>Ann</b>",
    company: "Acme & Co",
    username: "ines",
    url: "https://invoices.example.com/reset-password?token=abc&invite=1",
  });
  expect(mail.html).toContain("&lt;b&gt;Ann&lt;/b&gt;");
  expect(mail.html).toContain("Acme &amp; Co");
  expect(mail.text).toContain("Your username is ines.");
  expect(mail.subject).toBe("<b>Ann</b> invited you to Acme & Co on Inkvoice");
});
