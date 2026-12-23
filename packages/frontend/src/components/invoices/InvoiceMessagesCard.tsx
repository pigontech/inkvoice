import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { MessageList } from "@/components/invoices/MessageList";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import {
  type InvoiceMessage,
  MESSAGES_HASH,
  type MessageNotice,
  messageOutcome,
  noticeText,
  showsMessages,
} from "@/lib/invoice-messages";

/**
 * What the business and the customer wrote to each other about an invoice. Left
 * out while there is nothing to read and no portal to write to.
 */
export function InvoiceMessagesCard({
  invoiceId,
  canWrite,
}: {
  invoiceId: string;
  /** Others only read. */
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  // The bell and the email about a message lead here. The key is new on each visit.
  const { hash, key: visit } = useLocation();
  const wanted = hash === MESSAGES_HASH;
  const [messages, setMessages] = useState<InvoiceMessage[]>([]);
  const [notice, setNotice] = useState<MessageNotice | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  /** That the last message was saved but its email did not go out. */
  const [untold, setUntold] = useState("");
  const card = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.getInvoiceComments(invoiceId);
      setMessages(res.data);
      setNotice(res.notice);
      setState("ready");
    } catch {
      setState("failed");
    }
  }, [invoiceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another visit may be about a new message
  useEffect(() => {
    load();
  }, [load, wanted && visit]);

  const visible = state === "failed" || (notice !== null && showsMessages(messages, notice));

  // biome-ignore lint/correctness/useExhaustiveDependencies: each visit goes to the card again
  useEffect(() => {
    if (wanted && visible) card.current?.scrollIntoView({ block: "start" });
  }, [wanted, visible, visit]);

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setUntold("");
    try {
      const { data } = await api.postInvoiceComment(invoiceId, body);
      setMessages((earlier) => [...earlier, data]);
      setDraft("");
      const outcome = messageOutcome(data.email, notice?.to ?? "", t);
      if (outcome.untold) setUntold(outcome.text);
      else toast.success(outcome.text);
    } catch (err: unknown) {
      toast.error(t("invoice_messages.not_sent"), { description: formatApiError(err, t) });
    } finally {
      setSending(false);
    }
  };

  if (!visible) return null;

  return (
    <Card ref={card} id="messages" className="scroll-mt-4">
      <CardHeader>
        <CardTitle className="text-sm">{t("invoice_messages.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {messages.length > 0 ? (
          <MessageList
            messages={messages}
            customerLabel={t("invoice_messages.customer")}
            staffLabel={t("portal.staff")}
          />
        ) : state === "failed" ? (
          <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            <span className="text-destructive">{t("portal.messages_failed")}</span>
            <Button variant="outline" size="sm" onClick={load}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("invoice_messages.empty")}</p>
        )}
        {untold && (
          <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
            {untold}
          </p>
        )}
        {canWrite && notice && (
          <div className="space-y-2">
            <Textarea
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("portal.comment_placeholder")}
              aria-label={t("invoice_messages.field")}
              aria-describedby="message-notice"
              maxLength={4000}
            />
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <p
                id="message-notice"
                className="min-w-0 flex-1 basis-60 text-xs text-muted-foreground [overflow-wrap:anywhere]"
              >
                {noticeText(notice, t)}
              </p>
              <Button
                size="sm"
                className="ml-auto"
                onClick={send}
                disabled={sending || !draft.trim()}
              >
                {t(sending ? "invoice_messages.sending" : "portal.send")}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
