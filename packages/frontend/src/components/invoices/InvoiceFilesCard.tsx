import {
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  MoreHorizontal,
  Pencil,
  Repeat,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { RenameFileDialog } from "@/components/invoices/RenameFileDialog";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/i18n";
import { serverTime, toLocalIsoDate } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import {
  type InvoiceFile,
  type InvoiceFileProblem,
  invoiceFileProblem,
  refusedInvoiceFile,
  roomLeft,
} from "@/lib/invoice-files";
import { formatFileSize, RECEIPT_ACCEPT } from "@/lib/receipt-file";
import { cn, formatDate, getCurrentLocale } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface Props {
  /** Null while a new invoice has no draft yet. */
  invoiceId: string | null;
  /** May the user add, change and delete files? Opening them needs no more than seeing the invoice. */
  canEdit: boolean;
  /**
   * Called before files are added to an invoice without a draft: saves it and
   * gives its id, or null when it can't be saved yet.
   */
  saveDraft?: () => Promise<string | null>;
  titleClassName?: string;
}

/**
 * The files on an invoice, such as a timesheet or a delivery note, and which
 * of them the customer gets. Left out when there is nothing to see or to do.
 */
export function InvoiceFilesCard({ invoiceId, canEdit, saveDraft, titleClassName }: Props) {
  const { t } = useTranslation();
  const isDemo = useSettingsStore((s) => s.settings.demo_mode === "true");
  const canAdd = canEdit && !isDemo;
  const [files, setFiles] = useState<InvoiceFile[]>([]);
  const [repeated, setRepeated] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [renaming, setRenaming] = useState<InvoiceFile | null>(null);
  const [deleting, setDeleting] = useState<InvoiceFile | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Only the newest answer counts: a list asked for before an upload lacks it.
  const lastLoad = useRef(0);

  const load = useCallback(async (id: string) => {
    const thisLoad = ++lastLoad.current;
    try {
      const res = await api.listInvoiceFiles(id);
      if (thisLoad !== lastLoad.current) return;
      setFiles(res.data);
      setRepeated(!!res.recurring);
      setState("ready");
    } catch {
      if (thisLoad === lastLoad.current) setState("failed");
    }
  }, []);

  useEffect(() => {
    setFiles([]);
    setRepeated(false);
    if (!invoiceId) {
      setState("ready");
      return;
    }
    setState("loading");
    load(invoiceId);
    return () => {
      lastLoad.current++;
    };
  }, [invoiceId, load]);

  const size = (bytes: number) => formatFileSize(bytes, getCurrentLocale());
  const room = roomLeft(files);

  const refuse = (file: File, problem: InvoiceFileProblem, left: number) => {
    toast.error(
      t("invoice_files.not_added", {
        name: file.name,
        reason: t(`invoice_files.${problem}`, { size: size(file.size), left: size(left) }),
      }),
    );
  };

  const add = async (picked: File[]) => {
    if (picked.length === 0 || adding) return;
    setAdding(true);
    try {
      // Nothing is saved for files that can't be added anyway.
      const wanted = picked.filter((file) => {
        const problem = invoiceFileProblem(file, roomLeft([]));
        if (problem) refuse(file, problem, room.bytes);
        return !problem;
      });
      if (wanted.length === 0) return;
      const id = invoiceId ?? (await saveDraft?.());
      if (!id) return;

      const onInvoice = [...files];
      for (const file of wanted) {
        const left = roomLeft(onInvoice);
        let problem = invoiceFileProblem(file, left);
        if (!problem) {
          try {
            onInvoice.push((await api.addInvoiceFile(id, file)).data);
            continue;
          } catch (err: unknown) {
            problem = refusedInvoiceFile(err);
            if (!problem) {
              toast.error(
                t("invoice_files.not_added", { name: file.name, reason: formatApiError(err, t) }),
              );
              continue;
            }
          }
        }
        refuse(file, problem, left.bytes);
      }
      if (onInvoice.length > files.length) toast.success(t("invoice_files.added"));
      await load(id);
    } finally {
      setAdding(false);
    }
  };

  const change = async (file: InvoiceFile, to: { file_name?: string; for_customer?: boolean }) => {
    if (!invoiceId) return;
    const put = (next: InvoiceFile) =>
      setFiles((list) => list.map((f) => (f.id === next.id ? next : f)));
    if (to.for_customer !== undefined) put({ ...file, for_customer: to.for_customer });
    try {
      put((await api.updateInvoiceFile(invoiceId, file.id, to)).data);
      setRenaming(null);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
      await load(invoiceId);
    }
  };

  const remove = async () => {
    if (!invoiceId || !deleting) return;
    setDeletePending(true);
    try {
      await api.deleteInvoiceFile(invoiceId, deleting.id);
      toast.success(t("invoice_files.deleted"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setDeletePending(false);
      setDeleting(null);
      await load(invoiceId);
    }
  };

  if (!canEdit && files.length === 0 && state !== "failed") return null;

  return (
    <Card
      onDragOver={(e) => {
        if (!canAdd || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!canAdd || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(false);
        add(Array.from(e.dataTransfer.files));
      }}
    >
      <CardHeader>
        <CardTitle className={titleClassName}>{t("invoice_files.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {state === "failed" && (
          <div className="flex flex-wrap items-center gap-2 text-destructive">
            {t("invoice_files.load_failed")}
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => invoiceId && load(invoiceId)}
            >
              {t("common.retry")}
            </Button>
          </div>
        )}
        {repeated && (
          <p className="flex items-start gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            <Repeat className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {t("invoice_files.repeated")}
          </p>
        )}
        {invoiceId && files.length > 0 && (
          <ul className="divide-y divide-border">
            {files.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                size={size(file.size)}
                url={(download) => api.invoiceFileUrl(invoiceId, file.id, download)}
                canEdit={canEdit}
                onVisible={(visible) => change(file, { for_customer: visible })}
                onRename={() => setRenaming(file)}
                onDelete={() => setDeleting(file)}
              />
            ))}
          </ul>
        )}
        {canEdit && state !== "failed" && (
          <>
            {isDemo ? (
              <p className="rounded-md border border-dashed border-border-strong p-3 text-xs text-muted-foreground">
                {t("invoice_files.demo")}
              </p>
            ) : (
              <div
                className={cn(
                  "rounded-md border border-dashed border-border-strong p-3 transition-colors",
                  dragging && "border-primary bg-primary/5",
                )}
              >
                <input
                  ref={input}
                  type="file"
                  multiple
                  accept={RECEIPT_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    // Cleared so choosing the same file again still fires.
                    e.target.value = "";
                    add(picked);
                  }}
                />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={adding || state === "loading" || room.files === 0}
                    onClick={() => input.current?.click()}
                  >
                    {adding ? <Loader2 className="animate-spin" /> : <Upload />}
                    {t("invoice_files.add")}
                  </Button>
                  <span className="hidden text-xs text-muted-foreground sm:inline">
                    {t("invoice_files.drop")}
                  </span>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("invoice_files.hint")}{" "}
                  {t("invoice_files.left", { size: size(room.bytes), count: room.files })}
                </p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">{t("invoice_files.customer_hint")}</p>
          </>
        )}
      </CardContent>

      <RenameFileDialog
        file={renaming}
        onClose={() => setRenaming(null)}
        onRename={(file, name) => change(file, { file_name: name })}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t("invoice_files.delete_title")}
        description={t("invoice_files.delete_description", { name: deleting?.file_name ?? "" })}
        variant="destructive"
        confirmLabel={t("common.delete")}
        onConfirm={remove}
        loading={deletePending}
      />
    </Card>
  );
}

function FileRow({
  file,
  size,
  url,
  canEdit,
  onVisible,
  onRename,
  onDelete,
}: {
  file: InvoiceFile;
  size: string;
  url: (download: boolean) => string;
  canEdit: boolean;
  onVisible: (visible: boolean) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const Icon = file.content_type === "application/pdf" ? FileText : ImageIcon;
  const added = formatDate(toLocalIsoDate(new Date(serverTime(file.created_at))));
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-0">
        <a
          id={`${id}-name`}
          href={url(false)}
          target="_blank"
          rel="noreferrer"
          title={file.file_name}
          className="line-clamp-2 font-medium [overflow-wrap:anywhere] underline-offset-4 hover:underline"
        >
          {file.file_name}
        </a>
        <p className="mt-0.5 text-xs [overflow-wrap:anywhere] text-muted-foreground">
          {[size, file.created_by, added].filter(Boolean).join(" · ")}
        </p>
      </div>
      {canEdit ? (
        <div className="order-last flex w-full items-center gap-2 pl-7 sm:order-none sm:w-auto sm:pl-0">
          <Switch
            id={`${id}-visible`}
            checked={file.for_customer}
            onCheckedChange={onVisible}
            aria-labelledby={`${id}-visible-label ${id}-name`}
          />
          <Label
            id={`${id}-visible-label`}
            htmlFor={`${id}-visible`}
            className="text-xs font-normal"
          >
            {t("invoice_files.for_customer")}
          </Label>
        </div>
      ) : (
        !file.for_customer && <Badge variant="secondary">{t("invoice_files.internal")}</Badge>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("invoice_files.actions", { name: file.file_name })}
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuItem
            render={
              <a href={url(true)} download>
                <Download className="mr-2 h-4 w-4" /> {t("invoice_files.download")}
              </a>
            }
          />
          {canEdit && (
            <>
              <DropdownMenuItem onClick={onRename}>
                <Pencil className="mr-2 h-4 w-4" /> {t("invoice_files.rename")}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 className="mr-2 h-4 w-4" /> {t("common.delete")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
