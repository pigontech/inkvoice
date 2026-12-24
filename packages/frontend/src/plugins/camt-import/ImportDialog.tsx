// Imports a bank file: picks it, says how a CSV is read when that isn't known
// from an earlier one, and tells what came of it.

import { FileUp, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmationCheckbox } from "@/components/invoices/ConfirmationCheckbox";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { useConfirmationChoice } from "@/hooks/use-confirmation-choice";
import { usePlural } from "@/hooks/use-plural";
import { type TFunction, useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { cn, formatCurrency, formatDate, formatNumber } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";
import {
  bankApi,
  COLUMN_ROLES,
  type ColumnRole,
  type CsvLayout,
  ENCODINGS,
  type FileLook,
  type ImportResult,
  SEPARATORS,
} from "./api";

/** Why a file was refused, in the app's own words where there are some. */
function refusal(err: unknown, t: TFunction): string {
  const key = `bank_import.refused.${(err as { code?: string }).code}`;
  const text = t(key);
  return text === key ? formatApiError(err, t) : text;
}

interface Props {
  onClose: () => void;
  onImported: () => void;
}

export function ImportDialog({ onClose, onImported }: Props) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const [look, setLook] = useState<FileLook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outgoing, setOutgoing] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const confirmation = useConfirmationChoice();
  // Only the answer to the last look counts.
  const latest = useRef(0);

  const lookAt = async (next: File, layout?: Partial<CsvLayout>) => {
    const turn = ++latest.current;
    setBusy(true);
    setError(null);
    try {
      const answer = await bankApi.preview(next, layout);
      if (turn !== latest.current) return;
      setFile(next);
      setLook(answer);
    } catch (err: unknown) {
      if (turn === latest.current) setError(refusal(err, t));
    } finally {
      if (turn === latest.current) setBusy(false);
    }
  };

  const runImport = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await bankApi.importFile(file, {
        layout: look?.csv?.layout,
        outgoing,
        sendConfirmation: confirmation.value,
      });
      setResult(answer);
      onImported();
      if (answer.paid > 0 && confirmation.value) {
        toast.success(t("payment_confirmation.toast_background"));
      }
    } catch (err: unknown) {
      setError(refusal(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={cn(
          "max-h-[calc(100dvh-2rem)] overflow-y-auto",
          look?.csv && !result && "sm:max-w-2xl",
        )}
      >
        <DialogHeader>
          <DialogTitle>{t("bank_import.import_title")}</DialogTitle>
        </DialogHeader>

        {result ? (
          <ResultText result={result} leftOut={!outgoing} />
        ) : !look ? (
          // biome-ignore lint/a11y/noStaticElementInteractions: a file can also be picked with the field inside
          <div
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const [dropped] = e.dataTransfer.files;
              if (dropped) lookAt(dropped);
            }}
          >
            <label
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed border-border p-8 text-center transition-colors hover:bg-accent/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                dragging && "border-primary bg-primary/5",
                busy && "pointer-events-none opacity-60",
              )}
            >
              {busy ? (
                <Loader2 className="mb-2 h-8 w-8 animate-spin text-muted-foreground" />
              ) : (
                <FileUp className="mb-2 h-8 w-8 text-muted-foreground" />
              )}
              <span className="text-sm">{t("bank_import.choose_file")}</span>
              <span className="mt-1 text-xs text-muted-foreground">{t("bank_import.formats")}</span>
              <input
                type="file"
                accept=".xml,.ofx,.qfx,.csv,.txt"
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  // Let the same file be picked again after a refusal.
                  e.target.value = "";
                  if (picked) lookAt(picked);
                }}
              />
            </label>
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{file?.name}</p>
            {look.csv && file && (
              <CsvReading csv={look.csv} onChange={(layout) => lookAt(file, layout)} />
            )}
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox className="mt-0.5" checked={outgoing} onCheckedChange={setOutgoing} />
              <span>{t("bank_import.include_outgoing")}</span>
            </label>
            {confirmation.offered && (
              <ConfirmationCheckbox
                checked={confirmation.checked}
                onChange={confirmation.setChecked}
              />
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          {result ? (
            <Button onClick={onClose}>{t("common.close")}</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              {look && (
                <Button onClick={runImport} disabled={busy || !!look.csv?.questions.length}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t("bank_import.import")}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- How a CSV is read ---------------------------------------------------

type Csv = NonNullable<FileLook["csv"]>;

const SEPARATOR_KEYS: Record<string, string> = {
  ";": "semicolon",
  ",": "comma",
  "\t": "tab",
  "|": "bar",
};

function CsvReading({ csv, onChange }: { csv: Csv; onChange: (l: Partial<CsvLayout>) => void }) {
  const { t } = useTranslation();
  const plural = usePlural();
  const business = useSettingsStore((s) => s.settings.currency) || "USD";
  const { layout, questions, columns, sample } = csv;
  // A file like an earlier one needs no answers, so they are folded away.
  const [open, setOpen] = useState(!csv.remembered);
  const change = (patch: Partial<CsvLayout>) => onChange({ ...layout, ...patch });
  // Other cells come out, so what was said about the columns no longer holds.
  const splitBy = (separator: string) => onChange({ encoding: layout.encoding, separator });

  const setRole = (index: number, role: ColumnRole | "") => {
    const kept = Object.entries(layout.columns).filter(
      ([column, own]) => Number(column) !== index && (own !== role || role === "text"),
    );
    change({ columns: Object.fromEntries(role ? [...kept, [index, role]] : kept) });
  };
  const asks = (question: Csv["questions"][number]) => questions.includes(question);
  const hasCurrency = Object.values(layout.columns).includes("currency");

  return (
    <div className="space-y-4">
      {open ? (
        <>
          <div>
            <p className="text-sm font-medium">{t("bank_import.columns")}</p>
            <p className="text-xs text-muted-foreground">{t("bank_import.columns_hint")}</p>
            {asks("columns") && (
              <p className="mt-1 text-xs text-warning">{t("bank_import.asks_columns")}</p>
            )}
            <ul className="mt-2 divide-y rounded-md border sm:max-h-72 sm:overflow-y-auto">
              {columns.map(({ index, name, samples }) => {
                const label = name ?? t("bank_import.column", { number: index + 1 });
                return (
                  <li key={index} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{label}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {samples.join(" · ")}
                      </div>
                    </div>
                    <NativeSelect
                      className="w-46 shrink-0 sm:w-52"
                      aria-label={label}
                      value={layout.columns[index] ?? ""}
                      onChange={(e) => setRole(index, e.target.value as ColumnRole | "")}
                    >
                      <option value="">{t("bank_import.role.none")}</option>
                      {COLUMN_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {t(`bank_import.role.${role}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              label={t("bank_import.date_order")}
              error={asks("date_order") ? t("bank_import.asks_date_order") : undefined}
            >
              <NativeSelect
                value={layout.date_order ?? ""}
                onChange={(e) => change({ date_order: e.target.value as "dmy" | "mdy" })}
              >
                {!layout.date_order && <option value="">{t("bank_import.choose")}</option>}
                <option value="dmy">{t("bank_import.day_first")}</option>
                <option value="mdy">{t("bank_import.month_first")}</option>
              </NativeSelect>
            </FormField>
            <FormField
              label={t("bank_import.decimal")}
              error={asks("decimal") ? t("bank_import.asks_decimal") : undefined}
            >
              <NativeSelect
                value={layout.decimal ?? ""}
                onChange={(e) => change({ decimal: e.target.value as "." | "," })}
              >
                {!layout.decimal && <option value="">{t("bank_import.choose")}</option>}
                <option value=",">1.234,56</option>
                <option value=".">1,234.56</option>
              </NativeSelect>
            </FormField>
            {!hasCurrency && (
              <FormField
                label={t("bank_import.currency")}
                error={asks("currency") ? t("bank_import.asks_currency") : undefined}
              >
                <CurrencyCombobox
                  value={layout.currency ?? ""}
                  onChange={(currency) => change({ currency })}
                />
                {asks("currency") && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => change({ currency: business })}
                  >
                    {t("bank_import.use_currency", { currency: business })}
                  </Button>
                )}
              </FormField>
            )}
            <FormField label={t("bank_import.separator")}>
              <NativeSelect value={layout.separator} onChange={(e) => splitBy(e.target.value)}>
                {SEPARATORS.map((separator) => (
                  <option key={separator} value={separator}>
                    {t(`bank_import.separators.${SEPARATOR_KEYS[separator]}`)}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label={t("bank_import.encoding")} hint={t("bank_import.encoding_hint")}>
              <NativeSelect
                value={layout.encoding}
                onChange={(e) => change({ encoding: e.target.value as CsvLayout["encoding"] })}
              >
                {ENCODINGS.map((encoding) => (
                  <option key={encoding} value={encoding}>
                    {t(`bank_import.encodings.${encoding}`)}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          </div>
        </>
      ) : (
        <p className="text-sm">
          {t("bank_import.remembered")}{" "}
          <Button variant="link" size="sm" className="h-auto px-0" onClick={() => setOpen(true)}>
            {t("bank_import.change")}
          </Button>
        </p>
      )}

      {sample.lines.length > 0 && (
        <div>
          <p className="text-sm font-medium">
            {t("bank_import.sample")}{" "}
            <span className="font-normal text-muted-foreground">
              ({plural("bank_import.bookings", sample.total)})
            </span>
          </p>
          <ul className="mt-2 divide-y rounded-md border">
            {sample.lines.map((line, i) => (
              <li key={i} className="flex items-baseline gap-3 px-3 py-1.5 text-xs">
                <span className="shrink-0 tabular-nums">
                  {line.date ? formatDate(line.date) : "?"}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {[line.name, ...line.refs].filter(Boolean).join(" · ")}
                </span>
                <span className="shrink-0 font-medium tabular-nums">
                  {line.currency
                    ? formatCurrency(line.amount, line.currency)
                    : formatNumber(line.amount, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                </span>
              </li>
            ))}
          </ul>
          {sample.unreadable.length > 0 && (
            <p className="mt-2 text-xs text-warning">
              {t("bank_import.unreadable", {
                lines: sample.unreadable.map((line) => line.position).join(", "),
              })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ---- What came of it -----------------------------------------------------

function ResultText({ result, leftOut }: { result: ImportResult; leftOut: boolean }) {
  const { t } = useTranslation();
  const plural = usePlural();
  const { rows, paid, pending, known_outgoing } = result;
  const count = (test: (row: ImportResult["rows"][number]) => boolean) => rows.filter(test).length;
  const unreadable = rows.filter((row) => row.status === "invalid");
  const knownIn = count((row) => row.status === "duplicate");
  const waiting = rows.length - paid - knownIn - unreadable.length;
  const known = knownIn + known_outgoing;
  const outgoing = result.outgoing - known_outgoing;
  const texts = [
    paid > 0 && plural("bank_import.result_paid", paid),
    waiting > 0 && plural("bank_import.result_waiting", waiting),
    known > 0 && plural("bank_import.result_known", known),
    pending > 0 && plural("bank_import.result_pending", pending),
    outgoing > 0 &&
      plural(leftOut ? "bank_import.result_left_out" : "bank_import.result_outgoing", outgoing),
    unreadable.length > 0 &&
      t("bank_import.unreadable", { lines: unreadable.map((row) => row.position).join(", ") }),
  ].filter((text) => text !== false);
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm" aria-live="polite">
      {texts.map((text) => (
        <li key={text}>{text}</li>
      ))}
    </ul>
  );
}
