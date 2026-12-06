import { MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { FormDialog } from "@/components/shared/FormDialog";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";

/** Fired on window to open the feedback dialog. */
export const FEEDBACK_OPEN_EVENT = "inkvoice:open-feedback";

/** Opens the feedback dialog, for example from the account menu. */
export function openFeedback() {
  window.dispatchEvent(new Event(FEEDBACK_OPEN_EVENT));
}

/**
 * The feedback dialog, with a floating button from tablet width up. Phones
 * reach it from the account menu instead, so nothing covers the forms; the
 * button moves above a bottom bar while one is shown.
 */
export function FeedbackButton() {
  const { t } = useTranslation();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(FEEDBACK_OPEN_EVENT, show);
    return () => window.removeEventListener(FEEDBACK_OPEN_EVENT, show);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (!trimmed) {
      toast.error(t("feedback.too_short"));
      return;
    }
    setSubmitting(true);
    try {
      await api.submitFeedback({ message: trimmed, page_url: location.pathname });
      toast.success(t("feedback.success"));
      setMessage("");
      setOpen(false);
    } catch {
      toast.error(t("feedback.error"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("feedback.button")}
        className="fixed right-4 bottom-4 z-40 h-10 gap-2 rounded-md shadow-md max-md:hidden in-data-bottom-bar:bottom-20"
      >
        <MessageSquare className="h-4 w-4" />
        {t("feedback.button")}
      </Button>

      <FormDialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setMessage("");
        }}
        dirty={message.trim() !== "" && !submitting}
      >
        <DialogContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{t("feedback.title")}</DialogTitle>
              <DialogDescription>{t("feedback.description")}</DialogDescription>
            </DialogHeader>
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={t("feedback.placeholder")}
              aria-label={t("feedback.message_label")}
              rows={5}
              maxLength={5000}
              autoFocus
              required
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setOpen(false);
                  setMessage("");
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={submitting || !message.trim()}>
                {submitting ? t("feedback.submitting") : t("feedback.submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </FormDialog>
    </>
  );
}
