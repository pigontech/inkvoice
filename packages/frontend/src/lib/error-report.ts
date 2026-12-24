import type { ErrorEvent } from "@sentry/react";

/** An id or a token between two slashes, as in the server's utils/sentry.ts. */
const ID = /^(?:(?=[\w.-]*[\dA-Z_])[\w.-]{16,}|[\w.-]{32,})$/;

/** An address without its query and its ids: the one in a customer's link opens the document. */
const withoutIds = (address: string) =>
  address
    .replace(/[?#].*$/, "")
    .split("/")
    // What comes first, or after "//", is no part of the path: it is the host.
    .map((part, i, parts) => {
      const host = i === 0 || (i > 1 && parts[i - 1] === "");
      return !host && ID.test(part) ? ":id" : part;
    })
    .join("/");

/** What an error report may leave the browser with: no name, no email address, no link that opens something. */
export function scrubReport(event: ErrorEvent): ErrorEvent {
  if (event.user) {
    delete event.user.email;
    delete event.user.username;
  }
  const { request } = event;
  if (request?.url) request.url = withoutIds(request.url);
  if (request?.headers?.Referer) request.headers.Referer = withoutIds(request.headers.Referer);
  if (event.transaction) event.transaction = withoutIds(event.transaction);
  for (const { data } of event.breadcrumbs ?? []) {
    for (const field of ["url", "from", "to"]) {
      if (typeof data?.[field] === "string") data[field] = withoutIds(data[field]);
    }
  }
  return event;
}
