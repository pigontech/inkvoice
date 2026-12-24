import { Link } from "react-router-dom";
import { useCan } from "@/hooks/use-can";
import { useTranslation } from "@/i18n";
import { type EinvoiceIssue, einvoiceIssuePlace, einvoiceIssueText } from "@/lib/einvoice-issues";
import { managesWorkspace } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";

interface Props {
  issues: EinvoiceIssue[];
  customerId?: string | null;
  /** Keeps the page with the list open, for a dialog with a text in it. */
  newTab?: boolean;
  className?: string;
}

/** What an e-invoice is missing, each with a link to the page where it is entered. */
export function EinvoiceIssueList({ issues, customerId, newTab, className }: Props) {
  const { t } = useTranslation();
  const can = useCan();
  const settings = useAuthStore((s) => managesWorkspace(s.user));

  const link = (code: string) => {
    const place = einvoiceIssuePlace(code);
    if (!place) return null;
    if (place === "customer") {
      if (!customerId || !can("customers", "update")) return null;
      return { to: `/customers/${customerId}/edit`, label: t("einvoice.edit_customer") };
    }
    if (!settings) return null;
    const tab = t(`settings.tab_${place}`);
    return { to: `/settings/${place}`, label: t("einvoice.change_in_settings", { tab }) };
  };

  return (
    <ul className={cn("space-y-1", className)}>
      {issues.map((issue) => {
        const target = link(issue.code);
        return (
          <li
            key={issue.code}
            className={issue.severity === "error" ? "text-destructive" : "text-warning"}
          >
            {einvoiceIssueText(issue, t)}
            {target && (
              <>
                {" "}
                <Link
                  to={target.to}
                  {...(newTab && { target: "_blank", rel: "noreferrer" })}
                  className="whitespace-nowrap font-medium underline underline-offset-2"
                >
                  {target.label}
                </Link>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
