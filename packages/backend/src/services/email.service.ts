import type { Transporter } from "nodemailer";
import { isEmailAddress } from "../utils/email-address";
import { getEnv } from "../utils/env";
import { getSetting } from "./settings.service";

// `nodemailer` is heavy to load (~25ms on Bun); defer it until the first
// outgoing email so cold start stays fast for instances that never use SMTP.
//
// A multi-tenant overlay can load per-workspace SMTP credentials by
// registering a resolver via `setTenantSmtpResolver`. Standalone installs
// fall back to the process env (`SMTP_HOST`, `SMTP_USER`, …); if no resolver
// is installed we behave like standalone.
//
// Extension point: a hosting deployment can also register a fallback sender
// via `setFallbackMailSender`, which delivers mail for a workspace that has no
// SMTP server of its own (for example through the host's mail service). It is
// consulted only when no SMTP configuration resolves. A standalone install has
// none registered. Mirrors setTenantSmtpResolver and setSystemMailSender.
//
// Extension point: `setMailDeliveryListener` hears what became of every email
// a mail server or the fallback sender took, so a host can keep a delivery log
// and send a failed one again. A standalone install has none registered.

export interface ResolvedSmtp {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  fromAddress?: string;
  fromName?: string;
  /**
   * Refuse to continue unless the server upgrades with STARTTLS. Without it a
   * non-`secure` connection authenticates in clear text whenever the server
   * (or an attacker in between) does not offer STARTTLS.
   */
  requireTLS?: boolean;
}

export type TenantSmtpResolver = () => Promise<ResolvedSmtp | null>;

export interface OutgoingEmail {
  to: string;
  /** Copy recipients, already checked (see `readCc`). */
  cc?: string[];
  /** Hidden copy recipients, already checked (see `readBcc`). */
  bcc?: string[];
  subject: string;
  html: string;
  text?: string;
  /** Per-send override for the From header. Falls back to resolved fromAddress/user. */
  from?: string;
  /** Per-send Reply-To header. Falls back to the `email_reply_to` setting. */
  replyTo?: string;
  /** Attachments (e.g. ZUGFeRD hybrid PDF or XRechnung XML). */
  attachments?: Array<{ filename: string; content: Buffer | Uint8Array; contentType: string }>;
}

export type SendEmailResult =
  | { success: true }
  | {
      success: false;
      error: string;
      /** Only the main address was refused: someone in CC has the email. */
      cc_delivered?: true;
    };

export interface FallbackMailSender {
  /** Whether a message could be delivered now without an SMTP server. */
  isAvailable(): Promise<boolean>;
  /**
   * Deliver the message. Return null when this sender cannot take it, and the
   * send reports that SMTP is not configured, as it would without a fallback.
   */
  send(message: OutgoingEmail): Promise<SendEmailResult | null>;
}

let tenantSmtpResolver: TenantSmtpResolver | null = null;

/** An overlay registers this so per-request sends look up tenant SMTP. */
export function setTenantSmtpResolver(resolver: TenantSmtpResolver | null): void {
  tenantSmtpResolver = resolver;
  // Invalidate any cached transporters when the resolver changes.
  envTransporterPromise = null;
  tenantTransporterCache.clear();
}

let fallbackMailSender: FallbackMailSender | null = null;

/** A hosting deployment registers this to send for workspaces without SMTP. */
export function setFallbackMailSender(sender: FallbackMailSender | null): void {
  fallbackMailSender = sender;
}

/** One email a mail server ("smtp") or the fallback sender took, and how it went. */
export interface MailDelivery {
  via: "smtp" | "fallback";
  message: OutgoingEmail;
  result: SendEmailResult;
}

export type MailDeliveryListener = (delivery: MailDelivery) => void;

let mailDeliveryListener: MailDeliveryListener | null = null;

/** A hosting deployment registers this to log deliveries. It runs in the send's context. */
export function setMailDeliveryListener(listener: MailDeliveryListener | null): void {
  mailDeliveryListener = listener;
}

function reportDelivery(delivery: MailDelivery): void {
  try {
    mailDeliveryListener?.(delivery);
  } catch {
    // A log that fails must never fail the send it describes.
  }
}

// Process-wide cache for the env-based (self-hosted) transporter.
let envTransporterPromise: Promise<Transporter> | null = null;

// Tenant transporter cache. Key = JSON-stringified resolved config so a
// settings change naturally invalidates the entry on the next send.
const tenantTransporterCache = new Map<string, Promise<Transporter>>();

async function buildTransporter(cfg: ResolvedSmtp): Promise<Transporter> {
  const { default: nodemailer } = await import("nodemailer");
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    requireTLS: cfg.requireTLS,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
  });
}

function envSmtpConfig(): ResolvedSmtp | null {
  const env = getEnv();
  if (!env.SMTP_HOST) return null;
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    user: env.SMTP_USER || undefined,
    pass: env.SMTP_PASS || undefined,
    fromAddress: env.SMTP_FROM || env.SMTP_USER || undefined,
  };
}

async function resolveActiveSmtp(): Promise<ResolvedSmtp | null> {
  if (tenantSmtpResolver) {
    const tenantCfg = await tenantSmtpResolver();
    if (tenantCfg) return tenantCfg;
  }
  return envSmtpConfig();
}

async function getTransporterForActiveContext(): Promise<{
  transporter: Transporter;
  cfg: ResolvedSmtp;
} | null> {
  const cfg = await resolveActiveSmtp();
  if (!cfg) return null;

  // Self-hosted fast path: single env-based transporter cached globally.
  if (!tenantSmtpResolver) {
    if (!envTransporterPromise) envTransporterPromise = buildTransporter(cfg);
    return { transporter: await envTransporterPromise, cfg };
  }

  const cacheKey = JSON.stringify(cfg);
  let promise = tenantTransporterCache.get(cacheKey);
  if (!promise) {
    promise = buildTransporter(cfg);
    tenantTransporterCache.set(cacheKey, promise);
  }
  return { transporter: await promise, cfg };
}

export async function isEmailConfigured(): Promise<boolean> {
  const cfg = await resolveActiveSmtp();
  if (cfg) return true;
  return fallbackMailSender ? fallbackMailSender.isAvailable() : false;
}

export async function sendEmail(opts: OutgoingEmail): Promise<SendEmailResult> {
  const result = await getTransporterForActiveContext();
  if (!result) {
    const sent = fallbackMailSender ? await fallbackMailSender.send(opts) : null;
    if (sent) reportDelivery({ via: "fallback", message: opts, result: sent });
    return sent ?? { success: false, error: "SMTP is not configured" };
  }

  const { transporter, cfg } = result;
  // The name only joins a bare address: SMTP_FROM and a per-send From can be a
  // full sender ("Ada <ada@example.com>") already.
  const address = opts.from || cfg.fromAddress || cfg.user;
  const company = getSetting("company_name")?.trim();
  const name =
    cfg.fromName ||
    getSetting("email_from_name")?.trim() ||
    // What a new install is called until somebody fills in the company.
    (company === "My Company" ? undefined : company);
  const from = name && address && isEmailAddress(address) ? { name, address } : address;
  const replyTo = getSetting("email_reply_to")?.trim();

  let sent: SendEmailResult;
  try {
    const info = await transporter.sendMail({
      from,
      to: opts.to,
      cc: opts.cc?.length ? opts.cc : undefined,
      bcc: opts.bcc?.length ? opts.bcc : undefined,
      subject: opts.subject,
      html: opts.html,
      text: opts.text,
      replyTo: opts.replyTo || (replyTo && isEmailAddress(replyTo) ? replyTo : undefined),
      attachments: opts.attachments?.map((a) => ({
        filename: a.filename,
        content: Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content),
        contentType: a.contentType,
      })),
    });
    // A server can take the copies and still refuse the customer's address.
    const refused = ((info?.rejected ?? []) as Array<string | { address: string }>).map((r) =>
      (typeof r === "string" ? r : r.address).toLowerCase(),
    );
    sent = refused.some((address) => opts.to.toLowerCase().includes(address))
      ? {
          success: false,
          error: `The mail server refused ${opts.to}`,
          ...(opts.cc?.some((cc) => !refused.includes(cc.toLowerCase())) && { cc_delivered: true }),
        }
      : { success: true };
  } catch (err) {
    sent = { success: false, error: err instanceof Error ? err.message : "Failed to send email" };
  }
  reportDelivery({ via: "smtp", message: opts, result: sent });
  return sent;
}

export async function testConnection(): Promise<
  { success: true } | { success: false; error: string }
> {
  const result = await getTransporterForActiveContext();
  if (!result) return { success: false, error: "SMTP is not configured" };
  try {
    await result.transporter.verify();
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "SMTP connection failed" };
  }
}

/**
 * Drop the transporter cache. Call after the tenant updates SMTP settings so
 * the next send picks up the new credentials immediately.
 */
export function resetTransporter(): void {
  envTransporterPromise = null;
  tenantTransporterCache.clear();
}
