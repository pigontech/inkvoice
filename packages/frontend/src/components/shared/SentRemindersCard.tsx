import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useTranslation } from "@/i18n";
import { serverTime, toLocalIsoDate } from "@/lib/date";
import { sendError } from "@/lib/send-error";
import { INTERRUPTED } from "@/lib/statement-log";
import { formatDate } from "@/lib/utils";

/** A reminder as the API lists it, newest first. */
interface SentReminder {
  id: string;
  rule_name: string | null;
  status: "sending" | "sent" | "failed";
  sent_at: string | null;
  /** Quotes only: when it was first tried. */
  created_at?: string;
  /** Quotes only: the addresses, separated by commas. */
  sent_to?: string;
  /** Why it failed, on a quote and on an invoice. */
  error?: string | null;
  error_message?: string | null;
}

const day = (timestamp: string) => formatDate(toLocalIsoDate(new Date(serverTime(timestamp))));

/** The automatic reminders a customer got about an invoice or a quote, once there are any. */
export function SentRemindersCard({ about, id }: { about: "invoice" | "quote"; id: string }) {
  const { t } = useTranslation();
  const [log, setLog] = useState<SentReminder[]>([]);

  useEffect(() => {
    let cancelled = false;
    setLog([]);
    (about === "quote" ? api.getQuoteReminders(id) : api.getInvoiceReminders(id))
      .then((res) => {
        if (!cancelled) setLog(res.data ?? []);
      })
      .catch(() => {
        // The page is complete without this list.
      });
    return () => {
      cancelled = true;
    };
  }, [about, id]);

  const reminders = log.filter((row) => row.status !== "sending");
  if (!reminders.length) return null;

  const failure = (row: SentReminder) => {
    const error = row.error ?? row.error_message ?? "";
    return error === INTERRUPTED
      ? t("reminder_rules.log_interrupted")
      : t("reminder_rules.log_failed", { error: sendError(error, t) });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{t("reminder_rules.log_title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-3 text-sm">
          {reminders.map((row) => {
            const when = row.sent_at ?? row.created_at;
            return (
              <li key={row.id} className="flex justify-between gap-4">
                <div className="min-w-0">
                  <p className="break-words">{row.rule_name}</p>
                  {row.sent_to && (
                    <p className="text-xs break-words text-muted-foreground">{row.sent_to}</p>
                  )}
                  {row.status === "failed" && (
                    <p className="text-xs break-words text-destructive">{failure(row)}</p>
                  )}
                </div>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {when && day(when)}
                </span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
