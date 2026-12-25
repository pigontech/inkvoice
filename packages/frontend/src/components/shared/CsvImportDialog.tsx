import { AlertCircle, CheckCircle2, Download, FileUp, Loader2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { api, type CsvImportPreview, type CsvImportReport } from "@/api/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { usePlural } from "@/hooks/use-plural";
import { useServerFeature } from "@/hooks/use-server-feature";
import { useTranslation } from "@/i18n";
import {
  downloadSampleCsv,
  isCsvFile,
  type CsvImportResource as Resource,
} from "@/lib/csv-samples";
import { formatApiError } from "@/lib/format-api-error";
import { cn, formatNumber } from "@/lib/utils";
import { BackupImportPanel } from "./BackupImportPanel";

const TITLE_KEYS: Record<Resource, string> = {
  customers: "import.title_customers",
  products: "import.title_products",
  expenses: "import.title_expenses",
  invoices: "import.title_invoices",
  time: "import_apps.title_time",
};

// The fields a mapping must include, as the server checks them.
const REQUIRED_FIELDS: Record<Resource, string[]> = {
  customers: ["name"],
  products: ["name"],
  expenses: ["amount"],
  invoices: ["invoice_number", "customer_name", "issue_date"],
  time: ["date", "hours"],
};

type Source = "csv" | "harvest" | "freshbooks" | "backup";
const APP_NAMES = { harvest: "Harvest", freshbooks: "FreshBooks" } as const;
const APP_RESOURCES: readonly Resource[] = ["customers", "invoices", "time"];

interface Props {
  resource: Resource;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
  /** Time only: the accounts an entry can belong to, and the one importing. */
  users?: { id: string; username: string; display_name: string | null }[];
  currentUserId?: string;
}

export function CsvImportDialog({
  resource,
  open,
  onOpenChange,
  onImported,
  users = [],
  currentUserId = "",
}: Props) {
  const { t } = useTranslation();
  const plural = usePlural();
  const [step, setStep] = useState<"upload" | "map" | "preview" | "done">("upload");
  const [fileNames, setFileNames] = useState("");
  const [csvText, setCsvText] = useState<string>("");
  const [preview, setPreview] = useState<CsvImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dryRun, setDryRun] = useState<CsvImportReport | null>(null);
  const [result, setResult] = useState<CsvImportReport | null>(null);
  const [people, setPeople] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Invoices can also come from a Crater, InvoiceShelf or Invoice Ninja backup.
  const backupImport = useServerFeature("backup_import");
  const [source, setSource] = useState<Source>("csv");

  // Reset state every time the dialog re-opens
  useEffect(() => {
    if (!open) {
      setSource("csv");
      setStep("upload");
      setFileNames("");
      setPeople({});
      setCsvText("");
      setPreview(null);
      setMapping({});
      setDryRun(null);
      setResult(null);
      setBusy(false);
      setDragging(false);
    }
  }, [open]);

  // Harvest splits its invoices over two files, the report and the line items.
  const maxFiles = resource === "invoices" && source === "harvest" ? 2 : 1;

  const handleFiles = async (files: File[]) => {
    const picked = files.slice(0, maxFiles);
    if (busy || picked.length === 0) return;
    const other = picked.find((f) => !isCsvFile(f));
    if (other) {
      toast.error(t("import.not_csv", { file: other.name }));
      return;
    }
    setFileNames(picked.map((f) => f.name).join(" + "));
    setBusy(true);
    try {
      const text = await picked[0].text();
      const res = await api.previewCsvImport(resource, picked);
      if (!res.success) {
        toast.error(res.error || t("import.preview_failed"));
        return;
      }
      setCsvText(res.data.csv ?? text);
      setPreview(res.data);
      setMapping(res.data.suggested_mapping);
      setPeople({});
      setStep("map");
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const handleDryRun = async (owners = people) => {
    if (!preview) return;
    setBusy(true);
    try {
      const res = await api.runCsvImport(resource, {
        csv: csvText,
        mapping,
        dry_run: true,
        ...(resource === "time" && { people: owners }),
      });
      if (!res.success || !res.data) {
        toast.error(t("import.preview_failed"));
        return;
      }
      setDryRun(res.data);
      setStep("preview");
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  // Whose entries they are decides which ones are already there, so ask again.
  const handlePerson = (name: string, userId: string) => {
    const next = { ...people, [name]: userId };
    setPeople(next);
    handleDryRun(next);
  };

  const handleConfirmImport = async () => {
    setBusy(true);
    try {
      const res = await api.runCsvImport(resource, {
        csv: csvText,
        mapping,
        dry_run: false,
        ...(resource === "time" && { people }),
      });
      if (!res.success) {
        toast.error(t("import.import_failed"));
        return;
      }
      setResult(res.data);
      setStep("done");
      onImported();
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  const mappedFields = Object.values(mapping);
  // A customer who is a person can have the name in two columns.
  const hasPersonName =
    resource === "customers" && mappedFields.some((f) => f === "first_name" || f === "last_name");
  const missingFields = REQUIRED_FIELDS[resource].filter(
    (f) => !mappedFields.includes(f) && !(f === "name" && hasPersonName),
  );
  const isMappingValid = missingFields.length === 0;

  const sources: Source[] = APP_RESOURCES.includes(resource)
    ? ["csv", "harvest", "freshbooks"]
    : ["csv"];
  if (resource === "invoices" && backupImport) sources.push("backup");

  const sourceSwitch = sources.length > 1 && (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium mb-1.5">{t("import.source_label")}</legend>
      <div className="flex flex-wrap gap-2">
        {sources.map((value) => (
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
            {value === "csv" || value === "backup" ? t(`import.source_${value}`) : APP_NAMES[value]}
          </label>
        ))}
      </div>
    </fieldset>
  );

  const appHint =
    source === "harvest" || source === "freshbooks"
      ? t(`import_apps.${source}_${resource}`)
      : resource === "invoices"
        ? t("import.invoices_hint")
        : resource === "time"
          ? t("import_apps.csv_time")
          : null;

  const willWrite = (dryRun?.would_create ?? 0) + (dryRun?.would_update ?? 0);
  // Harvest's contacts add to customers that are there, so "0 rows ready" would be wrong.
  const onlyUpdates = !dryRun?.would_create && !!dryRun?.would_update;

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

        {source !== "backup" && step === "upload" && (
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
              handleFiles([...e.dataTransfer.files]);
            }}
          >
            {sourceSwitch}
            <p className="text-sm text-muted-foreground">{t("import.upload_description")}</p>
            {appHint && <p className="text-sm text-muted-foreground">{appHint}</p>}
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
                {dragging
                  ? t("import.drop_now")
                  : t(maxFiles > 1 ? "import_apps.choose_two" : "import.choose_file")}
              </span>
              <span className="text-xs text-muted-foreground mt-1">
                {t(resource === "time" ? "import_apps.csv_only_time" : "import.csv_only")}
              </span>
              <input
                id={`csv-file-${resource}`}
                type="file"
                accept=".csv,text/csv"
                multiple={maxFiles > 1}
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  // Let the same file be picked again after a failed read.
                  e.target.value = "";
                  handleFiles(files);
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

        {source !== "backup" && step === "map" && preview && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {plural("import.map_description", preview.total_rows, { file: fileNames })}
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
                      <td className="p-2 min-w-36">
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
                          {!!preview.custom_fields?.length && (
                            <optgroup label={t("custom_fields.title")}>
                              {preview.custom_fields.map(({ name, label }) => (
                                <option key={name} value={name}>
                                  {label}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </NativeSelect>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!!preview.lines_without_invoice && (
              <p className="text-sm text-muted-foreground">
                {t("import_apps.line_items_left", {
                  count: formatNumber(preview.lines_without_invoice),
                })}
              </p>
            )}
            {!isMappingValid && (
              <p className="text-sm text-destructive flex items-center gap-1.5">
                <AlertCircle className="h-4 w-4" />{" "}
                {t("import.required_fields", { fields: missingFields.join(", ") })}
              </p>
            )}
          </div>
        )}

        {source !== "backup" && step === "preview" && dryRun && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="h-5 w-5 text-success" />
              <span>
                {resource === "time"
                  ? t("import_apps.time_ready", {
                      count: formatNumber(dryRun.would_create ?? 0),
                      hours: formatNumber(dryRun.hours ?? 0),
                    })
                  : onlyUpdates
                    ? t("import_apps.will_update", { count: formatNumber(willWrite) })
                    : plural("import.dry_run_summary", dryRun.would_create ?? 0)}
              </span>
            </div>
            <ReportNotes
              resource={resource}
              report={onlyUpdates ? { ...dryRun, would_update: 0 } : dryRun}
            />
            {resource === "time" && !!dryRun.people?.length && (
              <div className="space-y-1.5">
                <p className="text-sm font-medium">{t("import_apps.people")}</p>
                <div className="border border-border rounded-md max-h-56 overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-muted">
                      <tr>
                        <th className="text-left p-2 font-medium">{t("import_apps.person")}</th>
                        <th className="text-right p-2 font-medium">{t("import_apps.entries")}</th>
                        <th className="text-left p-2 font-medium">{t("import_apps.account")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dryRun.people.map((person) => {
                        const name = person.name || t("import_apps.no_name");
                        return (
                          <tr key={person.name} className="border-t border-border">
                            <td className="p-2">{name}</td>
                            <td className="p-2 text-right tabular-nums">
                              {formatNumber(person.entries)}
                            </td>
                            <td className="p-2">
                              <NativeSelect
                                aria-label={`${t("import_apps.account")}: ${name}`}
                                value={people[person.name] ?? person.user_id ?? currentUserId}
                                disabled={busy}
                                onChange={(e) => handlePerson(person.name, e.target.value)}
                              >
                                {users.map((u) => (
                                  <option key={u.id} value={u.id}>
                                    {u.display_name || u.username}
                                  </option>
                                ))}
                              </NativeSelect>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {dryRun.errors.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium text-destructive flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4" />{" "}
                  {plural("import.error_count", dryRun.errors.length)}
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

        {source !== "backup" && step === "done" && result && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="h-5 w-5 text-success" />
              <span>
                {resource === "time"
                  ? t("import_apps.time_done", { count: formatNumber(result.created ?? 0) })
                  : plural("import.success_summary", (result.created ?? 0) + (result.updated ?? 0))}
              </span>
            </div>
            {/* The payments to record by hand, so the list is still there after the import. */}
            {!!dryRun?.paid_amount_unknown?.length && (
              <p className="text-sm text-muted-foreground break-words max-h-48 overflow-y-auto">
                {t("import_apps.paid_unknown", { numbers: dryRun.paid_amount_unknown.join(", ") })}
              </p>
            )}
            {!!result.failed && (
              <p className="text-sm text-muted-foreground">
                {plural("import.error_count", result.failed)}
              </p>
            )}
          </div>
        )}

        {source !== "backup" && (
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
                <Button disabled={!isMappingValid || busy} onClick={() => handleDryRun()}>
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
                <Button disabled={willWrite === 0 || busy} onClick={handleConfirmImport}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  {resource === "time"
                    ? t("import_apps.time_confirm", { count: formatNumber(willWrite) })
                    : plural("import.confirm_button", willWrite)}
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

/** What the import does besides the rows it adds, one line for each that applies. */
export function ReportNotes({ resource, report }: { resource: Resource; report: CsvImportReport }) {
  const { t, language } = useTranslation();
  const count = (key: string, value: number | undefined) =>
    value ? t(key, { count: formatNumber(value) }) : null;
  const list = (key: string, name: string, values: string[] | undefined) => {
    return values?.length ? t(key, { [name]: values.join(", ") }) : null;
  };

  // The month in words: in the business's own format, 05/12/2026 would say nothing.
  const dateRead = report.date_read
    ? t("import.date_read", {
        text: report.date_read.text,
        day: new Intl.DateTimeFormat(language, {
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }).format(new Date(report.date_read.day)),
      })
    : null;

  const notes: (string | null)[] = {
    customers: () => [
      count("import_apps.will_update", report.would_update),
      count("import_apps.customers_unchanged", report.skipped_existing),
    ],
    invoices: () => [
      count("import.invoices_new_customers", report.new_customers),
      count("import.invoices_skipped", report.skipped_existing),
      list("import_apps.written_off", "numbers", report.written_off),
      list("import_apps.paid_unknown", "numbers", report.paid_amount_unknown),
      list("import_apps.status_unknown", "statuses", report.unknown_statuses),
    ],
    time: () => [
      report.new_customers || report.new_projects
        ? t("import_apps.time_new", {
            customers: formatNumber(report.new_customers ?? 0),
            projects: formatNumber(report.new_projects ?? 0),
          })
        : null,
      count("import_apps.time_skipped", report.skipped_existing),
      count("import_apps.time_empty", report.skipped_empty),
      list("import_apps.time_currency", "customers", report.other_currency),
    ],
    products: () => [],
    expenses: () => [],
  }[resource]();

  return [dateRead, ...notes].map(
    (note): ReactNode =>
      note && (
        <p
          key={note}
          className="text-sm text-muted-foreground break-words max-h-24 overflow-y-auto"
        >
          {note}
        </p>
      ),
  );
}
