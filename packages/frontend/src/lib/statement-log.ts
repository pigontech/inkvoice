/** A statement emailed to a customer, as the API lists them, newest first. */
export interface SentStatement {
  id: string;
  kind: "manual" | "auto";
  period_from: string;
  period_to: string;
  sent_to: string;
  status: "sending" | "sent" | "failed";
  attempts: number;
  error: string | null;
  created_at: string;
  sent_at: string | null;
}

/** The error of a send the server stopped in the middle of, which may have arrived. */
export const INTERRUPTED = "interrupted";

/**
 * The latest statement that did not go out and still should: not one sent
 * since for the same period, nor one an automatic statement has followed.
 */
export function unsentStatement(log: SentStatement[]): SentStatement | undefined {
  return log.find(
    (row) =>
      row.status === "failed" &&
      !log.some(
        (other) =>
          other.status === "sent" &&
          ((other.period_from === row.period_from && other.period_to === row.period_to) ||
            (other.kind === "auto" && other.period_to > row.period_to)),
      ),
  );
}
