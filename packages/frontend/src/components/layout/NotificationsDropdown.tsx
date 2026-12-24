import { Bell, Check } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { useInvoiceNumberLabel } from "@/components/invoices/InvoiceNumber";
import { headerIconButton } from "@/components/layout/header-icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { type ActivityEntry, activityActor, activityMetadata, chosenOptions } from "@/lib/activity";
import { serverTime } from "@/lib/date";
import { formatRelativeTime } from "@/lib/format-relative";
import {
  isUnread,
  NOTIFICATION_QUERY,
  notificationLabel,
  notificationPath,
} from "@/lib/notifications";

const POLL_INTERVAL = 60_000;

export function NotificationsDropdown() {
  const { t } = useTranslation();
  const plural = usePlural();
  const numberLabel = useInvoiceNumberLabel();
  const navigate = useNavigate();
  const [items, setItems] = useState<ActivityEntry[]>([]);
  // Persist per-user "last read" timestamp so the unread badge survives reloads.
  const [lastReadAt, setLastReadAt] = usePersistentState<string>(
    "inkvoice-notifications-last-read",
    "1970-01-01T00:00:00Z",
  );

  const fetchItems = useCallback(async () => {
    try {
      const res = await api.listActivity(NOTIFICATION_QUERY);
      setItems(res.data?.items ?? []);
    } catch {
      // Polling failure isn't worth surfacing to the user.
    }
  }, []);

  useEffect(() => {
    fetchItems();
    const id = setInterval(fetchItems, POLL_INTERVAL);
    return () => clearInterval(id);
  }, [fetchItems]);

  const unreadCount = useMemo(
    () => items.filter((i) => isUnread(i.created_at, lastReadAt)).length,
    [items, lastReadAt],
  );

  const markAllRead = () => {
    setLastReadAt(new Date().toISOString());
  };

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open && unreadCount > 0) markAllRead();
      }}
    >
      <DropdownMenuTrigger className={headerIconButton} aria-label={t("notifications.aria_label")}>
        <Bell />
        {unreadCount > 0 && (
          // A corner badge, so the button keeps the size of the header's other icon buttons.
          <span
            role="status"
            className="absolute -top-1.5 -right-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] leading-4 font-semibold text-brand-foreground ring-2 ring-card"
            aria-label={plural("notifications.unread_count", unreadCount)}
          >
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <div className="px-2 py-1 flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground">
            {t("notifications.title")}
          </span>
          {items.length > 0 && (
            <button
              type="button"
              onClick={markAllRead}
              className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
            >
              <Check className="h-3 w-3" /> {t("notifications.mark_read")}
            </button>
          )}
        </div>
        <DropdownMenuSeparator />
        {items.length === 0 ? (
          <div className="px-3 py-6 text-xs text-center text-muted-foreground">
            {t("notifications.empty")}
          </div>
        ) : (
          items.map((item) => {
            const meta = activityMetadata(item);
            const unread = isUnread(item.created_at, lastReadAt);
            const path = notificationPath(item);
            const number = meta.invoice_number ?? meta.quote_number;
            const name = activityActor(item, t);
            // A message already says who wrote it.
            const named = item.action === "portal_comment";
            const detail = typeof meta.preview === "string" ? meta.preview : chosenOptions(meta, t);
            return (
              <DropdownMenuItem
                key={item.id}
                onClick={() => path && navigate(path)}
                className="flex items-start gap-2 py-2"
              >
                <span
                  className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                    unread ? "bg-brand" : "bg-transparent"
                  }`}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] leading-snug">
                    <span className="font-medium">{t(notificationLabel(item), { name })}</span>
                    {typeof number === "string" && (
                      <span className="text-muted-foreground"> · {numberLabel(number)}</span>
                    )}
                  </div>
                  {detail && (
                    <div className="text-[11px] text-muted-foreground line-clamp-1 mt-0.5">
                      {detail}
                    </div>
                  )}
                  {meta.unconfirmed === true && (
                    <div className="text-[11px] text-warning mt-0.5">
                      {t("notifications.quote_unconfirmed")}
                    </div>
                  )}
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {item.user_name && !named ? `${name} · ` : ""}
                    {formatRelativeTime(serverTime(item.created_at), t)}
                  </div>
                </div>
              </DropdownMenuItem>
            );
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
