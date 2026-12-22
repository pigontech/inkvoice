import { Mail } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useCan } from "@/hooks/use-can";
import { useTranslation } from "@/i18n";
import { serverTime, toLocalIsoDate } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { sendError } from "@/lib/send-error";
import { INTERRUPTED, type SentStatement, unsentStatement } from "@/lib/statement-log";
import { formatDate } from "@/lib/utils";

const day = (timestamp: string) => formatDate(toLocalIsoDate(new Date(serverTime(timestamp))));

/** When a customer last got a statement, and the one that failed since, to send again. */
export function SentStatementsCard({
  customerId,
  log,
  canSend,
  onSent,
}: {
  customerId: string;
  log: SentStatement[];
  /** There is an address to send to. */
  canSend: boolean;
  onSent: () => void;
}) {
  const { t } = useTranslation();
  // Emailing the statement sends customer data out, like sending an invoice.
  const canEmail = useCan()("customers", "publish");
  const [sending, setSending] = useState(false);

  const last = log.find((row) => row.status === "sent");
  const failed = unsentStatement(log);
  if (!last && !failed) return null;

  const period = (row: SentStatement) =>
    `${formatDate(row.period_from)} - ${formatDate(row.period_to)}`;

  const sendAgain = async (row: SentStatement) => {
    setSending(true);
    try {
      await api.sendStatement(customerId, { from: row.period_from, to: row.period_to });
      toast.success(t("statements.sent"));
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setSending(false);
      onSent();
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{t("statements.log_title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {failed && (
          <div className="space-y-2 rounded-md border border-warning/30 bg-warning-soft p-3 text-warning">
            <p>
              {t(
                failed.error === INTERRUPTED
                  ? "statements.log_interrupted"
                  : "statements.log_failed",
                { period: period(failed) },
              )}
            </p>
            {failed.error && failed.error !== INTERRUPTED && (
              <p className="text-xs break-words">{sendError(failed.error, t)}</p>
            )}
            {canEmail && (
              <Button
                size="sm"
                variant="outline"
                className="text-foreground"
                disabled={sending || !canSend}
                onClick={() => sendAgain(failed)}
              >
                <Mail className="h-4 w-4" />
                {sending ? t("common.loading") : t("statements.send_again")}
              </Button>
            )}
          </div>
        )}
        {last && (
          <>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("statements.log_last_sent")}</span>
              <span className="text-right">{day(last.sent_at ?? last.created_at)}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("statements.periods")}</span>
              <span className="text-right">{period(last)}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("statements.log_sent_to")}</span>
              {/* One per line. */}
              <span className="text-right break-all whitespace-pre-line">
                {last.sent_to.split(", ").join("\n")}
              </span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
