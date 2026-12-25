import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { copyText } from "@/lib/copy-text";
import { cn } from "@/lib/utils";

interface CopyButtonProps {
  /** What goes on the clipboard. */
  value: string;
  /** Names the button for screen readers, such as "Copy webhook URL". */
  label?: string;
  className?: string;
}

/** A small icon button that copies a value and shows a check for a moment. */
export function CopyButton({ value, label, className }: CopyButtonProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className={cn("shrink-0 text-muted-foreground", className)}
      aria-label={label ?? t("common.copy")}
      title={label ?? t("common.copy")}
      onClick={async () => {
        try {
          await copyText(value);
          setCopied(true);
        } catch {
          toast.error(t("common.copy_failed"));
        }
      }}
    >
      {copied ? <Check className="text-success" /> : <Copy />}
    </Button>
  );
}
