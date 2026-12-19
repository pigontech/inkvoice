import { AlertCircle, CheckCircle2, Download, FileUp, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { useServerFeature } from "@/hooks/use-server-feature";
import { useTranslation } from "@/i18n";
import {
  downloadSampleCsv,
  isCsvFile,
  type CsvImportResource as Resource,
} from "@/lib/csv-samples";
import { formatApiError } from "@/lib/format-api-error";
import { cn } from "@/lib/utils";
import { BackupImportPanel } from "./BackupImportPanel";

const TITLE_KEYS: Record<Resource, string> = {
  customers: "import.title_customers",
  products: "import.title_products",
  expenses: "import.title_expenses",
  invoices: "import.title_invoices",
};

// The fields a mapping must include, as the server checks them.
const REQUIRED_FIELDS: Record<Resource, string[]> = {
  customers: ["name"],
  products: ["name"],
  expenses: ["amount"],
  invoices: ["invoice_number", "customer_name", "issue_date"],
};

interface PreviewData {
  headers: string[];
  sample_rows: string[][];
  total_rows: number;
  suggested_mapping: Record<string, string>;
  available_fields: readonly string[];
}

interface DryRunResult {
  would_create: number;
  new_customers?: number;
  skipped_existing?: number;
  errors: { row: number; reason: string }[];
}

interface ImportResult {
  created: number;
  failed: number;
  errors: { row: number; reason: string }[];
}

interface Props {
  resource: Resource;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}

export function CsvImportDialog({ resource, open, onOpenChange, onImported }: Props) {
  const { t } = useTranslation();
  const [step, setStep] = useState<"upload" | "map" | "preview" | "done">("upload");
  const [file, setFile] = useState<File | null>(null);
  const [csvText, setCsvText] = useState<string>("");
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dryRun, setDryRun] = useState<DryRunResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Invoices can also come from a Crater or InvoiceShelf backup.
  const backupImport = useServerFeature("backup_import");
  const [source, setSource] = useState<"csv" | "backup">("csv");

  // Reset state every time the dialog re-opens
  useEffect(() => {
    if (!open) {
      setSource("csv");
      setStep("upload");
      setFile(null);
      setCsvText("");
      setPreview(null);
      setMapping({});
      setDryRun(null);
      setResult(null);
      setBusy(false);
      setDragging(false);
    }
  }, [open]);

  const handleFileSelect = async (selectedFile: File) => {
    if (busy) return;
    if (!isCsvFile(selectedFile)) {
      toast.error(t("import.not_csv", { file: selectedFile.name }));
      return;
    }
    setFile(selectedFile);
    setBusy(true);
    try {
      const text = await selectedFile.text();
      setCsvText(text);
      const res = await api.previewCsvImport(resource, selectedFile);
      if (!res.success) {
        toast.error(res.error || t("import.preview_failed"));
        return;
      }
      setPreview(res.data);
      setMapping(res.data.suggested_mapping);
      setStep("map");
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const handleDryRun = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const res = await api.runCsvImport(resource, {
        csv: csvText,
        mapping,
        dry_run: true,
      });
      if (!res.success || !res.data) {
        toast.error(t("import.preview_failed"));
        return;
      }
      setDryRun({
        would_create: res.data.would_create ?? 0,
        new_customers: res.data.new_customers,
        skipped_existing: res.data.skipped_existing,
        errors: res.data.errors ?? [],
      });
      setStep("preview");
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    setBusy(true);
    try {
      const res = await api.runCsvImport(resource, {
        csv: csvText,
        mapping,
        dry_run: false,
      });
      if (!res.success) {
        toast.error(t("import.import_failed"));
        return;
      }
      setResult({
        created: res.data.created ?? 0,
        failed: res.data.failed ?? 0,
        errors: res.data.errors ?? [],
      });
      setStep("done");
      onImported();
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const mappedFields = Object.values(mapping);
  const missingFields = REQUIRED_FIELDS[resource].filter((f) => !mappedFields.includes(f));
  const isMappingValid = missingFields.length === 0;

  const sourceSwitch =
    resource === "invoices" && backupImport ? (
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium mb-1.5">{t("import.source_label")}</legend>
        <div className="flex flex-wrap gap-2">
          {(["csv", "backup"] as const).map((value) => (
            <label
              key={value}
              className={cn(
                "flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                source === value && "border-primary bg-primary/5",
              )}
            >
              <input
                type="radio"
                name="import-source"
                value={value}
                className="sr-only"
                checked={source === value}
                disabled={busy}
                onChange={() => setSource(value)}
              />
              {t(value === "csv" ? "import.source_csv" : "import.source_backup")}
            </label>
          ))}
        </div>
      </fieldset>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={source === "backup" ? "sm:max-w-3xl" : "sm:max-w-2xl"}>
        <DialogHeader>
          <DialogTitle>{t(TITLE_KEYS[resource])}</DialogTitle>
        </DialogHeader>

        {source === "backup" && (
          <BackupImportPanel
            sourceSwitch={sourceSwitch}
            onCancel={() => onOpenChange(false)}
            onClose={() => onOpenChange(false)}
            onImported={onImported}
          />
        )}

        {source === "csv" && step === "upload" && (
          // A file dropped anywhere here is taken, not opened by the browser.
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
              if (dropped) handleFileSelect(dropped);
            }}
          >
            {sourceSwitch}
            <p className="text-sm text-muted-foreground">{t("import.upload_description")}</p>
            {resource === "invoices" && (
              <p className="text-sm text-muted-foreground">{t("import.invoices_hint")}</p>
            )}
            <label
              htmlFor={`csv-file-${resource}`}
              className={cn(
                "flex flex-col items-center justify-center border-2 border-dashed border-border rounded-md p-8 cursor-pointer hover:bg-accent/50 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                dragging && "border-primary bg-primary/5",
                busy && "pointer-events-none opacity-60",
              )}
            >
              <FileUp
                className={cn("h-8 w-8 mb-2", dragging ? "text-primary" : "text-muted-foreground")}
              />
              <span className="text-sm text-muted-foreground">
                {dragging ? t("import.drop_now") : t("import.choose_file")}
              </span>
              <span className="text-xs text-muted-foreground mt-1">{t("import.csv_only")}</span>
              <input
                id={`csv-file-${resource}`}
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  // Let the same file be picked again after a failed read.
                  e.target.value = "";
                  if (f) handleFileSelect(f);
                }}
              />
            </label>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto px-0"
              onClick={() => downloadSampleCsv(resource)}
            >
              <Download className="h-4 w-4" /> {t("import.download_sample")}
            </Button>
            {busy && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> {t("import.parsing")}
              </div>
            )}
          </div>
        )}

        {source === "csv" && step === "map" && preview && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("import.map_description", {
                rows: String(preview.total_rows),
                file: file?.name ?? "",
              })}
            </p>
            <div className="border border-border rounded-md max-h-72 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-muted">
                  <tr>
                    <th className="text-left p-2 font-medium">{t("import.csv_column")}</th>
                    <th className="text-left p-2 font-medium">{t("import.sample")}</th>
                    <th className="text-left p-2 font-medium">{t("import.maps_to")}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.headers.map((header, i) => (
                    <tr key={`${header}-${i}`} className="border-t border-border">
                      <td className="p-2 font-medium">{header}</td>
                      <td className="p-2 text-muted-foreground truncate max-w-[200px]">
                        {preview.sample_rows[0]?.[i] ?? ""}
                      </td>
                      <td className="p-2">
                        <NativeSelect
                          value={mapping[String(i)] ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            setMapping((prev) => {
                              const next = { ...prev };
                              if (v) next[String(i)] = v;
                              else delete next[String(i)];
                              return next;
                            });
                          }}
                        >
                          <option value="">{t("import.skip_column")}</option>
                          {preview.available_fields.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </NativeSelect>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!isMappingValid && (
              <p className="text-sm text-destructive flex items-center gap-1.5">
                <AlertCircle className="h-4 w-4" />{" "}
                {t("import.required_fields", { fields: missingFields.join(", ") })}
              </p>
            )}
          </div>
        )}

        {source === "csv" && step === "preview" && dryRun && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="h-5 w-5 text-success" />
              <span>
                {t("import.dry_run_summary", {
                  count: String(dryRun.would_create),
                })}
              </span>
            </div>
            {!!dryRun.new_customers && (
              <p className="text-sm text-muted-foreground">
                {t("import.invoices_new_customers", { count: String(dryRun.new_customers) })}
              </p>
            )}
            {!!dryRun.skipped_existing && (
              <p className="text-sm text-muted-foreground">
                {t("import.invoices_skipped", { count: String(dryRun.skipped_existing) })}
              </p>
            )}
            {dryRun.errors.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium text-destructive flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4" />{" "}
                  {t("import.error_count", { count: String(dryRun.errors.length) })}
                </p>
                <div className="border border-destructive/30 rounded-md max-h-48 overflow-auto bg-destructive/5">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-destructive/10">
                      <tr>
                        <th className="text-left p-2 w-20">{t("import.row")}</th>
                        <th className="text-left p-2">{t("import.reason")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dryRun.errors.slice(0, 50).map((err) => (
                        <tr
                          key={`${err.row}-${err.reason}`}
                          className="border-t border-destructive/20"
                        >
                          <td className="p-2 tabular-nums">{err.row}</td>
                          <td className="p-2">{err.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {source === "csv" && step === "done" && result && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="h-5 w-5 text-success" />
              <span>{t("import.success_summary", { count: String(result.created) })}</span>
            </div>
            {result.failed > 0 && (
              <p className="text-sm text-muted-foreground">
                {t("import.error_count", { count: String(result.failed) })}
              </p>
            )}
          </div>
        )}

        {source === "csv" && (
          <DialogFooter>
            {step === "upload" && (
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
              </Button>
            )}
            {step === "map" && (
              <>
                <Button variant="outline" onClick={() => setStep("upload")}>
                  {t("common.back")}
                </Button>
                <Button disabled={!isMappingValid || busy} onClick={handleDryRun}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  {t("import.preview_button")}
                </Button>
              </>
            )}
            {step === "preview" && dryRun && (
              <>
                <Button variant="outline" onClick={() => setStep("map")}>
                  {t("common.back")}
                </Button>
                <Button disabled={dryRun.would_create === 0 || busy} onClick={handleConfirmImport}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  {t("import.confirm_button", { count: String(dryRun.would_create) })}
                </Button>
              </>
            )}
            {step === "done" && (
              <Button onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
