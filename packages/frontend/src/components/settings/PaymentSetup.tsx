import { ChevronRight, ExternalLink } from "lucide-react";
import { CopyButton } from "@/components/shared/CopyButton";
import { Badge } from "@/components/ui/badge";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

/** Whether a payment provider's keys are set on the server. */
export function KeysBadge({ configured }: { configured: boolean }) {
  const { t } = useTranslation();
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1.5",
        configured ? "border-success/30 text-success" : "border-warning/30 text-warning",
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", configured ? "bg-success" : "bg-warning")}
      />
      {configured ? t("settings.keys_found") : t("settings.keys_missing")}
    </Badge>
  );
}

/** One value to copy, such as an environment variable or a webhook URL. */
function CopyRow({ value }: { value: string }) {
  const { t } = useTranslation();
  return (
    <li className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-muted/40 py-0.5 pr-0.5 pl-2">
      <code className="truncate font-mono text-xs">{value}</code>
      <CopyButton value={value} label={t("settings.copy_value", { value })} />
    </li>
  );
}

interface SetupBlockProps {
  /** Starts open, as when the keys are missing. */
  open: boolean;
  /** Left out where an overlay holds the keys instead of the environment. */
  envVars?: string[];
  /** Left out where an overlay shows its own webhook URL. */
  webhookUrl?: string;
  events: string[];
  docsHref?: string;
}

/** How to set a payment provider up: its variables, webhook URL and events, each to copy. */
export function SetupBlock({ open, envVars, webhookUrl, events, docsHref }: SetupBlockProps) {
  const { t } = useTranslation();
  return (
    <details open={open} className="group rounded-md border border-border">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground transition-transform group-open:rotate-90"
        />
        {t("settings.payment_setup")}
      </summary>
      <div className="space-y-3 border-t border-border px-3 py-3">
        {envVars && (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold">{t("settings.payment_setup_env")}</p>
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {envVars.map((name) => (
                <CopyRow key={name} value={name} />
              ))}
            </ul>
          </div>
        )}
        {webhookUrl && (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold">{t("settings.payment_setup_webhook_url")}</p>
            <ul>
              <CopyRow value={webhookUrl} />
            </ul>
          </div>
        )}
        <div className="space-y-1.5">
          <p className="text-xs font-semibold">{t("settings.payment_setup_events")}</p>
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {events.map((event) => (
              <CopyRow key={event} value={event} />
            ))}
          </ul>
        </div>
        {docsHref && (
          <a
            href={docsHref}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            {t("settings.payment_setup_guide")}
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        )}
      </div>
    </details>
  );
}
