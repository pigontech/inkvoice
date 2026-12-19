// A hosting deployment can register a fallback sender for workspaces without
// an SMTP server. It is used only when no SMTP configuration resolves, it
// receives the message unchanged, and a null answer leaves the send reporting
// that SMTP is not configured, as it does without a fallback.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import {
  isEmailConfigured,
  type MailDelivery,
  type OutgoingEmail,
  type SendEmailResult,
  sendEmail,
  setFallbackMailSender,
  setMailDeliveryListener,
  setTenantSmtpResolver,
} from "../services/email.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-email-fallback-sender.db";
const previousSmtpHost = process.env.SMTP_HOST;

beforeAll(() => {
  delete process.env.SMTP_HOST;
  process.env.DATABASE_PATH = TEST_DB;
  resetEnvCache();
  initDatabase();
  runMigrations();
});

afterAll(() => {
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
});

afterEach(() => {
  setFallbackMailSender(null);
  setTenantSmtpResolver(null);
  setMailDeliveryListener(null);
});

function fallback(available: boolean, answer: SendEmailResult | null) {
  const received: OutgoingEmail[] = [];
  setFallbackMailSender({
    isAvailable: async () => available,
    send: async (message) => {
      received.push(message);
      return answer;
    },
  });
  return received;
}

const message: OutgoingEmail = {
  to: "client@example.com",
  subject: "Invoice INV-1",
  html: "<p>Hello</p>",
  text: "Hello",
  from: "billing@example.com",
  replyTo: "owner@example.com",
  attachments: [
    { filename: "INV-1.xml", content: Buffer.from("<x/>"), contentType: "application/xml" },
  ],
};

describe("fallback mail sender", () => {
  test("without SMTP or a fallback, email is not configured", async () => {
    expect(await isEmailConfigured()).toBe(false);
    expect(await sendEmail(message)).toEqual({ success: false, error: "SMTP is not configured" });
  });

  test("email counts as configured when the fallback is available", async () => {
    fallback(true, { success: true });
    expect(await isEmailConfigured()).toBe(true);
    fallback(false, { success: true });
    expect(await isEmailConfigured()).toBe(false);
  });

  test("the fallback receives the message unchanged and its answer is returned", async () => {
    const received = fallback(true, { success: true });
    expect(await sendEmail(message)).toEqual({ success: true });
    expect(received).toEqual([message]);

    fallback(true, { success: false, error: "Monthly limit reached" });
    expect(await sendEmail(message)).toEqual({ success: false, error: "Monthly limit reached" });
  });

  test("a fallback that cannot take the message leaves SMTP not configured", async () => {
    fallback(true, null);
    expect(await sendEmail(message)).toEqual({ success: false, error: "SMTP is not configured" });
  });

  test("a workspace with its own SMTP server never reaches the fallback", async () => {
    const received = fallback(true, { success: true });
    // Nothing listens on port 1, so the SMTP attempt fails fast.
    setTenantSmtpResolver(async () => ({ host: "127.0.0.1", port: 1, secure: false }));
    const result = await sendEmail(message);
    expect(result.success).toBe(false);
    expect(received).toEqual([]);
  });
});

describe("delivery listener", () => {
  function listen(): MailDelivery[] {
    const heard: MailDelivery[] = [];
    setMailDeliveryListener((delivery) => heard.push(delivery));
    return heard;
  }

  test("hears each email the fallback took, sent or refused", async () => {
    const heard = listen();
    fallback(true, { success: true });
    await sendEmail(message);
    fallback(true, { success: false, error: "Monthly limit reached" });
    await sendEmail(message);
    expect(heard.map((d) => [d.via, d.result])).toEqual([
      ["fallback", { success: true }],
      ["fallback", { success: false, error: "Monthly limit reached" }],
    ]);
    expect(heard[0].message).toEqual(message);
  });

  test("hears nothing when no sender could take the email", async () => {
    const heard = listen();
    fallback(true, null);
    await sendEmail(message);
    expect(heard).toEqual([]);
  });

  test("hears a mail server's failure", async () => {
    const heard = listen();
    setTenantSmtpResolver(async () => ({ host: "127.0.0.1", port: 1, secure: false }));
    await sendEmail(message);
    expect(heard).toHaveLength(1);
    expect(heard[0].via).toBe("smtp");
    expect(heard[0].result.success).toBe(false);
  });

  test("a listener that throws never fails the send", async () => {
    setMailDeliveryListener(() => {
      throw new Error("log is down");
    });
    fallback(true, { success: true });
    expect(await sendEmail(message)).toEqual({ success: true });
  });
});
