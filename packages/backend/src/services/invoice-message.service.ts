import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { InvoiceWithItems } from "../types/invoice";
import { inBackground } from "../utils/background";
import { logger } from "../utils/logger";
import { configuredPublicOrigin } from "../utils/public-origin";
import { logActivity } from "./activity.service";
import { customerPortalToken } from "./customer.service";
import { isEmailConfigured, type SendEmailResult, sendEmail } from "./email.service";
import { customerMessageEmail, invoiceMessageEmail } from "./email-templates";
import type { PaidBy } from "./invoice-paid";
import { emailFormats, oneLine } from "./invoice-send.service";
import { getAllSettings, getSetting } from "./settings.service";

// The messages between the business and a customer about an invoice. The
// customer reads and writes them in the portal, the business on the invoice's
// page, and each hears about the other's by email.

export const MAX_MESSAGE_LENGTH = 4000;

/** How long sending a message waits for its email. */
const WAIT_MS = 8000;

export interface InvoiceMessage {
  id: string;
  author_type: "customer" | "staff";
  author_name: string | null;
  body: string;
  created_at: string;
}

/** Whether the customer gets an email about a message, and to which address, or why not. */
export interface MessageNotice {
  status: "email" | "draft" | "no_portal" | "no_address" | "not_configured";
  to: string | null;
}

/** What became of the email about a message. */
export interface MessageEmail {
  /** "sending" when the mail server takes its time, "none" when the notice says why not. */
  status: "sent" | "sending" | "failed" | "none";
  error: string | null;
}

const COLUMNS = "id, author_type, author_name, body, created_at";

/** An invoice's messages, oldest first. */
export function listMessages(invoiceId: string): InvoiceMessage[] {
  return getDb()
    .query(
      `SELECT ${COLUMNS} FROM invoice_comments WHERE invoice_id = ? ORDER BY created_at, rowid`,
    )
    .all(invoiceId) as InvoiceMessage[];
}

/** The same for the customer, who writes with the business: no login name of its team. */
export function listMessagesForCustomer(invoiceId: string): InvoiceMessage[] {
  const business = getSetting("company_name") || "Inkvoice";
  return listMessages(invoiceId).map((message) =>
    message.author_type === "staff" ? { ...message, author_name: business } : message,
  );
}

function addMessage(
  invoiceId: string,
  author: Pick<InvoiceMessage, "author_type" | "author_name">,
  body: string,
): InvoiceMessage {
  return getDb()
    .query(
      `INSERT INTO invoice_comments (id, invoice_id, author_type, author_name, body)
       VALUES (?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
    )
    .get(
      crypto.randomBytes(16).toString("hex"),
      invoiceId,
      author.author_type,
      author.author_name,
      body,
    ) as InvoiceMessage;
}

/** What a message in the activity log says besides who wrote it. */
const logged = (invoice: InvoiceWithItems, body: string) => ({
  invoice_number: invoice.invoice_number,
  preview: body.slice(0, 100),
});

/**
 * Whether the customer hears about a message on this invoice. The email has the
 * link to all of their invoices, so it only goes to their own main address,
 * not to the ones an invoice goes to as well.
 */
export async function messageNotice(invoice: InvoiceWithItems): Promise<MessageNotice> {
  const to = invoice.customer?.email || null;
  if (invoice.status === "draft") return { status: "draft", to };
  if (!customerPortalToken(invoice.customer_id)) return { status: "no_portal", to };
  if (!to) return { status: "no_address", to };
  return { status: (await isEmailConfigured()) ? "email" : "not_configured", to };
}

/**
 * Saves what the business wrote and emails it to the customer. The message
 * counts whether or not the email goes out. `origin` is the public address
 * for the link; without one there is no email, as the link is the point of it.
 */
export async function writeToCustomer(
  invoice: InvoiceWithItems,
  author: PaidBy,
  body: string,
  origin: string,
  waitMs = WAIT_MS,
): Promise<InvoiceMessage & { email: MessageEmail }> {
  const message = addMessage(
    invoice.id,
    { author_type: "staff", author_name: author.name || "Staff" },
    body,
  );
  logActivity({
    user_id: author.id,
    user_name: author.name,
    action: "message_sent",
    resource_type: "invoice",
    resource_id: invoice.id,
    metadata: logged(invoice, body),
  });

  const { status, to } = await messageNotice(invoice);
  if (status !== "email" || !to) return { ...message, email: { status: "none", error: null } };

  const sending = emailCustomer(invoice, to, body, origin).catch((err): SendEmailResult => {
    logger.error({ err, invoiceId: invoice.id }, "The email about a message could not be sent");
    return { success: false, error: "Email could not be delivered" };
  });
  inBackground(() => sending);
  const result = await Promise.race([sending, Bun.sleep(waitMs)]);
  if (!result) return { ...message, email: { status: "sending", error: null } };
  return {
    ...message,
    email: result.success
      ? { status: "sent", error: null }
      : { status: "failed", error: result.error },
  };
}

/** The email to the customer, in the language of the invoice, else theirs, else the workspace's. */
async function emailCustomer(
  invoice: InvoiceWithItems,
  to: string,
  message: string,
  origin: string,
): Promise<SendEmailResult> {
  const token = customerPortalToken(invoice.customer_id);
  if (!origin || !token) return { success: false, error: "The public address is not set" };
  const settings = getAllSettings();
  const { subject, html, text } = invoiceMessageEmail({
    company_name: settings.company_name || "Inkvoice",
    customer_name: invoice.customer?.name || null,
    type: invoice.type,
    invoice_number: invoice.invoice_number,
    message,
    portal_url: `${origin}/portal/${token}?invoice=${invoice.id}`,
    locale: emailFormats(invoice, settings).locale,
  });
  // No copy to the workspace's BCC: the link opens the customer's whole portal.
  const result = await sendEmail({ to, subject: oneLine(subject), html, text });
  if (!result.success) {
    logger.warn({ error: result.error, invoiceId: invoice.id }, "The email about a message failed");
  }
  return result;
}

/** Saves what a customer wrote in the portal, and tells the business in the bell and by email. */
export function writeToBusiness(
  invoice: InvoiceWithItems,
  customerName: string,
  body: string,
): InvoiceMessage {
  const message = addMessage(
    invoice.id,
    { author_type: "customer", author_name: customerName },
    body,
  );
  logActivity({
    user_id: null,
    user_name: customerName,
    action: "portal_comment",
    resource_type: "invoice",
    resource_id: invoice.id,
    metadata: logged(invoice, body),
  });
  inBackground(() => emailBusiness(invoice, customerName, body));
  return message;
}

/** Emails the company address what a customer wrote, unless that is turned off. */
async function emailBusiness(
  invoice: InvoiceWithItems,
  customerName: string,
  message: string,
): Promise<void> {
  const settings = getAllSettings();
  const to = settings.company_email;
  if (settings.notify_on_customer_message === "false" || !to) return;
  if (!(await isEmailConfigured())) return;

  // From the server's own address: this request comes from the customer.
  const origin = configuredPublicOrigin();
  const { subject, html, text } = customerMessageEmail({
    company_name: settings.company_name || "Inkvoice",
    customer_name: customerName,
    type: invoice.type,
    invoice_number: invoice.invoice_number,
    message,
    invoice_url: origin ? `${origin}/invoices/${invoice.id}#messages` : null,
    locale: settings.locale || undefined,
  });
  const result = await sendEmail({ to, subject: oneLine(subject), html, text });
  if (!result.success) {
    logger.warn(
      { error: result.error, invoiceId: invoice.id },
      "The email about a customer's message failed",
    );
  }
}
