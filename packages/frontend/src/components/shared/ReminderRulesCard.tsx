import { Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { TokenChips } from "@/components/shared/TokenChips";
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
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { required, useFormValidation } from "@/hooks/use-form-validation";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { addDaysIso, todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency, formatDate } from "@/lib/utils";

interface ReminderRule {
  id: string;
  name: string;
  days_offset: number;
  type: "before_due" | "on_due" | "after_due";
  view_condition: ViewCondition;
  email_subject: string;
  email_body: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

// Read receipts: remind about every unpaid invoice, or only about those the
// client has or hasn't opened, so the wording can fit.
type ViewCondition = "any" | "not_viewed" | "viewed";

type RuleType = ReminderRule["type"];

/** The workspace formats, so the preview shows amounts and dates as emails do. */
export interface ReminderFormats {
  currency?: string;
  number_format?: string;
  date_format?: string;
}

export function ReminderRulesCard({ formats = {} }: { formats?: ReminderFormats }) {
  const { t } = useTranslation();
  const [rules, setRules] = useState<ReminderRule[]>([]);
  const [editing, setEditing] = useState<ReminderRule | null>(null);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fetchRules = useCallback(async () => {
    try {
      const res = await api.listReminderRules();
      setRules(res.data ?? []);
    } catch (err) {
      toast.error(formatApiError(err, t));
    }
  }, [t]);

  useEffect(() => {
    fetchRules();
  }, [fetchRules]);

  const handleSave = async (data: Omit<ReminderRule, "id" | "created_at" | "updated_at">) => {
    try {
      if (editing) {
        await api.updateReminderRule(editing.id, data);
        toast.success(t("reminder_rules.updated"));
      } else {
        await api.createReminderRule(data);
        toast.success(t("reminder_rules.created"));
      }
      await fetchRules();
      setEditing(null);
      setCreating(false);
    } catch (err) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteReminderRule(id);
      toast.success(t("reminder_rules.deleted"));
      await fetchRules();
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setDeletingId(null);
    }
  };

  const offsetLabel = (rule: ReminderRule): string => {
    if (rule.type === "on_due") return t("reminder_rules.on_due");
    if (rule.type === "before_due") {
      return t("reminder_rules.days_before_due", { days: String(rule.days_offset) });
    }
    return t("reminder_rules.days_after_due", { days: String(rule.days_offset) });
  };

  const audienceLabel = (rule: ReminderRule): string | null => {
    if (rule.view_condition === "not_viewed") return t("reminder_rules.audience_not_viewed_short");
    if (rule.view_condition === "viewed") return t("reminder_rules.audience_viewed_short");
    return null;
  };

  return (
    <>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-sm">{t("reminder_rules.title")}</CardTitle>
          <CardDescription>{t("reminder_rules.description")}</CardDescription>
          <CardAction>
            <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
              <Plus className="h-3.5 w-3.5 mr-1.5" /> {t("reminder_rules.add")}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {rules.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("reminder_rules.empty")}</p>
          ) : (
            <ul className="space-y-2">
              {rules.map((rule) => (
                <li
                  key={rule.id}
                  className="flex items-center justify-between gap-3 p-3 rounded-md border border-border bg-background/50"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{rule.name}</span>
                      {!rule.is_active && (
                        <span className="text-[11px] text-muted-foreground border border-border rounded px-1 py-0.5">
                          {t("common.inactive")}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">
                      {offsetLabel(rule)}
                      {audienceLabel(rule) ? ` · ${audienceLabel(rule)}` : ""} ·{" "}
                      {rule.email_subject}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setEditing(rule)}
                      aria-label={t("common.edit")}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setDeletingId(rule.id)}
                      aria-label={t("common.delete")}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {(creating || editing) && (
        <ReminderRuleDialog
          rule={editing}
          formats={formats}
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
        open={deletingId !== null}
        onOpenChange={(o) => {
          if (!o) setDeletingId(null);
        }}
        title={t("reminder_rules.confirm_delete_title")}
        description={t("reminder_rules.confirm_delete_body")}
        variant="destructive"
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          if (deletingId) handleDelete(deletingId);
        }}
      />
    </>
  );
}

function ReminderRuleDialog({
  rule,
  formats,
  open,
  onOpenChange,
  onSave,
}: {
  rule: ReminderRule | null;
  formats: ReminderFormats;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (data: Omit<ReminderRule, "id" | "created_at" | "updated_at">) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  // The default wording, in the interface language: a reminder before or on
  // the due date, or a notice once the invoice is overdue.
  const defaults = (kind: RuleType) =>
    kind === "after_due"
      ? {
          subject: t("reminder_rules.default_subject_overdue"),
          body: t("reminder_rules.default_body_overdue"),
        }
      : { subject: t("reminder_rules.default_subject"), body: t("reminder_rules.default_body") };
  const [name, setName] = useState(rule?.name ?? "");
  const [type, setType] = useState<RuleType>(rule?.type ?? "before_due");
  const [days, setDays] = useState<number>(rule?.days_offset ?? 7);
  const [viewCondition, setViewCondition] = useState<ViewCondition>(rule?.view_condition ?? "any");
  const [subject, setSubject] = useState(rule?.email_subject ?? defaults("before_due").subject);
  const [body, setBody] = useState(rule?.email_body ?? defaults("before_due").body);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [active, setActive] = useState<boolean>(rule ? !!rule.is_active : true);
  const [saving, setSaving] = useState(false);
  const { dirty } = useDirty({ name, type, days, viewCondition, subject, body, active });
  const check = useFormValidation<{ name: string; subject: string; body: string }>({
    name: [required(t("validation.required", { field: t("reminder_rules.field_name") }))],
    subject: [required(t("validation.required", { field: t("reminder_rules.field_subject") }))],
    body: [required(t("validation.required", { field: t("reminder_rules.field_body") }))],
  });
  const texts = (next: Partial<{ name: string; subject: string; body: string }> = {}) => {
    const all = { name, subject, body, ...next };
    return { name: all.name.trim(), subject: all.subject.trim(), body: all.body.trim() };
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: defaults only reads t
  useEffect(() => {
    const kind = rule?.type ?? "before_due";
    setName(rule?.name ?? "");
    setType(kind);
    setDays(rule?.days_offset ?? 7);
    setViewCondition(rule?.view_condition ?? "any");
    setSubject(rule?.email_subject ?? defaults(kind).subject);
    setBody(rule?.email_body ?? defaults(kind).body);
    setActive(rule ? !!rule.is_active : true);
  }, [rule, t]);

  // Default wording that was not edited follows the timing, so an overdue
  // rule does not say "is due on".
  const changeType = (next: RuleType) => {
    const was = defaults(type);
    const now = defaults(next);
    if (subject === was.subject) setSubject(now.subject);
    if (body === was.body) setBody(now.body);
    setType(next);
    check.onChange("subject", texts({ subject: subject === was.subject ? now.subject : subject }));
    check.onChange("body", texts({ body: body === was.body ? now.body : body }));
  };

  // Sample values for the preview, dated as if the reminder went out today.
  const today = todayIso();
  const offset = type === "on_due" ? 0 : Math.max(1, Math.floor(days || 1));
  const dueDate = addDaysIso(today, type === "before_due" ? offset : -offset);
  const currency = formats.currency || "USD";
  const sample: Record<string, string> = {
    customer_name: t("reminder_rules.sample_customer"),
    invoice_number: "INV-2026-0042",
    amount_due: formatCurrency(750, currency, formats.number_format),
    total: formatCurrency(1250, currency, formats.number_format),
    due_date: formatDate(dueDate, formats.date_format),
    viewed_date: formatDate(addDaysIso(today, -2), formats.date_format),
  };
  const fill = (text: string) =>
    text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => sample[key] ?? match);

  const submit = async () => {
    if (!check.validateAll(texts())) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        type,
        days_offset: type === "on_due" ? 0 : Math.max(1, Math.floor(days || 1)),
        view_condition: viewCondition,
        email_subject: subject.trim(),
        email_body: body,
        is_active: active ? 1 : 0,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={dirty && !saving}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {rule ? t("reminder_rules.edit_title") : t("reminder_rules.add_title")}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <FormField label={t("reminder_rules.field_name")} error={check.getError("name")} required>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                check.onChange("name", texts({ name: e.target.value }));
              }}
              placeholder={t("reminder_rules.name_placeholder")}
            />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField label={t("reminder_rules.field_when")}>
              <NativeSelect value={type} onChange={(e) => changeType(e.target.value as RuleType)}>
                <option value="before_due">{t("reminder_rules.before_due")}</option>
                <option value="on_due">{t("reminder_rules.on_due")}</option>
                <option value="after_due">{t("reminder_rules.after_due")}</option>
              </NativeSelect>
            </FormField>
            {type !== "on_due" && (
              <FormField label={t("reminder_rules.field_days")}>
                <NumberInput value={days} min={1} integer onValueChange={(v) => setDays(v ?? 1)} />
              </FormField>
            )}
          </div>
          <FormField label={t("reminder_rules.field_audience")}>
            <NativeSelect
              value={viewCondition}
              onChange={(e) => setViewCondition(e.target.value as ViewCondition)}
            >
              <option value="any">{t("reminder_rules.audience_any")}</option>
              <option value="not_viewed">{t("reminder_rules.audience_not_viewed")}</option>
              <option value="viewed">{t("reminder_rules.audience_viewed")}</option>
            </NativeSelect>
          </FormField>
          <FormField
            label={t("reminder_rules.field_subject")}
            error={check.getError("subject")}
            required
          >
            <Input
              ref={subjectRef}
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                check.onChange("subject", texts({ subject: e.target.value }));
              }}
            />
          </FormField>
          <FormField label={t("reminder_rules.field_body")} error={check.getError("body")} required>
            <Textarea
              ref={bodyRef}
              rows={6}
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                check.onChange("body", texts({ body: e.target.value }));
              }}
              className="font-mono text-xs"
            />
          </FormField>
          <FormField label={t("common.variables")} hint={t("common.tokens_hint")} group>
            <TokenChips
              tokens={[
                { token: "{{customer_name}}" },
                { token: "{{invoice_number}}" },
                { token: "{{amount_due}}" },
                { token: "{{due_date}}" },
                { token: "{{total}}" },
                { token: "{{viewed_date}}", description: t("reminder_rules.viewed_date_token") },
              ]}
              targets={[
                {
                  ref: bodyRef,
                  value: body,
                  onChange: (value) => {
                    setBody(value);
                    check.onChange("body", texts({ body: value }));
                  },
                },
                {
                  ref: subjectRef,
                  value: subject,
                  onChange: (value) => {
                    setSubject(value);
                    check.onChange("subject", texts({ subject: value }));
                  },
                },
              ]}
            />
          </FormField>
          <section
            aria-label={t("reminder_rules.preview")}
            className="rounded-md border border-border bg-muted/30 p-3"
          >
            <p className="text-xs text-muted-foreground">{t("reminder_rules.preview")}</p>
            <p className="mt-1.5 text-sm font-medium break-words">{fill(subject)}</p>
            <p className="mt-2 text-sm whitespace-pre-line break-words">{fill(body)}</p>
          </section>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={active} onCheckedChange={setActive} />
            {t("reminder_rules.field_active")}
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
