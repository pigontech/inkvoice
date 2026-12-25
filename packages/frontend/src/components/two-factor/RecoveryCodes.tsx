import { Copy, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import { copyText } from "@/lib/copy-text";
import { downloadRecoveryCodes, recoveryCodesText } from "@/lib/two-factor";
import { useAuthStore } from "@/stores/auth.store";

/** The new recovery codes, inside a dialog that closes only from here. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { t } = useTranslation();
  const username = useAuthStore((s) => s.user?.username ?? "");
  const [saved, setSaved] = useState(false);
  // The field that had the focus is gone, so the dialog reads on from here.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);

  const copy = async () => {
    try {
      await copyText(codes.join("\n"));
      toast.success(t("two_factor.codes_copied"));
    } catch {
      toast.error(t("common.copy_failed"));
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1} className="outline-none">
          {t("two_factor.codes_title")}
        </DialogTitle>
        <DialogDescription>{t("two_factor.codes_info")}</DialogDescription>
      </DialogHeader>
      <ul
        aria-label={t("two_factor.recovery_codes")}
        className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border border-border bg-muted/50 p-3 text-center font-mono text-[13px] select-text"
      >
        {codes.map((code) => (
          <li key={code} className="whitespace-nowrap">
            {code}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={copy}>
          <Copy /> {t("common.copy")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            downloadRecoveryCodes(
              recoveryCodesText(codes, `${username} · ${window.location.host}`, t),
            )
          }
        >
          <Download /> {t("two_factor.download")}
        </Button>
      </div>
      <label className="flex items-center gap-2">
        <Checkbox checked={saved} onCheckedChange={setSaved} />
        <span className="text-sm">{t("two_factor.saved")}</span>
      </label>
      <DialogFooter>
        <Button type="button" disabled={!saved} onClick={onDone}>
          {t("two_factor.done")}
        </Button>
      </DialogFooter>
    </>
  );
}
