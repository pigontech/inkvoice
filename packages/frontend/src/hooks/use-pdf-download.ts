import { useServerFeature } from "./use-server-feature";

/** True when "Download PDF" can fetch a server-printed PDF (PDF_RENDERER_URL is set); false (print the preview) until known. */
export function usePdfDownload(): boolean {
  return useServerFeature("pdf_download");
}
