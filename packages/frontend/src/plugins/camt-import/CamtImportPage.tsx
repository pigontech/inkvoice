// CAMT.053 import page: pick a statement, import it, and read the result —
// which transactions settled an invoice, which were already recorded, and
// which found no match. Wrapped in PluginGuard by the route registration.

import { Upload } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmationCheckbox } from "@/components/invoices/ConfirmationCheckbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useConfirmationChoice } from "@/hooks/use-confirmation-choice";
import { useTranslation } from "@/i18n";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";
import { camtApi, type ImportRow, type ImportRowStatus } from "./api";

const STATUS_VARIANT: Record<ImportRowStatus, "default" | "secondary" | "destructive" | "outline"> =
  {
    paid: "default",
    duplicate: "secondary",
    no_invoice: "destructive",
    ambiguous: "destructive",
    amount_mismatch: "destructive",
    currency_mismatch: "destructive",
    invalid: "outline",
  };

const STATUS_KEY: Record<ImportRowStatus, string> = {
  paid: "camt_import.status_paid",
  duplicate: "camt_import.status_duplicate",
  no_invoice: "camt_import.status_no_invoice",
  ambiguous: "camt_import.status_ambiguous",
  amount_mismatch: "camt_import.status_amount_mismatch",
  currency_mismatch: "camt_import.status_currency_mismatch",
  invalid: "camt_import.status_invalid",
};

export default function CamtImportPage() {
  const { t } = useTranslation();
  const numberFormat = useSettingsStore((s) => s.settings?.number_format);
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const confirmation = useConfirmationChoice();
  const [rows, setRows] = useState<ImportRow[] | null>(null);

  async function runImport() {
    if (!file) return;
    setImporting(true);
    try {
      const result = await camtApi.importStatement(file, confirmation.value);
      setRows(result.rows);
      toast.success(t("camt_import.summary_paid", { count: result.paid }), {
        description:
          result.paid > 0 && confirmation.value
            ? t("payment_confirmation.toast_background")
            : undefined,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
          {t("camt_import.title")}
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("camt_import.intro")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("camt_import.import")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Input
            type="file"
            accept=".xml,text/xml,application/xml"
            className="max-w-sm"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setRows(null);
            }}
          />
          <Button onClick={runImport} disabled={!file || importing}>
            <Upload />
            {importing ? t("camt_import.importing") : t("camt_import.import")}
          </Button>
          {confirmation.offered && (
            <ConfirmationCheckbox
              checked={confirmation.checked}
              onChange={confirmation.setChecked}
            />
          )}
        </CardContent>
      </Card>

      {rows && (
        <Card>
          <CardHeader>
            <CardTitle>
              {t("camt_import.results")} ({t("camt_import.summary_rows", { count: rows.length })})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("camt_import.reference")}</TableHead>
                  <TableHead>{t("camt_import.amount")}</TableHead>
                  <TableHead>{t("camt_import.date")}</TableHead>
                  <TableHead>{t("camt_import.invoice")}</TableHead>
                  <TableHead>{t("camt_import.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-xs whitespace-normal">
                      {row.reference ?? "-"}
                    </TableCell>
                    <TableCell>
                      {row.amount !== null && row.currency
                        ? formatCurrency(row.amount, row.currency, numberFormat)
                        : "-"}
                    </TableCell>
                    <TableCell>{row.date ? formatDate(row.date) : "-"}</TableCell>
                    <TableCell>{row.invoice_number ?? "-"}</TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[row.status]}>
                        {t(STATUS_KEY[row.status] as Parameters<typeof t>[0])}
                      </Badge>
                      {row.open_amount !== null && row.currency && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t("camt_import.left_open", {
                            amount: formatCurrency(row.open_amount, row.currency, numberFormat),
                          })}
                        </p>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
