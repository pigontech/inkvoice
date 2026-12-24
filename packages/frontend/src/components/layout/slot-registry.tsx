// Named-slot registry for layout injection. A downstream overlay or plugin
// registers components into the OSS shell without forking layout files.
//
// Slots currently exposed:
//   - top-banners       (full width above the sidebar and the header: status and notice banners)
//   - header-right      (right-side header items — locale switcher addons)
//   - footer-links      (cross-link block in the public/portal footer)
//   - nav-extra         (extra sidebar items below the OSS nav)
//   - sidebar-footer    (sidebar footer, above the account menu; read
//                        useSidebarCompact() to follow the collapsed rail)
//   - login-oauth       (above the login form — alternative sign-in methods)
//   - login-footer      (below the login form — e.g. a sign-up link)
//   - settings-payments (top of the Settings → Payments tab; when filled, the
//                        overlay holds the gateway keys, so the notes about
//                        environment variables go, and so does PayPal unless
//                        its keys are set)
//   - settings-email    (top of the Settings → Email tab; when filled, it owns
//                        the SMTP status and test email, replacing the
//                        environment-variable hint)
//   - backup-import-upgrade (preview of a backup import that a plan limit
//                        refuses, instead of the plain text; read
//                        useBackupImport() for the preview)
//   - customer-page     (cards below the contact details on a customer's page;
//                        read useSlotCustomer() for the customer's id)
//   - company-country   (below the country of the business in the first setup,
//                        the settings and the question above the first invoice;
//                        read useSlotCountry() for the country picked there)

import { createContext, type ReactNode, useContext } from "react";
import type { BackupImportPreview } from "@/api/client";

export type SlotName =
  | "top-banners"
  | "header-right"
  | "footer-links"
  | "nav-extra"
  | "sidebar-footer"
  | "login-oauth"
  | "login-footer"
  | "settings-payments"
  | "settings-email"
  | "backup-import-upgrade"
  | "customer-page"
  | "company-country";

const slots: Record<SlotName, ReactNode[]> = {
  "top-banners": [],
  "header-right": [],
  "footer-links": [],
  "nav-extra": [],
  "sidebar-footer": [],
  "login-oauth": [],
  "login-footer": [],
  "settings-payments": [],
  "settings-email": [],
  "backup-import-upgrade": [],
  "customer-page": [],
  "company-country": [],
};

export function registerSlot(name: SlotName, node: ReactNode): void {
  slots[name].push(node);
}

export function hasSlot(name: SlotName): boolean {
  return slots[name].length > 0;
}

export function Slot({ name }: { name: SlotName }) {
  const entries = slots[name];
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((node, idx) => (
        <span key={`${name}-${idx}`}>{node}</span>
      ))}
    </>
  );
}

const SidebarCompactContext = createContext(false);

/** Wraps the sidebar's slots so their entries know when it shows icons only. */
export const SidebarCompactProvider = SidebarCompactContext.Provider;

/** True while the sidebar is the collapsed icon rail. */
export function useSidebarCompact(): boolean {
  return useContext(SidebarCompactContext);
}

interface BackupImport {
  preview: BackupImportPreview;
  /** Reads the backup again, for when the limit is gone. */
  reload: () => void;
}

const BackupImportContext = createContext<BackupImport | null>(null);

/** Wraps the import's slot so its entry knows what the backup would bring. */
export const BackupImportProvider = BackupImportContext.Provider;

/** The preview on screen; null outside the import. */
export function useBackupImport(): BackupImport | null {
  return useContext(BackupImportContext);
}

const SlotCustomerContext = createContext<string | null>(null);

/** Wraps the customer page's slot so its entries know whose page it is. */
export const SlotCustomerProvider = SlotCustomerContext.Provider;

/** The id of the customer on screen; null outside their page. */
export function useSlotCustomer(): string | null {
  return useContext(SlotCustomerContext);
}

const SlotCountryContext = createContext("");

/** The country picked for the business, saved or not, as a two-letter code; "" without one. */
export function useSlotCountry(): string {
  return useContext(SlotCountryContext);
}

/** What overlays say about the country picked for the business. */
export function CountrySlot({ country }: { country: string }) {
  return (
    <SlotCountryContext.Provider value={country.toUpperCase()}>
      <Slot name="company-country" />
    </SlotCountryContext.Provider>
  );
}
