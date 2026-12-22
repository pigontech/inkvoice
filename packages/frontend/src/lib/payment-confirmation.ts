import { toast } from "sonner";
import { sendError } from "@/lib/send-error";
import { INTERRUPTED } from "@/lib/statement-log";

/** The email that told a customer their payment arrived, as the API reports it. */
export interface PaymentConfirmation {
  status: "sending" | "sent" | "failed";
  /** The addresses, separated by commas. */
  sent_to: string | null;
  /** What the mail server said, a reason of our own (`sendError` has both), or `INTERRUPTED`. */
  error: string | null;
  /** When it last went out, also when a later try failed. */
  sent_at: string | null;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Why a confirmation did not go out. */
export function confirmationError(
  { error }: PaymentConfirmation,
  key: "payment_confirmation.toast_failed" | "payment_confirmation.log_failed",
  t: Translate,
): string {
  return error === INTERRUPTED
    ? t("payment_confirmation.log_interrupted")
    : t(key, { error: sendError(error ?? "", t) });
}

/**
 * Says that a payment is recorded and how its confirmation went. The payment
 * stands either way, so an email that failed is a warning and no error.
 */
export function toastPayment(
  recorded: string,
  confirmation: PaymentConfirmation | null | undefined,
  t: Translate,
): void {
  if (confirmation?.status === "failed") {
    toast.warning(recorded, {
      description: confirmationError(confirmation, "payment_confirmation.toast_failed", t),
    });
    return;
  }
  toast.success(recorded, {
    description:
      confirmation &&
      t(`payment_confirmation.toast_${confirmation.status}`, { to: confirmation.sent_to ?? "" }),
  });
}
