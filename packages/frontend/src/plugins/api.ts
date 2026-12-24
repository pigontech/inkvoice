// Lightweight fetch helper for plugin API calls. The OSS `api` object is a
// closed const we can't extend from the overlay, so plugins talk to their own
// /api/v1/plugins/* endpoints through this, with the client's own session.

import { ApiError, sessionFetch } from "@/api/client";

export async function pluginFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await sessionFetch(path, options);
  const data = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    error?: string;
    code?: string;
    data?: unknown;
  };
  if (!res.ok || data?.success === false) {
    throw new ApiError(
      data?.error || `Request failed (${res.status})`,
      res.status,
      undefined,
      data?.code,
      data?.data,
    );
  }
  return data as T;
}
