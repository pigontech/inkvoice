import type { TFunction } from "@/i18n";
import { serverTime } from "@/lib/date";
import { invoiceNumberLabel } from "@/lib/invoice-number";
import { settingNames } from "@/lib/setting-names";
import { formatCurrency, formatDate, formatNumber, getCurrentLocale } from "@/lib/utils";

export interface ActivityEntry {
  id: string;
  user_id: string | null;
  user_name: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: string | null;
  created_at: string;
}

type Metadata = Record<string, unknown>;

export function activityMetadata(entry: Pick<ActivityEntry, "metadata">): Metadata {
  if (!entry.metadata) return {};
  try {
    return (JSON.parse(entry.metadata) as Metadata | null) ?? {};
  } catch {
    return {};
  }
}

/** "write_off_undone" as "Write off undone", for what has no text of its own. */
function words(value: string): string {
  const text = value.replace(/[-_]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Subject = Pick<ActivityEntry, "resource_type"> & Partial<Pick<ActivityEntry, "metadata">>;

/** What an entry is about. A pro forma invoice is kept with the quotes, and its entries say so. */
export function activitySubject({ resource_type, metadata = null }: Subject): string {
  return resource_type === "quote" && activityMetadata({ metadata }).kind === "proforma"
    ? "proforma"
    : resource_type;
}

/** The kind of record an entry is about, such as "Invoice". */
export function activityKind(subject: string, t: TFunction): string {
  const key = `activity.kind.${subject}`;
  const text = t(key);
  return text === key ? words(subject) : text;
}

/** What happened, such as "Invoice sent". An action without a text is named from its code. */
export function activityLabel(
  entry: Subject & Pick<ActivityEntry, "action">,
  t: TFunction,
): string {
  const subject = activitySubject(entry);
  const key = `activity.log.${subject}_${entry.action}`;
  const text = t(key);
  return text === key ? `${activityKind(subject, t)}: ${words(entry.action)}` : text;
}

/**
 * Who did it. The server writes "Client" and "System" in English where no user
 * did it; a user of that name keeps it, and so does a customer in the portal.
 */
export function activityActor(
  { user_id, user_name }: Pick<ActivityEntry, "user_id" | "user_name">,
  t: TFunction,
): string {
  if (!user_id && user_name === "Client") return t("activity.actor_client");
  if (!user_name || (!user_id && user_name === "System")) return t("activity.actor_system");
  return user_name;
}

/** What names the record: its number or name, or the start of its id when the entry has neither. */
function recordName(entry: ActivityEntry, meta: Metadata, t: TFunction): string | null {
  const { invoice_number, changed } = meta;
  if (entry.resource_type === "settings" && Array.isArray(changed)) return settingNames(changed, t);
  const names = [
    typeof invoice_number === "string" && invoiceNumberLabel(invoice_number, t),
    meta.quote_number,
    meta.customer_name,
    meta.product_name,
    meta.vendor,
    meta.target_username,
    meta.fileName,
    meta.identifier,
    entry.resource_type === "custom_field" && meta.label,
  ];
  const name = names.find((n): n is string => typeof n === "string" && n !== "");
  if (name) return name;
  // A user's own entry, such as a sign-in, already names them.
  if (entry.resource_type === "user") return null;
  return entry.resource_id?.slice(0, 8) ?? null;
}

/** What the customer took of an accepted quote; null when it had no options. */
export function chosenOptions({ chosen_options }: Metadata, t: TFunction): string | null {
  if (!Array.isArray(chosen_options)) return null;
  return chosen_options.join(", ") || t("quotes.no_option_taken");
}

/** The record an entry is about and what else it says, such as "INV-0012 · contract.pdf". */
export function activityDetail(
  entry: ActivityEntry,
  t: TFunction,
  plural: (key: string, count: number) => string,
): string {
  const meta = activityMetadata(entry);
  const parts = [recordName(entry, meta, t)];
  const { currency, from, to, amount, file, count, created, invoices } = meta;
  const rate = (value: number, digits = 6) =>
    formatNumber(value, { maximumFractionDigits: digits });
  if (typeof file === "string") parts.push(file);
  parts.push(chosenOptions(meta, t));
  if (meta.unconfirmed === true) parts.push(t("notifications.quote_unconfirmed"));
  // The reporting currency changed.
  if (typeof from === "string" && typeof to === "string" && typeof meta.rate === "number") {
    parts.push(`${from} → ${to}`, `1 ${from} = ${rate(meta.rate, 10)} ${to}`);
  }
  if (typeof currency === "string" && typeof to === "number") {
    parts.push(`${currency} ${typeof from === "number" ? `${rate(from)} → ` : ""}${rate(to)}`);
  } else if (typeof currency === "string" && typeof amount === "number") {
    parts.push(formatCurrency(amount, currency));
  }
  const number = [count, created, invoices].find((n) => typeof n === "number");
  if (entry.resource_type === "invoice" && typeof number === "number") {
    parts.push(plural("invoices.invoice_count", number));
  }
  // What a schedule added at once after a break.
  if (entry.resource_type === "expense" && typeof number === "number") {
    parts.push(plural("expenses.expense_count", number));
  }
  return parts.filter(Boolean).join(" · ");
}

/** When it happened, in the date format from Settings and the time of the interface language. */
export function activityTime(createdAt: string): string {
  const at = new Date(serverTime(createdAt));
  if (Number.isNaN(at.getTime())) return createdAt;
  const time = at.toLocaleTimeString(getCurrentLocale(), { hour: "2-digit", minute: "2-digit" });
  return `${formatDate(at.toISOString())} ${time}`;
}
