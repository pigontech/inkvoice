// The payment confirmation after auto-bill took the money. When the customer
// never got the invoice by email, the confirmation brings it, with the files
// the invoice email carries. With Auto-send on it goes out for a charge that
// succeeds at once even with the setting off, because nothing else would.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { attemptAutoBill } from "../services/auto-bill.service";
import { createCustomer } from "../services/customer.service";
import { saveMethod } from "../services/customer-payment-method.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { createInvoice, getInvoice } from "../services/invoice.service";
import { addAttachment } from "../services/invoice-attachment.service";
import { createRecurring, generateInvoice } from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import {
  processStripeEvent,
  setStripeClientResolver,
  setStripeConfiguredChecker,
} from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { toIsoDate } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-auto-bill-confirmation.db";
const previousSmtpHost = process.env.SMTP_HOST;
const FAKE_PDF = new TextEncoder().encode("%PDF-1.7\n% fake invoice\n%%EOF\n");
let app: Hono;
let token: string;
let renderer: ReturnType<typeof Bun.serve>;
let sent: OutgoingEmail[] = [];
let emailAvailable = true;
let intents = 0;

beforeAll(async () => {
  renderer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(FAKE_PDF, { headers: { "Content-Type": "application/pdf" } }),
  });
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "autobillconfirmpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  token = await signToken({ sub: admin.id, username: "admin", is_admin: true });
  setStripeConfiguredChecker(() => true);
  setFallbackMailSender({
    isAvailable: async () => emailAvailable,
    send: async (message) => {
      sent.push(message);
      return { success: true };
    },
  });
});

function useRenderer(on: boolean) {
  if (on) process.env.PDF_RENDERER_URL = `http://127.0.0.1:${renderer.port}`;
  else delete process.env.PDF_RENDERER_URL;
  resetEnvCache();
}

beforeEach(() => {
  sent = [];
  emailAvailable = true;
  useRenderer(true);
  updateSettings({
    stripe_enabled: "true",
    payment_confirmation_enabled: "false",
    einvoice_enabled: "false",
  });
});

afterEach(async () => {
  await backgroundDone();
  setStripeClientResolver(null);
});

afterAll(() => {
  renderer.stop(true);
  setFallbackMailSender(null);
  setStripeConfiguredChecker(null);
  delete process.env.PDF_RENDERER_URL;
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  if (previousSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = previousSmtpHost;
  resetEnvCache();
});

/** Stripe answers the next charge with this status, or declines it for now. */
function charge(status: "succeeded" | "processing" | "declined"): string {
  const id = `pi_abc_${++intents}`;
  setStripeClientResolver(
    async () =>
      ({
        paymentIntents: {
          create: async () => {
            if (status !== "declined") return { id, status };
            throw Object.assign(new Error("Not now"), { code: "insufficient_funds" });
          },
        },
      }) as any,
  );
  return id;
}

/** Runs a profile with Auto-bill, and Auto-send or not, and returns its new invoice's id. */
async function generate(autoSend: boolean, methodType = "card", files: string[] = []) {
  const customer = createCustomer({ name: "Ada Ltd", email: "ada@client.example" });
  saveMethod({
    customerId: customer.id,
    gatewayCustomerId: "cus_1",
    gatewayMethodId: `pm_${customer.id}`,
    methodType,
    last4: "4242",
  });
  const template = createInvoice({
    customer_id: customer.id,
    issue_date: "2026-11-01",
    currency: "EUR",
    items: [{ description: "Retainer", quantity: 1, unit_price: 400 }],
  });
  for (const name of files) {
    addAttachment(template.id, { name, bytes: FAKE_PDF }, { forCustomer: !name.includes("own") });
  }
  const profile = createRecurring({
    customer_id: customer.id,
    template_invoice_id: template.id,
    frequency: "monthly",
    next_run_date: toIsoDate(new Date()),
    auto_send: autoSend,
    auto_bill: true,
  });
  const id = (await generateInvoice(profile.id))!;
  await backgroundDone();
  return { id, recurringId: profile.id };
}

async function settle(invoiceId: string, intent: string) {
  await processStripeEvent({
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: intent,
        amount: 40000,
        amount_received: 40000,
        currency: "eur",
        metadata: { invoice_id: invoiceId, auto_bill: "1" },
      },
    },
  } as any);
  await backgroundDone();
}

const isConfirmation = (email: OutgoingEmail) => email.subject.startsWith("We received");
/** What each email was, and the files on it. */
const mails = () =>
  sent.map((email) => [
    isConfirmation(email) ? "confirmation" : "invoice",
    (email.attachments ?? []).map((a) => a.contentType),
  ]);
const PDF = ["application/pdf"];

for (const setting of ["true", "false"]) {
  const on = setting === "true";

  describe(`confirmations by themselves: ${on ? "on" : "off"}`, () => {
    beforeEach(() => updateSettings({ payment_confirmation_enabled: setting }));

    test("Auto-send, charged at once: one email, with the invoice", async () => {
      charge("succeeded");
      const { id } = await generate(true);
      expect(getInvoice(id)!.status).toBe("paid");
      expect(mails()).toEqual([["confirmation", PDF]]);
      expect(sent[0].text).toContain("The invoice is attached.");
      expect(sent[0].html).toContain("The invoice is attached.");
    });

    test("Auto-send, charged on the second try: the invoice went out before", async () => {
      charge("declined");
      const { id, recurringId } = await generate(true);
      expect(mails()).toEqual([["invoice", PDF]]);
      charge("succeeded");
      await attemptAutoBill(id, { recurringId, attemptNo: 2 });
      await backgroundDone();
      expect(getInvoice(id)!.status).toBe("paid");
      expect(mails().slice(1)).toEqual(on ? [["confirmation", []]] : []);
      if (on) expect(sent[1].text).not.toContain("attached");
    });

    test("Auto-send, a debit or a card that settles later: the same", async () => {
      for (const type of ["sepa_debit", "card"]) {
        sent = [];
        const intent = charge("processing");
        const { id } = await generate(true, type);
        expect(mails()).toEqual([["invoice", PDF]]);
        await settle(id, intent);
        await settle(id, intent);
        expect(getInvoice(id)!.status).toBe("paid");
        expect(mails().slice(1)).toEqual(on ? [["confirmation", []]] : []);
      }
    });

    test("no Auto-send: only the setting sends one, and it brings the invoice", async () => {
      charge("succeeded");
      await generate(false);
      expect(mails()).toEqual(on ? [["confirmation", PDF]] : []);

      sent = [];
      charge("declined");
      const { id, recurringId } = await generate(false);
      charge("succeeded");
      await attemptAutoBill(id, { recurringId, attemptNo: 2 });
      await backgroundDone();
      expect(mails()).toEqual(on ? [["confirmation", PDF]] : []);

      sent = [];
      const intent = charge("processing");
      const debit = await generate(false, "sepa_debit");
      await settle(debit.id, intent);
      expect(mails()).toEqual(on ? [["confirmation", PDF]] : []);
    });
  });
}

test("the files are the invoice email's: an e-invoice with errors is left out", async () => {
  updateSettings({ einvoice_enabled: "true", einvoice_format: "xrechnung" });
  charge("succeeded");
  await generate(true);
  expect(mails()).toEqual([["confirmation", PDF]]);
});

test("without a renderer or an e-invoice there is no file, and the email doesn't claim one", async () => {
  useRenderer(false);
  charge("succeeded");
  await generate(true);
  expect(mails()).toEqual([["confirmation", []]]);
  expect(sent[0].text).not.toContain("attached");
});

test("the invoice's files for the customer come along, and are not taken for the invoice", async () => {
  const files = ["Timesheet.pdf", "own-costs.pdf"];
  const attached = () => sent.map((email) => (email.attachments ?? []).map((a) => a.filename));
  charge("succeeded");
  const { id } = await generate(true, "card", files);
  expect(attached()).toEqual([[`${getInvoice(id)!.invoice_number}.pdf`, "Timesheet.pdf"]]);
  expect(sent[0].text).toContain("The invoice is attached.");

  sent = [];
  useRenderer(false);
  charge("succeeded");
  await generate(true, "card", files);
  expect(attached()).toEqual([["Timesheet.pdf"]]);
  expect(sent[0].text).not.toContain("attached");

  // A failed charge emails the invoice, with its files; the confirmation later doesn't.
  sent = [];
  updateSettings({ payment_confirmation_enabled: "true" });
  charge("declined");
  const late = await generate(true, "card", files);
  charge("succeeded");
  await attemptAutoBill(late.id, { recurringId: late.recurringId, attemptNo: 2 });
  await backgroundDone();
  expect(mails()).toEqual([
    ["invoice", PDF],
    ["confirmation", []],
  ]);
});

test("sent by hand, it brings the invoice nobody emailed", async () => {
  charge("succeeded");
  const { id } = await generate(false);
  expect(sent).toHaveLength(0);
  const headers = { Authorization: `Bearer ${token}` };
  const list = await app.request(`/api/v1/invoices/${id}/payments`, { headers });
  const [payment] = ((await list.json()) as any).data;
  const res = await app.request(`/api/v1/invoices/${id}/payments/${payment.id}/send-confirmation`, {
    method: "POST",
    headers,
  });
  expect(res.status).toBe(200);
  expect(mails()).toEqual([["confirmation", PDF]]);
});

test("without email set up the charge leaves no trace of one", async () => {
  emailAvailable = false;
  charge("succeeded");
  const { id } = await generate(true);
  expect(getInvoice(id)!.status).toBe("paid");
  expect(
    getDb().query("SELECT COUNT(*) AS n FROM payment_confirmations WHERE status = 'failed'").get(),
  ).toEqual({ n: 0 });
});
