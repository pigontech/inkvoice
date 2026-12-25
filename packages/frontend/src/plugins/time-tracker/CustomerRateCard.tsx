// A customer's hourly rate, on the customer page while the plugin is on.

import { Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useSlotCustomer } from "@/components/layout/slot-registry";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";
import { usePluginsStore } from "../use-plugins.store";
import { type TtCustomerRate, ttApi } from "./api";
import { IconAction } from "./shared";

export function CustomerRateCard() {
  const { t } = useTranslation();
  const customerId = useSlotCustomer();
  const isAdmin = useAuthStore((s) => !!s.user?.is_admin);
  const enabled = usePluginsStore((s) => s.enabled.includes("time-tracker"));
  const ensureFetched = usePluginsStore((s) => s.ensureFetched);
  const [current, setCurrent] = useState<TtCustomerRate | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    ensureFetched();
  }, [ensureFetched]);

  useEffect(() => {
    setCurrent(null);
    if (!enabled || !customerId) return;
    let stale = false;
    ttApi
      .customerRate(customerId)
      .then((r) => !stale && setCurrent(r))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [enabled, customerId]);

  if (!enabled || !current || (current.rate === null && !isAdmin)) return null;
  const stored = current.rate === null ? "" : String(current.rate);

  const save = async () => {
    setSaving(true);
    try {
      setCurrent(await ttApi.setCustomerRate(current.customer_id, text ? Number(text) : null));
      setOpen(false);
      toast.success(t("time_tracker.saved"));
    } catch (e) {
      toast.error(formatApiError(e, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle className="text-sm">{t("time_tracker.rate")}</CardTitle>
        {isAdmin && (
          <CardAction>
            <IconAction
              label={t("time_tracker.edit_rate")}
              onClick={() => {
                setText(stored);
                setOpen(true);
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </IconAction>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        <p className="font-medium tabular-nums">
          {current.rate === null
            ? t("time_tracker.no_rate")
            : `${formatCurrency(current.rate, current.currency)}/h`}
        </p>
        <p className="text-xs text-muted-foreground">{t("time_tracker.customer_rate_hint")}</p>
      </CardContent>

      <FormDialog open={open} onOpenChange={setOpen} dirty={text !== stored && !saving}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("time_tracker.edit_rate")}</DialogTitle>
          </DialogHeader>
          <FormField label={t("time_tracker.rate")} hint={t("time_tracker.customer_rate_hint")}>
            <MoneyInput
              currency={current.currency}
              value={text}
              min={0}
              onValueChange={(v) => setText(String(v))}
              onEmpty={() => setText("")}
            />
          </FormField>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={save} disabled={saving}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </FormDialog>
    </Card>
  );
}
