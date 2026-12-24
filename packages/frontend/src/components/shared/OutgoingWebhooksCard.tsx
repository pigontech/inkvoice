import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  KeyRound,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { RevealSecretDialog } from "@/components/shared/RevealSecretDialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { required, useFormValidation } from "@/hooks/use-form-validation";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { type TFunction, useTranslation } from "@/i18n";
import { serverTime } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { formatRelativeTime } from "@/lib/format-relative";

interface Webhook {
  id: string;
  name: string;
  url: string;
  events: string;
  preset: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface Delivery {
  id: string;
  webhook_id: string;
  event_type: string;
  payload: string | null;
  status_code: number | null;
  response_body: string | null;
  error_message: string | null;
  attempt_count: number;
  created_at: string;
  status: "pending" | "delivered" | "failed";
  next_attempt_at: string | null;
}

const SLACK_HINT = "https://hooks.slack.com/services/T…/B…/…";

/** A full http(s) address, as the server requires. */
function isWebAddress(text: string): boolean {
  try {
    const u = new URL(text);
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname;
  } catch {
    return false;
  }
}

const EVENT_LABELS: Record<string, string> = {
  "invoice.created": "webhooks.event_invoice_created",
  "invoice.sent": "webhooks.event_invoice_sent",
  "invoice.viewed": "webhooks.event_invoice_viewed",
  "invoice.paid": "webhooks.event_invoice_paid",
  "invoice.overdue": "webhooks.event_invoice_overdue",
  "invoice.voided": "webhooks.event_invoice_voided",
  "invoice.auto_bill_failed": "webhooks.event_invoice_auto_bill_failed",
  "payment.received": "webhooks.event_payment_received",
  "quote.accepted": "webhooks.event_quote_accepted",
  "quote.rejected": "webhooks.event_quote_rejected",
  "customer.created": "webhooks.event_customer_created",
  "einvoice.transmitted": "webhooks.event_einvoice_transmitted",
  "einvoice.delivered": "webhooks.event_einvoice_delivered",
  "einvoice.rejected": "webhooks.event_einvoice_rejected",
  "einvoice.failed": "webhooks.event_einvoice_failed",
  "einvoice.received": "webhooks.event_einvoice_received",
  "webhook.test": "webhooks.event_webhook_test",
};

/** Events in the order of an invoice's life; ones this list doesn't know go last. */
function byLifecycle(a: string, b: string): number {
  const order = Object.keys(EVENT_LABELS);
  const rank = (e: string) => (order.includes(e) ? order.indexOf(e) : order.length);
  return rank(a) - rank(b);
}

/** An event's name for people; its id (invoice.paid) for one this list doesn't know. */
function eventLabel(event: string, t: TFunction): string {
  const key = EVENT_LABELS[event];
  return key ? t(key) : event;
}

function parseEvents(s: string): string[] {
  try {
    return JSON.parse(s) as string[];
  } catch {
    return [];
  }
}

export function OutgoingWebhooksCard() {
  const { t } = useTranslation();
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const [availableEvents, setAvailableEvents] = useState<string[]>([]);
  const [editing, setEditing] = useState<Webhook | null>(null);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [renewingId, setRenewingId] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  // Bumped after a test send, so the open delivery list loads it.
  const [deliveriesVersion, setDeliveriesVersion] = useState(0);

  const fetchWebhooks = useCallback(async () => {
    try {
      const [list, ev] = await Promise.all([
        api.listOutgoingWebhooks(),
        api.listOutgoingWebhookEvents(),
      ]);
      setWebhooks(list.data ?? []);
      setAvailableEvents([...(ev.data?.events ?? [])].sort(byLifecycle));
    } catch (err) {
      toast.error(formatApiError(err, t));
    }
  }, [t]);

  useEffect(() => {
    fetchWebhooks();
  }, [fetchWebhooks]);

  const handleSave = async (data: {
    name: string;
    url: string;
    events: string[];
    preset: string;
    is_active: boolean;
  }) => {
    try {
      if (editing) {
        await api.updateOutgoingWebhook(editing.id, data);
        toast.success(t("webhooks.updated"));
      } else {
        const { data: created } = await api.createOutgoingWebhook(data);
        toast.success(t("webhooks.created"));
        // Slack checks no signature.
        if (data.preset !== "slack") setSecret(created.secret);
      }
      await fetchWebhooks();
      setEditing(null);
      setCreating(false);
    } catch (err) {
      toast.error(formatApiError(err, t));
    }
  };

  const renewSecret = async (id: string) => {
    try {
      const { data } = await api.renewOutgoingWebhookSecret(id);
      setSecret(data.secret);
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setRenewingId(null);
    }
  };

  const sendTest = async (id: string) => {
    setTestingId(id);
    try {
      const { data } = await api.testOutgoingWebhook(id);
      const status = data.status_code;
      if (status !== null && status >= 200 && status < 300) {
        toast.success(t("webhooks.test_delivered", { status }));
      } else {
        toast.error(
          t("webhooks.test_failed", {
            reason: data.error_message || (status === null ? "" : `HTTP ${status}`),
          }),
        );
      }
      setExpandedId(id);
      setDeliveriesVersion((v) => v + 1);
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteOutgoingWebhook(id);
      toast.success(t("webhooks.deleted"));
      await fetchWebhooks();
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-sm">{t("webhooks.title")}</CardTitle>
          {/* Full width under the title and button, so it stays readable on phones. */}
          <CardDescription className="col-span-2">{t("webhooks.info")}</CardDescription>
          <CardAction className="row-span-1">
            <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
              <Plus /> {t("webhooks.add")}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {webhooks.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("webhooks.empty")}</p>
          ) : (
            <ul className="space-y-2">
              {webhooks.map((w) => (
                <li
                  key={w.id}
                  className="rounded-md border border-border bg-background/50 overflow-hidden"
                >
                  <div className="flex items-center justify-between gap-3 p-3">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expandedId === w.id ? null : w.id)}
                      className="flex items-start gap-2 flex-1 min-w-0 text-left"
                      aria-expanded={expandedId === w.id}
                    >
                      {expandedId === w.id ? (
                        <ChevronDown className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium truncate">{w.name}</span>
                          {w.preset === "slack" && (
                            <span className="text-[11px] rounded bg-done-soft text-done px-1.5 py-0.5">
                              Slack
                            </span>
                          )}
                          {!w.is_active && (
                            <span className="text-[11px] text-muted-foreground border border-border rounded px-1 py-0.5">
                              {t("common.inactive")}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground truncate font-mono">
                          {w.url}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {parseEvents(w.events)
                            .sort(byLifecycle)
                            .map((e) => eventLabel(e, t))
                            .join(", ") || t("webhooks.no_events")}
                        </div>
                      </div>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={testingId === w.id}
                        onClick={() => sendTest(w.id)}
                        title={t("webhooks.send_test_hint")}
                      >
                        <Send /> <span className="max-sm:sr-only">{t("webhooks.send_test")}</span>
                      </Button>
                      {w.preset !== "slack" && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => setRenewingId(w.id)}
                          aria-label={t("webhooks.secret_new")}
                          title={t("webhooks.secret_new")}
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => setEditing(w)}
                        aria-label={t("common.edit")}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => setDeletingId(w.id)}
                        aria-label={t("common.delete")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                  {expandedId === w.id && (
                    <DeliveryList webhookId={w.id} version={deliveriesVersion} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {(creating || editing) && (
        <WebhookDialog
          webhook={editing}
          availableEvents={availableEvents}
          open={creating || editing !== null}
          onOpenChange={(o) => {
            if (!o) {
              setCreating(false);
              setEditing(null);
            }
          }}
          onSave={handleSave}
        />
      )}

      <ConfirmDialog
        open={renewingId !== null}
        onOpenChange={(o) => {
          if (!o) setRenewingId(null);
        }}
        title={t("webhooks.secret_new_title")}
        description={t("webhooks.secret_new_body")}
        confirmLabel={t("webhooks.secret_new")}
        onConfirm={() => {
          if (renewingId) renewSecret(renewingId);
        }}
      />

      <RevealSecretDialog
        value={secret}
        title={t("webhooks.secret_title")}
        warning={t("webhooks.secret_warning")}
        onClose={() => setSecret(null)}
      />

      <ConfirmDialog
        open={deletingId !== null}
        onOpenChange={(o) => {
          if (!o) setDeletingId(null);
        }}
        title={t("webhooks.confirm_delete_title")}
        description={t("webhooks.confirm_delete_body")}
        variant="destructive"
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          if (deletingId) handleDelete(deletingId);
        }}
      />
    </>
  );
}

/** "in 5 min.", in the language of the interface. */
function timeUntil(timestamp: number, language: string): string {
  const minutes = Math.max(1, Math.round((timestamp - Date.now()) / 60_000));
  const format = new Intl.RelativeTimeFormat(language, { style: "short" });
  return minutes < 60
    ? format.format(minutes, "minute")
    : format.format(Math.round(minutes / 60), "hour");
}

function DeliveryList({ webhookId, version }: { webhookId: string; version: number }) {
  const { t, language } = useTranslation();
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState<string | null>(null);

  const fetch = useCallback(async () => {
    try {
      const res = await api.listWebhookDeliveries(webhookId, 25);
      setDeliveries(res.data ?? []);
    } finally {
      setLoading(false);
    }
  }, [webhookId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a reload after a test send
  useEffect(() => {
    fetch();
  }, [fetch, version]);

  const retry = async (id: string) => {
    setRetrying(id);
    try {
      await api.retryWebhookDelivery(id);
      await fetch();
      toast.success(t("webhooks.delivery_retried"));
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setRetrying(null);
    }
  };

  return (
    <div className="border-t border-border bg-muted/30 p-3 max-h-72 overflow-auto">
      <div className="text-xs font-medium text-muted-foreground mb-2">
        {t("webhooks.recent_deliveries")}
      </div>
      {loading ? (
        <div className="text-xs text-muted-foreground">{t("common.loading")}</div>
      ) : deliveries.length === 0 ? (
        <div className="text-xs text-muted-foreground">{t("webhooks.no_deliveries")}</div>
      ) : (
        <ul className="space-y-1">
          {deliveries.map((d) => {
            return (
              <li
                key={d.id}
                className="flex items-center gap-2 text-xs py-1 border-b border-border/50 last:border-b-0"
              >
                {d.status === "delivered" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />
                ) : d.status === "pending" ? (
                  <Clock className="h-3.5 w-3.5 text-warning shrink-0" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-destructive shrink-0" />
                )}
                <span className="font-mono tabular-nums w-12 shrink-0">{d.status_code ?? "—"}</span>
                <div className="min-w-0 flex-1 sm:flex sm:gap-2">
                  <p className="shrink-0 font-medium sm:w-40" title={d.event_type}>
                    {eventLabel(d.event_type, t)}
                  </p>
                  <p className="min-w-0 break-words text-muted-foreground">
                    {[
                      d.error_message ||
                        d.response_body?.slice(0, 80) ||
                        (d.status === "delivered" ? "OK" : ""),
                      d.attempt_count > 1 && t("webhooks.attempts", { count: d.attempt_count }),
                      d.status === "pending" &&
                        d.next_attempt_at &&
                        t("webhooks.next_attempt", {
                          when: timeUntil(serverTime(d.next_attempt_at), language),
                        }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <span className="text-muted-foreground shrink-0">
                  {formatRelativeTime(serverTime(d.created_at), t)}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="h-6 w-6 shrink-0"
                  disabled={retrying === d.id}
                  onClick={() => retry(d.id)}
                  aria-label={t("webhooks.retry")}
                >
                  <RotateCcw className="h-3 w-3" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function WebhookDialog({
  webhook,
  availableEvents,
  open,
  onOpenChange,
  onSave,
}: {
  webhook: Webhook | null;
  availableEvents: string[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (data: {
    name: string;
    url: string;
    events: string[];
    preset: string;
    is_active: boolean;
  }) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(webhook?.name ?? "");
  const [url, setUrl] = useState(webhook?.url ?? "");
  const [preset, setPreset] = useState(webhook?.preset ?? "generic");
  const [active, setActive] = useState(webhook ? !!webhook.is_active : true);
  const [events, setEvents] = useState<string[]>(
    webhook ? parseEvents(webhook.events) : ["invoice.paid"],
  );
  const [saving, setSaving] = useState(false);
  const { dirty } = useDirty({ name, url, preset, active, events });
  type Fields = { name: string; url: string; events: string[] };
  const check = useFormValidation<Fields>({
    name: [required(t("validation.required", { field: t("webhooks.field_name") }))],
    url: [
      required(t("validation.required", { field: t("webhooks.field_url") })),
      (v) => (isWebAddress(v) ? undefined : t("validation.invalid_url")),
    ],
    events: [(v) => (v.length > 0 ? undefined : t("webhooks.events_required"))],
  });
  const fields = (next: Partial<Fields> = {}): Fields => {
    const all = { name, url, events, ...next };
    return { name: all.name.trim(), url: all.url.trim(), events: all.events };
  };

  useEffect(() => {
    setName(webhook?.name ?? "");
    setUrl(webhook?.url ?? "");
    setPreset(webhook?.preset ?? "generic");
    setActive(webhook ? !!webhook.is_active : true);
    setEvents(webhook ? parseEvents(webhook.events) : ["invoice.paid"]);
  }, [webhook]);

  const toggleEvent = (e: string) => {
    const next = events.includes(e) ? events.filter((x) => x !== e) : [...events, e];
    setEvents(next);
    check.onChange("events", fields({ events: next }));
  };

  const changeUrl = (next: string) => {
    setUrl(next);
    check.onChange("url", fields({ url: next }));
  };

  const submit = async () => {
    if (!check.validateAll(fields())) return;
    setSaving(true);
    try {
      await onSave({ name: name.trim(), url: url.trim(), events, preset, is_active: active });
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={dirty && !saving}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{webhook ? t("webhooks.edit_title") : t("webhooks.add_title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <FormField label={t("webhooks.field_name")} error={check.getError("name")} required>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                check.onChange("name", fields({ name: e.target.value }));
              }}
              placeholder={t("webhooks.name_placeholder")}
            />
          </FormField>
          <FormField label={t("webhooks.field_preset")}>
            <NativeSelect
              value={preset}
              onChange={(e) => {
                setPreset(e.target.value);
                if (e.target.value === "slack" && !url) changeUrl(SLACK_HINT);
              }}
            >
              <option value="generic">{t("webhooks.preset_generic")}</option>
              <option value="slack">{t("webhooks.preset_slack")}</option>
            </NativeSelect>
          </FormField>
          <FormField
            label={t("webhooks.field_url")}
            hint={preset === "slack" ? t("webhooks.slack_url_hint") : t("webhooks.url_hint")}
            error={check.getError("url")}
            required
          >
            <Input
              type="url"
              value={url}
              onChange={(e) => changeUrl(e.target.value)}
              placeholder={preset === "slack" ? SLACK_HINT : "https://example.com/webhook"}
            />
          </FormField>
          <FormField
            label={t("webhooks.field_events")}
            error={check.getError("events")}
            required
            group
          >
            <div className="grid gap-1.5 sm:grid-cols-2">
              {availableEvents.map((e) => (
                <label
                  key={e}
                  className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm cursor-pointer ${
                    events.includes(e)
                      ? "border-primary bg-primary/5"
                      : "border-border bg-background"
                  }`}
                >
                  <Checkbox checked={events.includes(e)} onCheckedChange={() => toggleEvent(e)} />
                  <span className="min-w-0 flex-1">
                    <span className="block">{eventLabel(e, t)}</span>
                    <code className="block truncate font-mono text-[11px] text-muted-foreground">
                      {e}
                    </code>
                  </span>
                </label>
              ))}
            </div>
          </FormField>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={active} onCheckedChange={setActive} />
            {t("webhooks.field_active")}
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={submit} disabled={saving}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
