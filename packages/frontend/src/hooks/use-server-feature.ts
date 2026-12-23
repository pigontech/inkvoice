import { useEffect, useState } from "react";
import { api } from "@/api/client";

type Config = Awaited<ReturnType<typeof api.getPublicConfig>>["data"];
type Features = NonNullable<Config["features"]>;
type Limits = NonNullable<Config["limits"]>;

// One lookup per page load: the optional features this server has, and its limits.
let known: Config | null = null;
let pending: Promise<Config | null> | null = null;

function lookup(): Promise<Config | null> {
  pending ??= api
    .getPublicConfig()
    .then((res) => {
      known = res.data;
      return known;
    })
    .catch(() => {
      pending = null;
      return null;
    });
  return pending;
}

function useServerConfig<T>(pick: (config: Config | null) => T): T {
  const [value, setValue] = useState(() => pick(known));
  // biome-ignore lint/correctness/useExhaustiveDependencies: callers pick the same field each time
  useEffect(() => {
    if (known !== null) {
      // It may have come in since the first render.
      setValue(() => pick(known));
      return;
    }
    let live = true;
    lookup().then((config) => {
      if (live) setValue(() => pick(config));
    });
    return () => {
      live = false;
    };
  }, []);
  return value;
}

/** True when the server reports this optional feature; false until known. */
export function useServerFeature(name: keyof Features): boolean {
  return useServerConfig((config) => config?.features?.[name] === true);
}

/** The largest files the server takes; null until known. */
export function useServerLimits(): Limits | null {
  return useServerConfig((config) => config?.limits ?? null);
}
