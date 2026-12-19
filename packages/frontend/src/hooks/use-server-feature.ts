import { useEffect, useState } from "react";
import { api } from "@/api/client";

type Features = { pdf_download?: boolean; backup_import?: boolean };

// One lookup per page load: the optional features this server has.
let known: Features | null = null;
let pending: Promise<Features> | null = null;

function lookup(): Promise<Features> {
  pending ??= api
    .getPublicConfig()
    .then((res) => {
      known = res.data.features ?? {};
      return known;
    })
    .catch(() => {
      pending = null;
      return {};
    });
  return pending;
}

/** True when the server reports this optional feature; false until known. */
export function useServerFeature(name: keyof Features): boolean {
  const [on, setOn] = useState(known?.[name] === true);
  useEffect(() => {
    if (known !== null) return;
    let live = true;
    lookup().then((features) => {
      if (live) setOn(features[name] === true);
    });
    return () => {
      live = false;
    };
  }, [name]);
  return on;
}
