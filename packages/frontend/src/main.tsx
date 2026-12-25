// Stays the first import, so that no other module comes before it.
import "./lib/browser-guards";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/globals.css";
// Overlay bootstrap: registers overlay/plugin routes, nav, slots, settings
// tabs, and i18n at import time (before render). OSS ships an empty stub; an
// overlay overrides @/registrations via the build's overlay resolver.
import "@/registrations";
import App from "./App";
import { initPalette } from "./hooks/use-palette";
import { I18nProvider } from "./i18n/I18nProvider";
import { scrubReport } from "./lib/error-report";

// Optional Sentry wiring — only loads if VITE_SENTRY_DSN is set at build time.
const sentryDsn = import.meta.env.VITE_SENTRY_DSN;
if (sentryDsn) {
  // Dynamic import so OSS builds without DSN skip the dep entirely.
  import("@sentry/react").then((Sentry) => {
    Sentry.init({
      dsn: sentryDsn,
      environment: import.meta.env.MODE,
      tracesSampleRate: 0,
      beforeSend: scrubReport,
    });
  });
}

// Firefox and Safari drop the files that are still on their way as soon as the tab
// goes to another address, and a reload would keep it here.
let leftAt = 0;
window.addEventListener("beforeunload", () => {
  leftAt = Date.now();
});

// After an update the server no longer has the files of the version this tab runs.
// Load the new version when the tab asks for one of them, but not again and again.
window.addEventListener("vite:preloadError", () => {
  if (Date.now() - leftAt < 3000) return;
  const last = Number(sessionStorage.getItem("inkvoice_reloaded_at"));
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem("inkvoice_reloaded_at", String(Date.now()));
  window.location.reload();
});

initPalette();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);

// Register the PWA service worker only in production builds; the dev server
// hot-reloads modules, and a stale cache there causes more pain than offline
// support is worth.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Registration is best-effort: failures fall back to normal browsing.
    });
  });
}
