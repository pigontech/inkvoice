import { useEffect, useState } from "react";
import { api } from "@/api/client";

// One lookup per page load: whether the server prints PDFs itself (PDF_RENDERER_URL is set).
let known: boolean | null = null;
let pending: Promise<boolean> | null = null;

function lookup(): Promise<boolean> {
  pending ??= api
    .getPublicConfig()
    .then((res) => {
      known = res.data.features?.pdf_download === true;
      return known;
    })
    .catch(() => {
      pending = null;
      return false;
    });
  return pending;
}

/** True when "Download PDF" can fetch a server-printed PDF; false (print the preview) until known. */
export function usePdfDownload(): boolean {
  const [on, setOn] = useState(known ?? false);
  useEffect(() => {
    if (known !== null) return;
    let live = true;
    lookup().then((value) => {
      if (live) setOn(value);
    });
    return () => {
      live = false;
    };
  }, []);
  return on;
}
