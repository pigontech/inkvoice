import { unlinkSync } from "node:fs";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed, seedDemoData } from "../database/seed";
import { cleanUpPlugins } from "../plugins/clean-up";
import { runPluginMigrations } from "../plugins/runner";
import { getEnv } from "../utils/env";
import { logger } from "../utils/logger";
import { startTransportWorker, stopTransportWorker } from "./einvoice-transport.service";
import { loadRates } from "./exchange-rate.service";
import { markOverdueInvoices } from "./invoice.service";
import { applyLateFees } from "./late-fee.service";
import { tickWebhooks } from "./outgoing-webhooks.service";
import { autoExpireQuotes } from "./quote.service";
import { processQuoteReminders } from "./quote-reminder.service";
import { processAllDue } from "./recurring.service";
import { processRecurringExpenses } from "./recurring-expense.service";
import { processAllReminders } from "./reminder.service";
import { processAllStatements } from "./statement-schedule.service";

let intervalId: ReturnType<typeof setInterval> | null = null;
let demoIntervalId: ReturnType<typeof setInterval> | null = null;

export function startScheduler(intervalMs = 60 * 60 * 1000): void {
  if (intervalId) return;

  // Run immediately on startup
  runScheduledTasks();

  // Then run periodically
  intervalId = setInterval(runScheduledTasks, intervalMs);
  logger.info({ intervalSec: intervalMs / 1000 }, "Scheduler started");

  // The e-invoice transport queue needs a much faster tick than the hourly
  // scheduler; it keeps its own 60s worker under the same lifecycle owner.
  startTransportWorker();

  // Start demo reset job if demo mode is enabled
  const env = getEnv();
  if (env.DEMO_MODE && !demoIntervalId) {
    demoIntervalId = setInterval(resetDemoData, env.DEMO_RESET_INTERVAL);
    logger.info({ intervalSec: env.DEMO_RESET_INTERVAL / 1000 }, "Demo reset scheduler started");
  }
}

export function stopScheduler(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
  if (demoIntervalId) {
    clearInterval(demoIntervalId);
    demoIntervalId = null;
  }
  stopTransportWorker();
}

// Extension point: deleting and re-seeding env.DATABASE_PATH only makes sense
// when that file is the live database. A deployment where it isn't (e.g. one
// database per workspace) disables demo resets entirely.
let demoResetEnabled = true;

export function setDemoResetEnabled(enabled: boolean): void {
  demoResetEnabled = enabled;
}

export async function resetDemoData(): Promise<void> {
  const env = getEnv();
  if (!demoResetEnabled) {
    throw new Error("resetDemoData is disabled in this deployment");
  }
  // It deletes the database file: never on an install that holds real data,
  // whoever calls it.
  if (!env.DEMO_MODE) {
    throw new Error("resetDemoData only runs with DEMO_MODE=true");
  }
  try {
    // Close DB, delete the file and its WAL, reinitialize from scratch
    closeDatabase();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        unlinkSync(env.DATABASE_PATH + suffix);
      } catch {
        // File may not exist on first run
      }
    }
    initDatabase();
    runMigrations();
    runPluginMigrations();
    await seed();
    seedDemoData();
    logger.info("Demo database reset complete.");
  } catch (err) {
    logger.error({ err }, "Demo reset error");
  }
}

/** One run of everything the scheduler does. */
export async function runScheduledTasks(): Promise<void> {
  // First, so the invoices below in a foreign currency get today's rate.
  await loadRates();

  try {
    const recurring = await processAllDue();
    if (recurring.generated > 0 || recurring.errors > 0) {
      logger.info(
        { generated: recurring.generated, errors: recurring.errors },
        "Scheduler: recurring invoices generated",
      );
    }
  } catch (err) {
    logger.error({ err }, "Scheduler recurring error");
  }

  try {
    const expenses = processRecurringExpenses();
    if (expenses.generated > 0 || expenses.errors > 0) {
      logger.info(
        { generated: expenses.generated, errors: expenses.errors },
        "Scheduler: recurring expenses added",
      );
    }
  } catch (err) {
    logger.error({ err }, "Scheduler recurring expense error");
  }

  // Also done whenever invoices are listed; here so invoice.overdue fires
  // even when nobody opens the app.
  try {
    const overdue = markOverdueInvoices();
    if (overdue > 0) logger.info({ overdue }, "Scheduler: invoices marked overdue");
  } catch (err) {
    logger.error({ err }, "Scheduler overdue error");
  }

  // Also done whenever invoices are listed; here, before the reminders and the
  // statements, so that they name what is owed.
  try {
    const fees = applyLateFees({ byTheHour: true });
    if (fees > 0) logger.info({ fees }, "Scheduler: late fees added");
  } catch (err) {
    logger.error({ err }, "Scheduler late fee error");
  }

  // Also done whenever quotes are listed; here so a quote nobody looks at
  // expires too, before a reminder could go out about it.
  try {
    const expired = autoExpireQuotes();
    if (expired > 0) logger.info({ expired }, "Scheduler: quotes expired");
  } catch (err) {
    logger.error({ err }, "Scheduler quote expiry error");
  }

  try {
    const reminders = await processAllReminders();
    if (reminders.sent > 0 || reminders.errors > 0) {
      logger.info({ sent: reminders.sent, errors: reminders.errors }, "Scheduler: reminders sent");
    }
  } catch (err) {
    logger.error({ err }, "Scheduler reminder error");
  }

  try {
    const reminders = await processQuoteReminders();
    if (reminders.sent > 0 || reminders.errors > 0) {
      logger.info(
        { sent: reminders.sent, errors: reminders.errors },
        "Scheduler: quote reminders sent",
      );
    }
  } catch (err) {
    logger.error({ err }, "Scheduler quote reminder error");
  }

  try {
    const statements = await processAllStatements();
    if (statements.sent > 0 || statements.errors > 0) {
      logger.info(
        { sent: statements.sent, errors: statements.errors },
        "Scheduler: customer statements sent",
      );
    }
  } catch (err) {
    logger.error({ err }, "Scheduler statement error");
  }

  try {
    const { processAutoBillRetries } = await import("./auto-bill.service");
    const retries = await processAutoBillRetries();
    if (retries.retried > 0) {
      logger.info(
        { retried: retries.retried, succeeded: retries.succeeded },
        "Scheduler: auto-bill retries processed",
      );
    }
  } catch (err) {
    logger.error({ err }, "Scheduler auto-bill error");
  }

  try {
    tickWebhooks();
  } catch (err) {
    logger.error({ err }, "Scheduler webhook delivery error");
  }

  cleanUpPlugins();
}
