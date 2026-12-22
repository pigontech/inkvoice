import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import { type InvoiceFile, splitFileName } from "@/lib/invoice-files";

interface Props {
  /** The file to rename; the dialog is open while there is one. */
  file: InvoiceFile | null;
  onClose: () => void;
  onRename: (file: InvoiceFile, name: string) => Promise<void>;
}

/** Renames a file. Its ending says what it is, so that part stays. */
export function RenameFileDialog({ file, onClose, onRename }: Props) {
  const { t } = useTranslation();
  const { stem, ending } = splitFileName(file?.file_name ?? "");
  const [name, setName] = useState(stem);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (file) setName(splitFileName(file.file_name).stem);
  }, [file]);

  const changed = name.trim() !== "" && name.trim() !== stem;

  const handleSubmit = async () => {
    if (!file || !changed || saving) return;
    setSaving(true);
    await onRename(file, `${name.trim()}${ending}`);
    setSaving(false);
  };

  return (
    <FormDialog
      open={!!file}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      dirty={changed && !saving}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("invoice_files.rename_title")}</DialogTitle>
        </DialogHeader>
        <div className="py-2">
          <FormField
            label={t("invoice_files.name")}
            hint={t("invoice_files.name_hint", { ending })}
          >
            <Input
              value={name}
              maxLength={190}
              onChange={(e) => setName(e.target.value)}
              // Not a form of its own: this dialog also opens from the invoice form.
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                handleSubmit();
              }}
            />
          </FormField>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={handleSubmit} disabled={!changed || saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
