import { afterAll, beforeAll, describe, expect, mock, setSystemTime, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { saveMethod } from "../services/customer-payment-method.service";
import { type OutgoingEmail, setFallbackMailSender } from "../services/email.service";
import { createInvoice, getInvoice } from "../services/invoice.service";
import {
  createRecurring,
  generateInvoice,
  getRecurring,
  pauseRecurring,
  processAllDue,
  resumeRecurring,
  updateRecurring,
} from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import { setStripeClientResolver, setStripeConfiguredChecker } from "../services/stripe.service";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-recurring-cron.db";
let customerId: string;

function todayMinus(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().split("T")[0];
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "recurringcrontestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();

  initDatabase();
  runMigrations();
  await seed();

  customerId = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Recurring Co"]);

  // attemptAutoBill now gates on isGatewayEnabled (finding 1), the same kill
  // switch the public pay endpoint already honours. The auto_bill tests below
  // expect stripe to be usable, so make that the default for this file.
  setStripeConfiguredChecker(() => true);
  updateSettings({ stripe_enabled: "true" });
});

afterAll(() => {
  // The configured checker is a module-level singleton in stripe.service.ts,
  // shared by every test file in the same bun test process. Reset it so a
  // later file (e.g. payment-gateways.test.ts, which asserts on real env-var
  // based configuration) does not inherit this file's "always configured"
  // override.
  setStripeConfiguredChecker(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function makeTemplateInvoice(): string {
  const inv = createInvoice({
    customer_id: customerId,
    issue_date: todayMinus(30),
    due_date: todayMinus(15),
    items: [{ description: "Subscription", quantity: 1, unit_price: 100, tax_rate: 0 }],
  });
  return inv.id;
}

function makeCustomer(name: string): string {
  const id = crypto.randomBytes(16).toString("hex");
  getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [id, name]);
  return id;
}

describe("a monthly schedule that starts on the 31st", () => {
  const start = (frequency = "monthly") => {
    const template_invoice_id = makeTemplateInvoice();
    return createRecurring({
      customer_id: customerId,
      template_invoice_id,
      frequency,
      next_run_date: "2027-01-31",
    });
  };
  const on = (day: string) => setSystemTime(new Date(`${day}T10:00:00Z`));
  /** Makes the invoice that is due on this day and gives the date after it. */
  const run = async (id: string, day: string) => {
    on(day);
    expect(await generateInvoice(id)).not.toBeNull();
    return getRecurring(id)!.next_run_date;
  };

  test("is back on the 31st after February, also when it was edited in between", async () => {
    const { id, run_day } = start();
    expect(run_day).toBe(31);
    try {
      expect(await run(id, "2027-01-31")).toBe("2027-02-28");
      // The form sends the date back as it is.
      updateRecurring(id, { interval_value: 1, next_run_date: "2027-02-28" });
      expect(await run(id, "2027-02-28")).toBe("2027-03-31");
      expect(await run(id, "2027-03-31")).toBe("2027-04-30");
      // Another date is another day.
      expect(updateRecurring(id, { next_run_date: "2027-04-28" })!.run_day).toBe(28);
      expect(await run(id, "2027-04-28")).toBe("2027-05-28");
    } finally {
      setSystemTime();
      getDb().run("UPDATE recurring_invoices SET status = 'completed' WHERE id = ?", [id]);
    }
  });

  test("weekly runs that become monthly go on from their next date, not from the 31st", async () => {
    const { id } = start("weekly");
    try {
      await run(id, "2027-01-31");
      await run(id, "2027-02-07");
      expect(await run(id, "2027-02-14")).toBe("2027-02-21");
      updateRecurring(id, { frequency: "monthly", next_run_date: "2027-02-21" });
      expect(await run(id, "2027-02-21")).toBe("2027-03-21");
      expect(await run(id, "2027-03-21")).toBe("2027-04-21");
    } finally {
      setSystemTime();
      getDb().run("UPDATE recurring_invoices SET status = 'completed' WHERE id = ?", [id]);
    }
  });

  test("monthly runs that become yearly keep the 31st", async () => {
    const { id } = start();
    try {
      expect(await run(id, "2027-01-31")).toBe("2027-02-28");
      expect(updateRecurring(id, { frequency: "yearly" })!.run_day).toBe(31);
      expect(await run(id, "2027-02-28")).toBe("2028-02-29");
      expect(updateRecurring(id, { frequency: "monthly" })!.run_day).toBe(31);
      expect(await run(id, "2028-02-29")).toBe("2028-03-31");
    } finally {
      setSystemTime();
      getDb().run("UPDATE recurring_invoices SET status = 'completed' WHERE id = ?", [id]);
    }
  });

  test("a break moves the day only when the date is over", async () => {
    const { id } = start();
    try {
      await run(id, "2027-01-31");
      pauseRecurring(id);
      on("2027-02-20");
      resumeRecurring(id);
      expect(getRecurring(id)).toMatchObject({ next_run_date: "2027-02-28", run_day: 31 });
      pauseRecurring(id);
      on("2027-03-05");
      resumeRecurring(id);
      expect(getRecurring(id)).toMatchObject({ next_run_date: "2027-03-05", run_day: 5 });
    } finally {
      setSystemTime();
      getDb().run("UPDATE recurring_invoices SET status = 'completed' WHERE id = ?", [id]);
    }
  });
});

describe("recurring invoice scheduler", () => {
  test("generateInvoice materializes a new invoice and advances next_run_date", async () => {
    const templateId = makeTemplateInvoice();
    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: templateId,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: todayMinus(1), // due yesterday
    });

    const startCount = (
      getDb().query("SELECT COUNT(*) as c FROM invoices WHERE customer_id = ?").get(customerId) as {
        c: number;
      }
    ).c;

    const newInvoiceId = await generateInvoice(schedule.id);
    expect(newInvoiceId).not.toBeNull();

    const endCount = (
      getDb().query("SELECT COUNT(*) as c FROM invoices WHERE customer_id = ?").get(customerId) as {
        c: number;
      }
    ).c;
    expect(endCount).toBe(startCount + 1);

    const after = getDb()
      .query("SELECT next_run_date, total_generated FROM recurring_invoices WHERE id = ?")
      .get(schedule.id) as { next_run_date: string; total_generated: number };
    expect(after.total_generated).toBe(1);
    // next_run_date should now be ~1 month after the prior next_run_date.
    expect(new Date(after.next_run_date).getTime()).toBeGreaterThan(Date.now());
  });

  test("processAllDue fires for active schedules whose next_run_date is past", async () => {
    const templateId = makeTemplateInvoice();
    const sch1 = createRecurring({
      customer_id: customerId,
      template_invoice_id: templateId,
      frequency: "weekly",
      interval_value: 1,
      next_run_date: todayMinus(2),
    });
    const sch2 = createRecurring({
      customer_id: customerId,
      template_invoice_id: templateId,
      frequency: "weekly",
      interval_value: 1,
      next_run_date: todayMinus(7),
    });
    // Future schedule shouldn't fire
    const sch3 = createRecurring({
      customer_id: customerId,
      template_invoice_id: templateId,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: (() => {
        const d = new Date();
        d.setDate(d.getDate() + 14);
        return d.toISOString().split("T")[0];
      })(),
    });

    const result = await processAllDue();
    expect(result.generated).toBeGreaterThanOrEqual(2);

    // sch1 + sch2 advanced; sch3 untouched
    const s3 = getDb()
      .query("SELECT total_generated FROM recurring_invoices WHERE id = ?")
      .get(sch3.id) as { total_generated: number };
    expect(s3.total_generated).toBe(0);

    const s1 = getDb()
      .query("SELECT total_generated FROM recurring_invoices WHERE id = ?")
      .get(sch1.id) as { total_generated: number };
    const s2 = getDb()
      .query("SELECT total_generated FROM recurring_invoices WHERE id = ?")
      .get(sch2.id) as { total_generated: number };
    expect(s1.total_generated).toBeGreaterThanOrEqual(1);
    expect(s2.total_generated).toBeGreaterThanOrEqual(1);
  });

  test("schedule transitions to completed when next_run_date passes end_date", async () => {
    const templateId = makeTemplateInvoice();
    // The end date is this run's date, so the next run falls after it.
    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: templateId,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: todayMinus(1),
      end_date: todayMinus(1),
    });

    await generateInvoice(schedule.id);
    const after = getDb()
      .query("SELECT status FROM recurring_invoices WHERE id = ?")
      .get(schedule.id) as { status: string };
    expect(after.status).toBe("completed");
  });

  test("a schedule resumed after its end date is over and makes no invoice", async () => {
    const start = () =>
      createRecurring({
        customer_id: customerId,
        template_invoice_id: makeTemplateInvoice(),
        frequency: "monthly",
        next_run_date: "2027-01-15",
        end_date: "2027-03-15",
      }).id;
    const resumedOn = (id: string, day: string) => {
      pauseRecurring(id);
      setSystemTime(new Date(`${day}T10:00:00Z`));
      expect(resumeRecurring(id)).toBe(true);
      return getRecurring(id)!;
    };
    try {
      // On the end date there is one last invoice to make.
      const last = start();
      expect(resumedOn(last, "2027-03-15")).toMatchObject({
        status: "active",
        next_run_date: "2027-03-15",
      });
      expect(await generateInvoice(last)).not.toBeNull();
      expect(getRecurring(last)).toMatchObject({ status: "completed", total_generated: 1 });

      // A day later there is none, and the dates stay as they were.
      const over = start();
      expect(resumedOn(over, "2027-03-16")).toMatchObject({
        status: "completed",
        next_run_date: "2027-01-15",
        run_day: 15,
        total_generated: 0,
      });
      expect(await generateInvoice(over)).toBeNull();
      expect(resumeRecurring(over)).toBe(false);
    } finally {
      setSystemTime();
    }
  });

  test("paused schedule does not generate", async () => {
    const templateId = makeTemplateInvoice();
    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: templateId,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: todayMinus(1),
    });
    getDb().run("UPDATE recurring_invoices SET status = 'paused' WHERE id = ?", [schedule.id]);
    const result = await generateInvoice(schedule.id);
    expect(result).toBeNull();
  });
});

describe("finalisation on generation", () => {
  test("a default profile still generates a draft", async () => {
    const template = createInvoice({
      customer_id: customerId,
      issue_date: todayMinus(30),
      currency: "USD",
      items: [{ description: "Retainer", quantity: 1, unit_price: 500 }],
    });
    const rec = createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: "monthly",
      next_run_date: todayMinus(1),
    });

    const invoiceId = await generateInvoice(rec.id);
    expect(invoiceId).toBeTruthy();
    const generated = getInvoice(invoiceId!)!;
    expect(generated.status).toBe("draft");
    expect(generated.share_token).toBeNull();
  });

  test("an auto_send profile generates a finalised, share-linked invoice", async () => {
    const template = createInvoice({
      customer_id: customerId,
      issue_date: todayMinus(30),
      currency: "USD",
      items: [{ description: "Retainer", quantity: 1, unit_price: 500 }],
    });
    const rec = createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: "monthly",
      next_run_date: todayMinus(1),
      auto_send: true,
    });

    const invoiceId = await generateInvoice(rec.id);
    const generated = getInvoice(invoiceId!)!;
    expect(generated.status).toBe("sent");
    expect(generated.is_published).toBe(1);
    expect(generated.share_token).toBeTruthy();
  });

  test("an email failure still leaves the invoice generated", async () => {
    // Email is unconfigured in this suite, so sendInvoiceEmail returns
    // {success:false, status:400}. Generation must survive it.
    const template = createInvoice({
      customer_id: customerId,
      issue_date: todayMinus(30),
      currency: "USD",
      items: [{ description: "Retainer", quantity: 1, unit_price: 500 }],
    });
    const rec = createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: "monthly",
      next_run_date: todayMinus(1),
      auto_send: true,
    });

    const invoiceId = await generateInvoice(rec.id);
    expect(invoiceId).toBeTruthy();
    expect(getInvoice(invoiceId!)!.status).toBe("sent");
  });

  test("an auto_bill profile charges the saved card on generation", async () => {
    setStripeClientResolver(
      async () =>
        ({
          paymentIntents: { create: async () => ({ id: "pi_recurring", status: "succeeded" }) },
        }) as any,
    );
    saveMethod({
      customerId,
      gatewayCustomerId: "cus_rec",
      gatewayMethodId: "pm_rec",
      last4: "4242",
    });

    const template = createInvoice({
      customer_id: customerId,
      issue_date: todayMinus(30),
      currency: "USD",
      items: [{ description: "Retainer", quantity: 1, unit_price: 300 }],
    });
    const rec = createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: "monthly",
      next_run_date: todayMinus(1),
      auto_bill: true,
    });

    const invoiceId = await generateInvoice(rec.id);
    const generated = getInvoice(invoiceId!)!;
    expect(generated.status).toBe("paid");
    expect(generated.amount_paid).toBe(300);

    setStripeClientResolver(null);
  });
});

describe("auto_bill and auto_send together", () => {
  // recurring.service imports sendInvoiceEmail from invoice-send.service with a
  // static top-level import, and calls it directly (not through a namespace
  // object). Bun's mock.module hot-swaps that live binding in place, so a
  // plain mock.module call before invoking generateInvoice is enough, no
  // dynamic re-import is required here. We still copy the original exports up
  // front (before any mock.module call touches them) so we can restore the
  // exact real implementation afterwards, since other tests in this file rely
  // on the real, unconfigured-email behaviour of sendInvoiceEmail.
  async function withMockedSendInvoiceEmail<T>(
    stub: (invoiceId: string) => Promise<{ success: boolean }>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const real = { ...(await import("../services/invoice-send.service")) };
    mock.module("../services/invoice-send.service", () => ({ ...real, sendInvoiceEmail: stub }));

    try {
      return await fn();
    } finally {
      mock.module("../services/invoice-send.service", () => real);
    }
  }

  // This used to say that the customer gets no email at all: charged, and told
  // nothing, although Auto-send promises to email the invoice. The payment
  // confirmation goes out in its place now and brings the invoice with it (see
  // auto-bill-confirmation.test.ts), so the invoice email itself still doesn't.
  test("a successful charge on a profile with both flags on leaves the invoice paid and sends the confirmation, not the invoice email", async () => {
    const calls: string[] = [];
    const sent: OutgoingEmail[] = [];
    setFallbackMailSender({
      isAvailable: async () => true,
      send: async (message) => {
        sent.push(message);
        return { success: true };
      },
    });

    await withMockedSendInvoiceEmail(
      async (invoiceId: string) => {
        calls.push(invoiceId);
        return { success: true };
      },
      async () => {
        setStripeClientResolver(
          async () =>
            ({
              paymentIntents: {
                create: async () => ({ id: "pi_both_succeed", status: "succeeded" }),
              },
            }) as any,
        );

        try {
          const custId = makeCustomer("Both Flags, Charge Succeeds");
          getDb().run("UPDATE customers SET email = 'both@client.example' WHERE id = ?", [custId]);
          saveMethod({
            customerId: custId,
            gatewayCustomerId: "cus_both_succeed",
            gatewayMethodId: "pm_both_succeed",
            last4: "4242",
          });

          const template = createInvoice({
            customer_id: custId,
            issue_date: todayMinus(30),
            currency: "USD",
            items: [{ description: "Retainer", quantity: 1, unit_price: 400 }],
          });
          const rec = createRecurring({
            customer_id: custId,
            template_invoice_id: template.id,
            frequency: "monthly",
            next_run_date: todayMinus(1),
            auto_send: true,
            auto_bill: true,
          });

          const invoiceId = await generateInvoice(rec.id);
          await backgroundDone();
          const generated = getInvoice(invoiceId!)!;
          expect(generated.status).toBe("paid");
          expect(calls.length).toBe(0);
          expect(sent.map((m) => [m.to, m.subject])).toEqual([
            [
              "both@client.example",
              `We received your payment for invoice ${generated.invoice_number}`,
            ],
          ]);
        } finally {
          setStripeClientResolver(null);
          setFallbackMailSender(null);
        }
      },
    );
  });

  test("a hard-declined charge on a profile with both flags on emails the customer exactly once", async () => {
    // Regression test: auto-bill emails the payment link on its own terminal-
    // failure path, so generateInvoice's auto_send path must not send a
    // second, identical email for the same invoice.
    const calls: string[] = [];

    await withMockedSendInvoiceEmail(
      async (invoiceId: string) => {
        calls.push(invoiceId);
        return { success: true };
      },
      async () => {
        setStripeClientResolver(
          async () =>
            ({
              paymentIntents: {
                create: async () => {
                  const err: Error & { code?: string } = new Error("Your card was declined.");
                  err.code = "card_declined";
                  throw err;
                },
              },
            }) as any,
        );

        try {
          const custId = makeCustomer("Both Flags, Hard Decline");
          saveMethod({
            customerId: custId,
            gatewayCustomerId: "cus_both_fail",
            gatewayMethodId: "pm_both_fail",
            last4: "0002",
          });

          const template = createInvoice({
            customer_id: custId,
            issue_date: todayMinus(30),
            currency: "USD",
            items: [{ description: "Retainer", quantity: 1, unit_price: 400 }],
          });
          const rec = createRecurring({
            customer_id: custId,
            template_invoice_id: template.id,
            frequency: "monthly",
            next_run_date: todayMinus(1),
            auto_send: true,
            auto_bill: true,
          });

          const invoiceId = await generateInvoice(rec.id);
          const generated = getInvoice(invoiceId!)!;
          expect(generated.status).toBe("sent");
          expect(calls.length).toBe(1);
        } finally {
          setStripeClientResolver(null);
        }
      },
    );
  });

  test("a soft-failed charge with retries pending on a profile with both flags on still emails the invoice once", async () => {
    // auto-bill deliberately does not email on a soft failure because it will
    // retry, so generateInvoice's auto_send path must still cover the
    // customer in the meantime, exactly once.
    const calls: string[] = [];

    await withMockedSendInvoiceEmail(
      async (invoiceId: string) => {
        calls.push(invoiceId);
        return { success: true };
      },
      async () => {
        setStripeClientResolver(
          async () =>
            ({
              paymentIntents: {
                create: async () => {
                  const err: Error & { code?: string } = new Error(
                    "Your card has insufficient funds.",
                  );
                  err.code = "insufficient_funds";
                  throw err;
                },
              },
            }) as any,
        );

        try {
          const custId = makeCustomer("Both Flags, Soft Fail");
          saveMethod({
            customerId: custId,
            gatewayCustomerId: "cus_both_soft_fail",
            gatewayMethodId: "pm_both_soft_fail",
            last4: "0341",
          });

          const template = createInvoice({
            customer_id: custId,
            issue_date: todayMinus(30),
            currency: "USD",
            items: [{ description: "Retainer", quantity: 1, unit_price: 400 }],
          });
          const rec = createRecurring({
            customer_id: custId,
            template_invoice_id: template.id,
            frequency: "monthly",
            next_run_date: todayMinus(1),
            auto_send: true,
            auto_bill: true,
          });

          const invoiceId = await generateInvoice(rec.id);
          const generated = getInvoice(invoiceId!)!;
          expect(generated.status).toBe("sent");
          expect(calls.length).toBe(1);
        } finally {
          setStripeClientResolver(null);
        }
      },
    );
  });
});

describe("editing a schedule", () => {
  test("saves a new customer and template, and a cleared end date", () => {
    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: makeTemplateInvoice(),
      frequency: "monthly",
      next_run_date: "2027-01-01",
      end_date: "2027-12-31",
    });
    const otherCustomer = makeCustomer("Edit Co");
    const otherTemplate = createInvoice({
      customer_id: otherCustomer,
      issue_date: "2026-12-01",
      items: [{ description: "Retainer", quantity: 1, unit_price: 50, tax_rate: 0 }],
    }).id;

    const updated = updateRecurring(schedule.id, {
      customer_id: otherCustomer,
      template_invoice_id: otherTemplate,
      end_date: null,
    });
    expect(updated?.customer_id).toBe(otherCustomer);
    expect(updated?.template_invoice_id).toBe(otherTemplate);
    expect(updated?.end_date).toBeNull();
    // What the request leaves out stays.
    expect(updated?.frequency).toBe("monthly");
    expect(updated?.next_run_date).toBe("2027-01-01");
  });

  test("an end date before the start is refused, also against the saved start", () => {
    expect(() =>
      createRecurring({
        customer_id: customerId,
        template_invoice_id: makeTemplateInvoice(),
        frequency: "monthly",
        next_run_date: "2027-02-01",
        end_date: "2027-01-31",
      }),
    ).toThrow("The end date is before the start date");

    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: makeTemplateInvoice(),
      frequency: "monthly",
      next_run_date: "2027-02-01",
    });
    expect(() => updateRecurring(schedule.id, { end_date: "2027-01-01" })).toThrow(
      "The end date is before the start date",
    );
  });

  test("a missing customer, a trashed template or a credit note is refused", () => {
    const base = { frequency: "monthly", next_run_date: "2027-01-01" };
    expect(() =>
      createRecurring({ ...base, customer_id: "nope", template_invoice_id: makeTemplateInvoice() }),
    ).toThrow("Customer not found");

    const trashed = makeTemplateInvoice();
    getDb().run("UPDATE invoices SET deleted_at = datetime('now') WHERE id = ?", [trashed]);
    expect(() =>
      createRecurring({ ...base, customer_id: customerId, template_invoice_id: trashed }),
    ).toThrow("Template invoice not found");

    const creditNote = makeTemplateInvoice();
    getDb().run("UPDATE invoices SET type = 'credit_note' WHERE id = ?", [creditNote]);
    expect(() =>
      createRecurring({ ...base, customer_id: customerId, template_invoice_id: creditNote }),
    ).toThrow("Template invoice not found");
  });
});
