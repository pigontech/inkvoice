import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";

/** Shows a secret the server keeps to itself from now on. Closed while there is none. */
export function RevealSecretDialog({
  value,
  title,
  warning,
  onClose,
}: {
  value: string | null;
  title: string;
  warning: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(formatApiError(new Error("clipboard"), t));
    }
  };

  return (
    <Dialog
      open={value !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-3">
          <p className="text-sm text-warning">{warning}</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 min-w-0 truncate rounded-md border border-border bg-muted px-3 py-2 text-xs font-mono">
              {value}
            </code>
            <Button size="sm" variant="outline" onClick={copy}>
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 mr-1.5" /> {t("api_tokens.copied")}
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 mr-1.5" /> {t("api_tokens.copy")}
                </>
              )}
            </Button>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>{t("api_tokens.done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
