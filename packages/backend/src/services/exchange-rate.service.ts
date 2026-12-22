import { getDb } from "../database/connection";
import { logger } from "../utils/logger";
import { getSetting } from "./settings.service";

/**
 * The base currency all consolidated reporting converts to. Falls back to the
 * legacy single `currency` setting, then USD, so existing single-currency
 * installs keep working without configuring anything.
 */
export function getBaseCurrency(): string {
  return getSetting("base_currency") || getSetting("currency") || "USD";
}

/**
 * The currency of a new document that names none: the customer's own, else the
 * one the workspace bills in, else USD. An expense gives no customer: what it
 * cost was paid to a vendor, whoever it is billed on to.
 */
export function newDocumentCurrency(customerId?: string | null): string {
  const customer = customerId
    ? (getDb().query("SELECT currency FROM customers WHERE id = ?").get(customerId) as {
        currency: string | null;
      } | null)
    : null;
  return customer?.currency || getSetting("currency") || "USD";
}

/** Whether documents in a foreign currency start with today's rate from the ECB. */
export function isAutoFetchEnabled(): boolean {
  return getSetting("exchange_rate_auto_fetch") === "true";
}

/**
 * Cross-rate from `from` → `to` given a EUR-based rate table (as published by
 * the ECB: 1 EUR = rate[X] units of X; EUR itself is 1). Pure + synchronous so
 * it can be unit-tested without any network. Returns null if either currency is
 * absent from the table.
 */
export function crossRate(
  eurRates: Record<string, number>,
  from: string,
  to: string,
): number | null {
  const rates: Record<string, number> = { EUR: 1, ...eurRates };
  const f = rates[from.toUpperCase()];
  const t = rates[to.toUpperCase()];
  if (!f || !t) return null;
  // base-per-unit-of-`from` = (EUR→to) / (EUR→from)
  return t / f;
}

export interface RateProvider {
  name: string;
  /** EUR-based rate table, or null when unavailable (offline, parse error…). */
  fetchEurRates(): Promise<Record<string, number> | null>;
}

const ECB_DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

/** Parse the ECB daily reference-rate XML into a { CUR: rate } map (no XML dep). */
export function parseEcbXml(xml: string): Record<string, number> {
  const out: Record<string, number> = {};
  const re = /currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g;
  let m: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex exec loop
  while ((m = re.exec(xml)) !== null) {
    const value = parseFloat(m[2]);
    if (Number.isFinite(value)) out[m[1]] = value;
  }
  return out;
}

const ecbProvider: RateProvider = {
  name: "ecb",
  async fetchEurRates() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(ECB_DAILY_URL, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) {
        logger.warn({ status: res.status }, "ECB rate fetch returned non-200");
        return null;
      }
      const xml = await res.text();
      const rates = parseEcbXml(xml);
      return Object.keys(rates).length > 0 ? rates : null;
    } catch (err) {
      // Offline / blocked / timeout — degrade gracefully to manual entry.
      logger.warn({ err }, "ECB rate fetch failed; falling back to manual entry");
      return null;
    }
  },
};

// Single provider for now; the seam keeps it swappable without touching callers.
function getProvider(): RateProvider {
  return ecbProvider;
}

// In-memory cache so a burst of form opens doesn't hammer the provider. Rates
// are daily, so a 1-hour TTL is plenty fresh while staying offline-friendly.
const CACHE_TTL_MS = 60 * 60 * 1000;
let cache: { rates: Record<string, number>; at: number } | null = null;

async function getEurRates(): Promise<Record<string, number> | null> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.rates;
  const rates = await getProvider().fetchEurRates();
  if (rates) cache = { rates, at: Date.now() };
  return rates ?? cache?.rates ?? null;
}

/**
 * Best-effort live rate (base units per 1 unit of `from`). Returns null when
 * the provider is unreachable or a currency is unknown — callers fall back to
 * manual entry / a stored rate. Never throws.
 */
export async function fetchRate(from: string, to: string): Promise<number | null> {
  if (from.toUpperCase() === to.toUpperCase()) return 1;
  const eurRates = await getEurRates();
  if (!eurRates) return null;
  return crossRate(eurRates, from, to);
}

/**
 * Gets today's rates into memory, so that knownRate() has them. Does nothing
 * when automatic rates are off: no request leaves such an install by itself.
 */
export async function loadRates(): Promise<void> {
  if (isAutoFetchEnabled()) await getEurRates();
}

/**
 * The rate to start a document in `currency` with, as far as it is known
 * without asking the network (invoices are created inside transactions): 1 in
 * the reporting currency, today's rate when rates are fetched automatically,
 * else the rate of the newest invoice or expense in that currency. A rate of 1
 * there means that nobody ever gave one. Null when there is none.
 */
export function knownRate(currency: string): number | null {
  const from = currency.toUpperCase();
  const base = getBaseCurrency().toUpperCase();
  if (from === base) return 1;
  const today = isAutoFetchEnabled() && cache ? crossRate(cache.rates, from, base) : null;
  if (today) return today;
  const last = getDb()
    .query(
      `SELECT exchange_rate FROM (
         SELECT * FROM (
           SELECT exchange_rate, issue_date AS date, created_at FROM invoices
           WHERE currency = ?1 COLLATE NOCASE AND exchange_rate > 0 AND exchange_rate != 1
             AND deleted_at IS NULL AND (type = 'invoice' OR type IS NULL)
           ORDER BY issue_date DESC, created_at DESC LIMIT 1)
         UNION ALL
         SELECT * FROM (
           SELECT exchange_rate, expense_date AS date, created_at FROM expenses
           WHERE currency = ?1 COLLATE NOCASE AND exchange_rate > 0 AND exchange_rate != 1
           ORDER BY expense_date DESC, created_at DESC LIMIT 1))
       ORDER BY date DESC, created_at DESC LIMIT 1`,
    )
    .get(from) as { exchange_rate: number } | null;
  return last?.exchange_rate ?? null;
}

/**
 * Rate to store on an invoice or expense: 1 when it's in the reporting
 * currency (so single-currency installs are always exactly consolidated), the
 * given one as it is, else the one `stored` with it while its currency stays
 * the same, else the known one. 1 when nobody knows.
 */
export function resolveExchangeRate(
  currency: string,
  given: number | undefined,
  stored?: { currency: string | null; exchange_rate: number | null },
): number {
  const cur = currency.toUpperCase();
  if (cur === getBaseCurrency().toUpperCase()) return 1;
  if (given && given > 0) return given;
  if (stored?.exchange_rate && stored.currency?.toUpperCase() === cur) return stored.exchange_rate;
  return knownRate(cur) ?? 1;
}

/** Test seam: drop the cached table so tests start from a known state. */
export function __clearRateCache(): void {
  cache = null;
}
