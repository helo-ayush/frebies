/**
 * The frebies credit catalog: the free daily allowance and everything that can be bought.
 *
 * Pure TypeScript with no platform APIs, so the site, the HF worker and the ledger Worker can all import it.
 * The ledger Worker prices checkout from this file and never trusts an amount sent by a browser.
 *
 * Prices are in paise (₹1 = 100 paise). Bump CATALOG_VERSION whenever a product, a price or a credit amount
 * changes; every order row records the version it was sold under.
 *
 * Credits are not money: they cannot be cashed out or moved between users.
 */

export const CATALOG_VERSION = 1;

export const CURRENCY = "INR" as const;
export type Currency = typeof CURRENCY;

/** Free credits each eligible signed-in user gets per India day. They reset (never accumulate). */
export const DAILY_FREE_CREDITS = 10;

/** The daily credits reset at 00:00 India time, UTC+05:30. */
export const DAY_RESET_TZ_OFFSET_MIN = 330;

/** A one-time top-up pack. Its credits never expire. */
export interface TopupPack {
  readonly kind: "topup";
  readonly id: string;
  readonly name: string;
  readonly credits: number;
  readonly pricePaise: number;
  readonly currency: Currency;
}

/**
 * A monthly plan: a pass paid once (no autopay). Its credits expire when the pass ends. Buying a plan while
 * one is active adds the credits and moves the end to max(current end, now + days).
 */
export interface MonthlyPlan {
  readonly kind: "plan";
  readonly id: string;
  readonly name: string;
  readonly credits: number;
  readonly days: number;
  readonly pricePaise: number;
  readonly currency: Currency;
}

export type Product = TopupPack | MonthlyPlan;

export const TOPUP_PACKS: readonly TopupPack[] = Object.freeze([
  Object.freeze({ kind: "topup", id: "topup-100", name: "100 credits", credits: 100, pricePaise: 9_900, currency: CURRENCY }),
  Object.freeze({ kind: "topup", id: "topup-275", name: "275 credits", credits: 275, pricePaise: 24_900, currency: CURRENCY }),
  Object.freeze({ kind: "topup", id: "topup-600", name: "600 credits", credits: 600, pricePaise: 49_900, currency: CURRENCY }),
] as const);

export const MONTHLY_PLANS: readonly MonthlyPlan[] = Object.freeze([
  Object.freeze({ kind: "plan", id: "plan-starter", name: "Starter", credits: 200, days: 30, pricePaise: 14_900, currency: CURRENCY }),
  Object.freeze({ kind: "plan", id: "plan-plus", name: "Plus", credits: 450, days: 30, pricePaise: 29_900, currency: CURRENCY }),
  Object.freeze({ kind: "plan", id: "plan-pro", name: "Pro", credits: 1_100, days: 30, pricePaise: 69_900, currency: CURRENCY }),
] as const);

export const PRODUCTS: readonly Product[] = Object.freeze([...TOPUP_PACKS, ...MONTHLY_PLANS]);

/** Looks a product up by id. Returns undefined for anything that is not exactly a catalog id. */
export function findProduct(id: unknown): Product | undefined {
  if (typeof id !== "string") return undefined;
  return PRODUCTS.find((p) => p.id === id);
}

/** "₹99", "₹1,099", "₹1,00,000" (Indian digit grouping; paise shown only when not whole rupees). */
export function formatInr(paise: number): string {
  if (!Number.isFinite(paise) || !Number.isInteger(paise) || paise < 0) throw new RangeError("paise must be a whole, non-negative number");
  const rupees = Math.floor(paise / 100);
  const rest = paise % 100;
  const digits = String(rupees);
  let grouped = digits;
  if (digits.length > 3) {
    const head = digits.slice(0, -3);
    const tail = digits.slice(-3);
    grouped = `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${tail}`;
  }
  return rest === 0 ? `₹${grouped}` : `₹${grouped}.${String(rest).padStart(2, "0")}`;
}

const DAY_MS = 86_400_000;
const OFFSET_MS = DAY_RESET_TZ_OFFSET_MIN * 60_000;

function assertTime(ms: number): void {
  if (typeof ms !== "number" || !Number.isFinite(ms)) throw new RangeError("time must be a finite number of milliseconds");
}

/** The India calendar day ("YYYY-MM-DD") that contains the instant `ms`. */
export function indiaDayOf(ms: number): string {
  assertTime(ms);
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant (ms since epoch) of the next 00:00 India time after `ms`, when the daily credits reset. */
export function nextDailyResetAt(ms: number): number {
  assertTime(ms);
  const shifted = ms + OFFSET_MS;
  return Math.floor(shifted / DAY_MS) * DAY_MS + DAY_MS - OFFSET_MS;
}
