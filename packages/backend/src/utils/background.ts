import { logger } from "./logger";

const running = new Set<Promise<void>>();

/**
 * Runs work nobody waits for, such as telling webhooks about a payment after
 * the answer has gone out. It stays in the caller's async context, so it
 * writes to the same database.
 */
export function inBackground(work: () => Promise<unknown>): void {
  const task: Promise<void> = work()
    .then(
      () => {},
      (err) => logger.error({ err }, "Background work failed"),
    )
    .finally(() => running.delete(task));
  running.add(task);
}

/** Resolves once no background work is left, also what that work started. For tests. */
export async function backgroundDone(): Promise<void> {
  while (running.size) await Promise.all(running);
}
