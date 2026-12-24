import { AlertCircle, AlertTriangle, CheckCircle2, FileArchive, Loader2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { ApiError, api, type BackupImportPreview } from "@/api/client";
import { BackupImportProvider, hasSlot, Slot } from "@/components/layout/slot-registry";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { useServerLimits } from "@/hooks/use-server-feature";
import { useTranslation } from "@/i18n";
import { backupProblem, uploadBrokeOff } from "@/lib/backup-import";
import { formatApiError } from "@/lib/format-api-error";
import { formatFileSize } from "@/lib/receipt-file";
import { cn, formatCurrency, formatNumber, getCurrentLocale } from "@/lib/utils";

const COUNT_ROWS = [
  "customers",
  "products",
  "invoices",
  "payments",
  "quotes",
  "recurring",
  "expenses",
  "recurring_expenses",
] as const;

const APP_NAMES = {
  crater: "Crater",
  invoiceshelf: "InvoiceShelf",
  invoiceninja: "Invoice Ninja",
} as const;
const DIALECT_NAMES = { mysql: "MySQL", postgres: "PostgreSQL", sqlite: "SQLite" } as const;

interface Props {
  /** The CSV / backup switch, shown above the upload area. */
  sourceSwitch: ReactNode;
  onCancel: () => void;
  onClose: () => void;
  onImported: () => void;
}

function isZip(file: File): boolean {
  return /\.zip$/i.test(file.name) || /zip/.test(file.type);
}

export function BackupImportPanel({ sourceSwitch, onCancel, onClose, onImported }: Props) {
  const { t } = useTranslation();
  const [step, setStep] = useState<"upload" | "preview" | "done">("upload");
  const [file, setFile] = useState<File | null>(null);
  const [companyId, setCompanyId] = useState<string>("");
  const [preview, setPreview] = useState<BackupImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Stays on screen, unlike a toast: it says what to do about the backup.
  const [problem, setProblem] = useState<string | null>(null);
  const limits = useServerLimits();

  const problemText = (err: unknown) => {
    if (uploadBrokeOff(err)) return t("import.backup_upload_broke_off");
    return err instanceof ApiError
      ? backupProblem(err, limits, t, getCurrentLocale())
      : formatApiError(err, t);
  };

  const loadPreview = async (selected: File, company?: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await api.previewBackupImport(selected, company);
      setPreview(res.data);
      setCompanyId(res.data.company?.id ?? "");
      setStep("preview");
    } catch (err) {
      setProblem(problemText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFile = (selected: File) => {
    if (busy) return;
    if (!isZip(selected)) {
      toast.error(t("import.backup_not_zip", { file: selected.name }));
      return;
    }
    if (limits && selected.size > limits.backup_import_bytes) {
      setProblem(
        t("import.backup_too_large", {
          size: formatFileSize(limits.backup_import_bytes, getCurrentLocale()),
        }),
      );
      return;
    }
    setFile(selected);
    loadPreview(selected);
  };

  const handleImport = async () => {
    if (!file || !preview?.company) return;
    setBusy(true);
    setProblem(null);
    try {
      const res = await api.runBackupImport(file, preview.company.id);
      setPreview(res.data);
      setStep("done");
      onImported();
    } catch (err) {
      setProblem(problemText(err));
    } finally {
      setBusy(false);
    }
  };

  const warningText = (w: BackupImportPreview["warnings"][number]) => {
    if (w.code === "base_currency") {
      const [from, to] = (w.detail ?? "").split(">");
      return t("import.backup_warn_base_currency", { from: from ?? "", to: to ?? "" });
    }
    return t(`import.backup_warn_${w.code}`, {
      count: formatNumber(w.count),
      detail: w.detail ?? "",
    });
  };

  const money = (amount: number | null, currency: string) =>
    amount === null ? "–" : formatCurrency(amount, currency);

  const problemNote = problem && (
    <p role="alert" className="flex gap-2 text-sm text-destructive">
      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
      <span>{problem}</span>
    </p>
  );

  const created = preview?.will_create;
  const nothingNew =
    !!created &&
    created.invoices +
      created.customers +
      created.quotes +
      created.recurring +
      created.expenses +
      created.recurring_expenses ===
      0;
  const newSchedules = created ? created.recurring + created.recurring_expenses : 0;
  const newRecurringExpenses = created?.recurring_expenses
    ? ` ${t("import.backup_recurring_expenses_new", {
        count: formatNumber(created.recurring_expenses),
      })}`
    : "";

  const detected = ({ app, version, dialect }: BackupImportPreview["source"]) => {
    const names = {
      app: [APP_NAMES[app], version].filter(Boolean).join(" "),
      file: file?.name ?? "",
    };
    return dialect === "json"
      ? t("import.backup_detected_json", names)
      : t("import.backup_detected", { ...names, dialect: DIALECT_NAMES[dialect] });
  };

  return (
    <>
      {step === "upload" && (
        <div
          className="space-y-4"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDragging(false);
            const dropped = e.dataTransfer.files[0];
            if (dropped) handleFile(dropped);
          }}
        >
          {sourceSwitch}
          <p className="text-sm text-muted-foreground">{t("import.backup_description")}</p>
          <label
            htmlFor="backup-file"
            className={cn(
              "flex flex-col items-center justify-center border-2 border-dashed border-border rounded-md p-8 cursor-pointer hover:bg-accent/50 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              dragging && "border-primary bg-primary/5",
              busy && "pointer-events-none opacity-60",
            )}
          >
            <FileArchive
              className={cn("h-8 w-8 mb-2", dragging ? "text-primary" : "text-muted-foreground")}
            />
            <span className="text-sm text-muted-foreground">
              {dragging ? t("import.drop_now") : t("import.backup_choose_file")}
            </span>
            <span className="text-xs text-muted-foreground mt-1">
              {t("import.backup_zip_only")}
              {limits &&
                ` · ${t("import.backup_max_size", {
                  size: formatFileSize(limits.backup_import_bytes, getCurrentLocale()),
                })}`}
            </span>
            <input
              id="backup-file"
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) handleFile(f);
              }}
            />
          </label>
          {busy && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("import.backup_reading")}
            </div>
          )}
          {problemNote}
        </div>
      )}

      {step === "preview" && preview && (
        <div className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
          <p className="text-sm text-muted-foreground">{detected(preview.source)}</p>

          {preview.companies.length > 1 && (
            <div className="space-y-1.5">
              <label htmlFor="backup-company" className="text-sm font-medium">
                {preview.needs_company
                  ? t("import.backup_pick_company")
                  : t("import.backup_company")}
              </label>
              <NativeSelect
                id="backup-company"
                value={companyId}
                disabled={busy}
                onChange={(e) => {
                  const id = e.target.value;
                  setCompanyId(id);
                  if (id && file) loadPreview(file, id);
                }}
              >
                <option value="">{t("import.backup_choose_company")}</option>
                {preview.companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t("import.backup_company_option", {
                      name: c.name,
                      invoices: formatNumber(c.counts.invoices),
                      customers: formatNumber(c.counts.customers),
                    })}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}

          {busy && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("import.backup_reading")}
            </div>
          )}

          {problemNote}

          {preview.refusal &&
            !busy &&
            (preview.refusal.upgrade && hasSlot("backup-import-upgrade") ? (
              <BackupImportProvider
                value={{
                  preview,
                  reload: () => file && loadPreview(file, preview.company?.id),
                }}
              >
                <div>
                  <Slot name="backup-import-upgrade" />
                </div>
              </BackupImportProvider>
            ) : (
              <p className="flex gap-2 text-sm">
                <AlertTriangle className="h-4 w-4 shrink-0 text-warning mt-0.5" />
                <span>{backupProblem(preview.refusal, limits, t, getCurrentLocale())}</span>
              </p>
            ))}

          {preview.counts && !busy && (
            <>
              <div className="border border-border rounded-md overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-muted">
                    <tr>
                      <th className="text-left p-2 font-medium">{t("import.backup_col_what")}</th>
                      <th className="text-right p-2 font-medium">
                        {t("import.backup_col_backup")}
                      </th>
                      <th className="text-right p-2 font-medium">
                        {t("import.backup_col_inkvoice")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {COUNT_ROWS.map((key) => {
                      const source = preview.counts!.source[key];
                      const inkvoice = preview.counts!.inkvoice[key];
                      // Only Invoice Ninja has these.
                      if (key === "recurring_expenses" && !source) return null;
                      return (
                        <tr key={key} className="border-t border-border">
                          <td className="p-2">{t(`import.backup_row_${key}`)}</td>
                          <td className="p-2 text-right tabular-nums">{formatNumber(source)}</td>
                          <td
                            className={cn(
                              "p-2 text-right tabular-nums",
                              source !== inkvoice && "text-destructive font-medium",
                            )}
                          >
                            {formatNumber(inkvoice)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {preview.totals.length > 0 && (
                <div className="border border-border rounded-md overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted">
                      <tr>
                        <th className="text-left p-2 font-medium">
                          {t("import.backup_col_currency")}
                        </th>
                        <th className="text-right p-2 font-medium">
                          {t("import.backup_col_revenue_backup")}
                        </th>
                        <th className="text-right p-2 font-medium">
                          {t("import.backup_col_revenue_inkvoice")}
                        </th>
                        <th className="text-right p-2 font-medium">
                          {t("import.backup_col_open_backup")}
                        </th>
                        <th className="text-right p-2 font-medium">
                          {t("import.backup_col_open_inkvoice")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.totals.map((row) => (
                        <tr key={row.currency} className="border-t border-border">
                          <td className="p-2 font-medium">{row.currency}</td>
                          <td className="p-2 text-right tabular-nums">
                            {money(row.source_revenue, row.currency)}
                          </td>
                          <td
                            className={cn(
                              "p-2 text-right tabular-nums",
                              row.source_revenue !== row.inkvoice_revenue &&
                                "text-destructive font-medium",
                            )}
                          >
                            {money(row.inkvoice_revenue, row.currency)}
                          </td>
                          <td className="p-2 text-right tabular-nums">
                            {money(row.source_open, row.currency)}
                          </td>
                          <td
                            className={cn(
                              "p-2 text-right tabular-nums",
                              row.source_open !== row.inkvoice_open &&
                                "text-destructive font-medium",
                            )}
                          >
                            {money(row.inkvoice_open, row.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {preview.differences.length === 0 ? (
                <div className="space-y-1 text-sm">
                  <p className="flex items-center gap-2 font-medium">
                    <CheckCircle2 className="h-5 w-5 text-success" /> {t("import.backup_all_match")}
                  </p>
                  {nothingNew ? (
                    <p className="text-muted-foreground">{t("import.backup_nothing_new")}</p>
                  ) : (
                    <p className="text-muted-foreground">
                      {t("import.backup_will_create", {
                        invoices: formatNumber(created!.invoices),
                        customers: formatNumber(created!.customers),
                        products: formatNumber(created!.products),
                        quotes: formatNumber(created!.quotes),
                        recurring: formatNumber(created!.recurring),
                        expenses: formatNumber(created!.expenses),
                        taxes: formatNumber(created!.taxes),
                        fields: formatNumber(created!.custom_fields),
                      })}
                      {newRecurringExpenses}
                    </p>
                  )}
                  {preview.existing.invoices +
                    preview.existing.quotes +
                    preview.existing.recurring +
                    preview.existing.expenses >
                    0 && (
                    <p className="text-muted-foreground">
                      {t("import.backup_existing", {
                        invoices: formatNumber(preview.existing.invoices),
                        quotes: formatNumber(preview.existing.quotes),
                        recurring: formatNumber(preview.existing.recurring),
                        expenses: formatNumber(preview.existing.expenses),
                      })}
                    </p>
                  )}
                  {preview.rounding_adjusted > 0 && (
                    <p className="text-muted-foreground">
                      {t("import.backup_rounding", {
                        count: formatNumber(preview.rounding_adjusted),
                      })}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-destructive flex items-center gap-1.5">
                    <AlertCircle className="h-4 w-4" />{" "}
                    {t("import.backup_differences", {
                      count: formatNumber(preview.differences.length),
                    })}
                  </p>
                  <div className="border border-destructive/30 rounded-md max-h-56 overflow-auto bg-destructive/5">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-destructive/10">
                        <tr>
                          <th className="text-left p-2">{t("import.backup_col_document")}</th>
                          <th className="text-left p-2">{t("import.backup_col_field")}</th>
                          <th className="text-right p-2">{t("import.backup_col_backup")}</th>
                          <th className="text-right p-2">
                            {t("import.backup_col_inkvoice_short")}
                          </th>
                          <th className="text-left p-2">{t("import.reason")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.differences.slice(0, 100).map((d) => {
                          const currency = d.currency;
                          return (
                            <tr
                              key={`${d.kind}-${d.number}-${d.field}`}
                              className="border-t border-destructive/20"
                            >
                              <td className="p-2">
                                {t(`import.backup_kind_${d.kind}`)} {d.number}
                              </td>
                              <td className="p-2">{t(`import.backup_field_${d.field}`)}</td>
                              <td className="p-2 text-right tabular-nums">
                                {money(d.source, currency)}
                              </td>
                              <td className="p-2 text-right tabular-nums">
                                {money(d.inkvoice, currency)}
                              </td>
                              <td className="p-2">
                                {d.reason ? t(`import.backup_reason_${d.reason}`) : ""}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {preview.warnings.length > 0 && (
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {preview.warnings.map((w) => (
                    <li key={`${w.code}-${w.detail ?? ""}`} className="flex gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-warning mt-0.5" />
                      <span>{warningText(w)}</span>
                    </li>
                  ))}
                </ul>
              )}

              {newSchedules > 0 && (
                <p className="text-sm text-muted-foreground">
                  {t("import.backup_recurring_paused")}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {step === "done" && preview && (
        <div className="space-y-3 text-sm">
          <p className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-success" />
            {t("import.backup_done", {
              invoices: formatNumber(preview.will_create.invoices),
              customers: formatNumber(preview.will_create.customers),
              quotes: formatNumber(preview.will_create.quotes),
              recurring: formatNumber(preview.will_create.recurring),
              expenses: formatNumber(preview.will_create.expenses),
            })}
            {newRecurringExpenses}
          </p>
          {newSchedules > 0 && (
            <p className="text-muted-foreground">{t("import.backup_recurring_paused")}</p>
          )}
          <p className="text-muted-foreground">{t("import.backup_next_number")}</p>
        </div>
      )}

      <DialogFooter>
        {step === "upload" && (
          <Button variant="outline" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        )}
        {step === "preview" && (
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setStep("upload");
                setPreview(null);
                setFile(null);
                setProblem(null);
              }}
            >
              {t("common.back")}
            </Button>
            <Button disabled={busy || !preview?.can_import || nothingNew} onClick={handleImport}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              {t("import.backup_import_button")}
            </Button>
          </>
        )}
        {step === "done" && <Button onClick={onClose}>{t("common.close")}</Button>}
      </DialogFooter>
    </>
  );
}
