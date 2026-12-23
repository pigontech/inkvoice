import { sendError } from "@/lib/send-error";

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Leads to the messages on an invoice's page. The server puts it in its emails too. */
export const MESSAGES_HASH = "#messages";

/** A message about an invoice, from the customer in the portal or from the business. */
export interface InvoiceMessage {
  id: string;
  author_type: string;
  author_name: string | null;
  body: string;
  created_at: string;
}

/** Whether the customer gets an email about the next message, or why not. */
export interface MessageNotice {
  status: "email" | "draft" | "no_portal" | "no_address" | "not_configured";
  to: string | null;
}

/** What became of the email about a message. */
export interface MessageEmail {
  status: "sent" | "sending" | "failed" | "none";
  error: string | null;
}

/** Whether an invoice's page has the messages: there are some, or the customer could read one. */
export function showsMessages(messages: unknown[], notice: MessageNotice): boolean {
  return messages.length > 0 || (notice.status !== "draft" && notice.status !== "no_portal");
}

/** What the line under the field says before a message is sent. */
export function noticeText({ status, to }: MessageNotice, t: Translate): string {
  return t(`invoice_messages.notice_${status}`, { email: to ?? "" });
}

/** What to say once a message is saved, and whether the customer should have heard but did not. */
export function messageOutcome(
  { status, error }: MessageEmail,
  to: string,
  t: Translate,
): { text: string; untold: boolean } {
  if (status === "failed") {
    return {
      text: t("invoice_messages.untold", { error: sendError(error ?? "", t) }),
      untold: true,
    };
  }
  const key = { sent: "emailed", sending: "emailing", none: "saved" }[status];
  return { text: t(`invoice_messages.${key}`, { email: to }), untold: false };
}
