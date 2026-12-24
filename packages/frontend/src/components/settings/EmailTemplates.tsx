import { useEffect, useRef, useState } from "react";
import { api, type BuiltInEmails } from "@/api/client";
import { FormField } from "@/components/shared/FormField";
import { TokenChips, type TokenTarget } from "@/components/shared/TokenChips";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";

type EmailKind = keyof BuiltInEmails;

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
    "early_payment_offer",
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
    "card_fee",
    "card_total",
    "payment_date",
    "payment_method",
    "amount_due",
    "total",
    "currency",
    "public_url",
    "footer",
  ],
};

const TABS: Record<EmailKind, string> = {
  invoice: "settings.email_template_invoice",
  quote: "settings.email_template_quote",
  payment: "settings.email_template_payment",
};

interface EmailTemplatesProps {
  settings: Record<string, string>;
  onChange: (key: string, value: string) => void;
}

/**
 * The subject and body customers get for each kind of email, one tab per
 * kind. A blank subject or body keeps the built-in text, which the empty
 * field shows in the language of the interface.
 */
export function EmailTemplates({ settings, onChange }: EmailTemplatesProps) {
  const { t, language } = useTranslation();
  const [builtIn, setBuiltIn] = useState<BuiltInEmails | null>(null);

  useEffect(() => {
    let current = true;
    api
      .getBuiltInEmails(language)
      .then((res) => current && setBuiltIn(res.data))
      // The fields work without their examples.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [language]);

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">{t("settings.email_templates")}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{t("settings.email_templates_hint")}</p>
      </div>
      <Tabs defaultValue="invoice">
        <TabsList variant="line">
          {(Object.keys(TABS) as EmailKind[]).map((kind) => (
            <TabsTrigger key={kind} value={kind}>
              {t(TABS[kind])}
            </TabsTrigger>
          ))}
        </TabsList>
        {(Object.keys(TABS) as EmailKind[]).map((kind) => (
          <TabsContent key={kind} value={kind} className="space-y-3 pt-2">
            <TemplateFields
              kind={kind}
              builtIn={builtIn?.[kind]}
              settings={settings}
              onChange={onChange}
            />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function TemplateFields({
  kind,
  builtIn,
  settings,
  onChange,
}: EmailTemplatesProps & { kind: EmailKind; builtIn?: BuiltInEmails[EmailKind] }) {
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
          placeholder={builtIn?.subject}
        />
      </FormField>
      <FormField label={t("settings.email_template_body")}>
        <Textarea
          ref={bodyRef}
          value={settings[bodyKey] || ""}
          onChange={(e) => onChange(bodyKey, e.target.value)}
          // The longest built-in text, for browsers that do not size the field to it.
          rows={14}
          className="font-mono text-xs"
          placeholder={builtIn?.body}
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
