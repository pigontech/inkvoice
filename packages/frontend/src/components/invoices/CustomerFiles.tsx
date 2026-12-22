import { Download, FileText, Image as ImageIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import type { CustomerFile } from "@/lib/invoice-files";
import { formatFileSize } from "@/lib/receipt-file";
import { cn, getCurrentLocale } from "@/lib/utils";

/** The files that came with an invoice, for the customer to download. Nothing when there are none. */
export function CustomerFiles({
  files,
  url,
  className,
}: {
  files: CustomerFile[];
  url: (file: CustomerFile) => string;
  className?: string;
}) {
  const { t } = useTranslation();
  if (files.length === 0) return null;
  return (
    <section aria-label={t("public.files")} className={className}>
      <h2 className="mb-1.5 text-sm font-semibold">{t("public.files")}</h2>
      <ul className="divide-y divide-border rounded-lg border border-border bg-card text-sm">
        {files.map((file) => {
          const Icon = file.content_type === "application/pdf" ? FileText : ImageIcon;
          return (
            <li key={file.id} className="flex items-center gap-3 py-2 pr-2 pl-3">
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p
                  className="line-clamp-2 font-medium [overflow-wrap:anywhere]"
                  title={file.file_name}
                >
                  {file.file_name}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatFileSize(file.size, getCurrentLocale())}
                </p>
              </div>
              <a
                href={url(file)}
                download
                aria-label={t("public.download_file", { name: file.file_name })}
                className={cn(buttonVariants({ variant: "outline", size: "lg" }))}
              >
                <Download />
                <span className="hidden sm:inline">{t("public.download")}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
