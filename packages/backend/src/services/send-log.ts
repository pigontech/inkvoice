import { getDb } from "../database/connection";
import type { SendEmailResult } from "./email.service";

// What the logs of emails that go out by themselves share: a row is written as
// "sending" before its email, so that one the server stopped in the middle of
// leaves a trace and is not sent twice.

/** The tables with such rows: `status`, `attempts`, `error` and `sent_at`. */
type SendLog = "statement_log" | "quote_reminder_log";

/** The error of a send the server stopped in the middle of: the email may have gone out. */
export const INTERRUPTED = "interrupted";

/** How often an email that fails is tried: once, and again on the next two runs. */
export const MAX_ATTEMPTS = 3;

/** The rows this process is sending right now. */
const inFlight = new Set<string>();

/**
 * Closes the rows a stopped server left in "sending". Their emails may have
 * gone out, so they count as failed and are not sent again by themselves.
 */
export function closeInterruptedSends(log: SendLog): void {
  const db = getDb();
  const open = db.query(`SELECT id FROM ${log} WHERE status = 'sending'`).all() as {
    id: string;
  }[];
  for (const { id } of open) {
    if (inFlight.has(id)) continue;
    db.run(`UPDATE ${log} SET status = 'failed', error = ? WHERE id = ?`, [INTERRUPTED, id]);
  }
}

/** Sends the email of a row in "sending" and writes down how it went. */
export async function sendLogged(
  log: SendLog,
  id: string,
  send: () => Promise<SendEmailResult>,
): Promise<{ success: true } | { success: false; error: string; status: 400 | 502 }> {
  const db = getDb();
  inFlight.add(id);
  let ccDelivered = false;
  try {
    const result = await send();
    if (!result.success) {
      const error = result.error || "Email could not be delivered";
      if (error === "SMTP is not configured") {
        // No server took it, so there is nothing to keep a record of.
        db.run(`DELETE FROM ${log} WHERE id = ?`, [id]);
        return { success: false, error, status: 400 };
      }
      ccDelivered = !!result.cc_delivered;
      throw new Error(error);
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    // The other addresses have it, so another try would send it to them twice.
    db.run(
      `UPDATE ${log} SET status = 'failed', error = ?, attempts = MAX(attempts, ?) WHERE id = ?`,
      [error, ccDelivered ? MAX_ATTEMPTS : 0, id],
    );
    return { success: false, error, status: 502 };
  } finally {
    inFlight.delete(id);
  }

  db.run(
    `UPDATE ${log} SET status = 'sent', error = NULL, sent_at = datetime('now') WHERE id = ?`,
    [id],
  );
  return { success: true };
}
