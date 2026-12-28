import { toast } from "sonner";

/**
 * What to say after a resume. A schedule with no run left before its end date
 * does not run again: the server completes it instead.
 */
export const resumedMessage = (status: string) =>
  status === "completed" ? "recurring.schedule_ended" : "recurring.schedule_resumed";

export function toastResumed(status: string, t: (key: string) => string): void {
  const message = t(resumedMessage(status));
  if (status === "completed") toast.info(message);
  else toast.success(message);
}
