import { useRef } from "react";
import { FormField } from "@/components/shared/FormField";
import { TokenChips, type TokenTarget } from "@/components/shared/TokenChips";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";

type EmailKind = "invoice" | "quote" | "payment";

/** The values each kind of email fills in, in the order the chips show them. */
const VARIABLES: Record<EmailKind, string[]> = {
  invoice: [
    "customer_name",
    "company_name",
    "from_name",
    "invoice_number",
    "total",
    "currency",
    "due_date",
    "public_url",
    "custom_message",
    "footer",
  ],
  quote: [
    "customer_name",
    "company_name",
    "from_name",
    "quote_number",
    "total",
    "currency",
    "valid_until",
    "public_url",
    "custom_message",
    "footer",
  ],
  payment: [
    "customer_name",
    "company_name",
    "from_name",
    "invoice_number",
    "amount_paid",
    "payment_date",
    "payment_method",
    "amount_due",
    "total",
    "currency",
    "public_url",
    "footer",
  ],
};

const LABELS: Record<
  EmailKind,
  { tab: string; subjectPlaceholder: string; bodyPlaceholder: string }
> = {
  invoice: {
    tab: "settings.email_template_invoice",
    subjectPlaceholder: "settings.email_template_subject_default",
    bodyPlaceholder: "settings.email_template_body_default",
  },
  quote: {
    tab: "settings.email_template_quote",
    subjectPlaceholder: "settings.quote_email_subject_default",
    bodyPlaceholder: "settings.quote_email_body_default",
  },
  payment: {
    tab: "settings.email_template_payment",
    subjectPlaceholder: "settings.payment_email_subject_default",
    bodyPlaceholder: "settings.payment_email_body_default",
  },
};

interface EmailTemplatesProps {
  settings: Record<string, string>;
  onChange: (key: string, value: string) => void;
}

/**
 * The subject and body customers get for each kind of email, one tab per
 * kind. A blank subject or body keeps the built-in text.
 */
export function EmailTemplates({ settings, onChange }: EmailTemplatesProps) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">{t("settings.email_templates")}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{t("settings.email_templates_hint")}</p>
      </div>
      <Tabs defaultValue="invoice">
        <TabsList variant="line">
          {(Object.keys(LABELS) as EmailKind[]).map((kind) => (
            <TabsTrigger key={kind} value={kind}>
              {t(LABELS[kind].tab)}
            </TabsTrigger>
          ))}
        </TabsList>
        {(Object.keys(LABELS) as EmailKind[]).map((kind) => (
          <TabsContent key={kind} value={kind} className="space-y-3 pt-2">
            <TemplateFields kind={kind} settings={settings} onChange={onChange} />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function TemplateFields({ kind, settings, onChange }: EmailTemplatesProps & { kind: EmailKind }) {
  const { t } = useTranslation();
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectKey = `${kind}_email_subject`;
  const bodyKey = `${kind}_email_body`;
  const target = (key: string, ref: TokenTarget["ref"]): TokenTarget => ({
    ref,
    value: settings[key] || "",
    onChange: (value) => onChange(key, value),
  });

  return (
    <>
      <FormField label={t("settings.email_template_subject")}>
        <Input
          ref={subjectRef}
          value={settings[subjectKey] || ""}
          onChange={(e) => onChange(subjectKey, e.target.value)}
          placeholder={t(LABELS[kind].subjectPlaceholder)}
        />
      </FormField>
      <FormField label={t("settings.email_template_body")}>
        <Textarea
          ref={bodyRef}
          value={settings[bodyKey] || ""}
          onChange={(e) => onChange(bodyKey, e.target.value)}
          rows={8}
          className="font-mono text-xs"
          placeholder={t(LABELS[kind].bodyPlaceholder)}
        />
      </FormField>
      <FormField label={t("common.variables")} hint={t("common.tokens_hint")} group>
        <TokenChips
          tokens={VARIABLES[kind].map((name) => ({ token: `{{${name}}}` }))}
          targets={[target(bodyKey, bodyRef), target(subjectKey, subjectRef)]}
        />
      </FormField>
    </>
  );
}
