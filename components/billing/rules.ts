/**
 * The small rules behind the credit screens, kept apart from React so they can be checked on their own:
 * which payments mode this build accepts, whether the ledger's catalog is the one this page was built with,
 * why a buy button is off, when a paid run has to wait, and how a per-minute price was worked out.
 */
import { CATALOG_VERSION, CURRENCY, MONTHLY_PLANS, TOPUP_PACKS } from "@/lib/billing/catalog";
import type { CatalogProduct, CheckoutOrder, HistoryItem, LedgerCatalog, PaymentsMode } from "@/lib/billing/ledger-browser";
import { startedMinutes } from "@/lib/billing/prices";
import { PAYMENTS_LIVE } from "@/lib/site/business";

/**
 * "signed-out": nobody is signed in. "off": signed in, but credits are not switched on in this build
 * (CREDITS_LIVE), so nothing is read. "idle": signed in, and no page has asked for the numbers yet.
 */
export type CreditsStatus = "signed-out" | "off" | "idle" | "loading" | "ready" | "error";

/**
 * The payments mode this build goes along with. The ledger saying "live" opens buying only when this build
 * says so too (PAYMENTS_LIVE in lib/site/business.ts, which needs the business details filled in); "test"
 * stays open for the ledger's admins, who are the only ones it lets check out.
 */
export function sitePaymentsMode(mode: PaymentsMode, paymentsLive: boolean = PAYMENTS_LIVE): PaymentsMode {
  return mode === "live" && !paymentsLive ? "off" : mode;
}

type BuiltProduct = { id: string; credits: number; pricePaise: number; days?: number };

function sameProducts(built: readonly BuiltProduct[], live: readonly CatalogProduct[]): boolean {
  if (built.length !== live.length) return false;
  return built.every((product) => {
    const twin = live.find((item) => item.id === product.id);
    return (
      Boolean(twin) &&
      twin!.credits === product.credits &&
      twin!.pricePaise === product.pricePaise &&
      twin!.currency === CURRENCY &&
      (product.days === undefined || twin!.days === product.days)
    );
  });
}

/** The ledger sells exactly the passes and top-ups this page shows (same version, credits, prices and days). */
export function catalogMatchesBundle(catalog: Pick<LedgerCatalog, "catalogVersion" | "currency" | "plans" | "topups">): boolean {
  return (
    catalog.catalogVersion === CATALOG_VERSION &&
    catalog.currency === CURRENCY &&
    sameProducts(MONTHLY_PLANS, catalog.plans) &&
    sameProducts(TOPUP_PACKS, catalog.topups)
  );
}

/** The order the ledger made is for the card that was clicked, at the price and credits that card shows. */
export function orderMatchesOffer(
  order: Pick<CheckoutOrder, "productId" | "amount" | "currency" | "credits">,
  offer: { id: string; pricePaise: number; credits: number; currency: string },
): boolean {
  return (
    order.productId === offer.id &&
    order.amount === offer.pricePaise &&
    order.currency === offer.currency &&
    order.credits === offer.credits
  );
}

export type BuyState = {
  /** CREDITS_LIVE in this build. */
  creditsLive: boolean;
  authLoaded: boolean;
  signedIn: boolean;
  catalogStatus: "off" | "loading" | "ready" | "failed";
  /** The ledger's mode, after sitePaymentsMode. */
  paymentsMode: PaymentsMode;
  /** catalogMatchesBundle for the catalog that was read (true while none was read). */
  catalogMatches: boolean;
  creditsStatus: CreditsStatus;
  checkoutAvailable: boolean;
  frozen: boolean;
};

/** Why the buy buttons are off, in the words they show; null when they work (or lead to sign-in). */
export function buyOffLabel(state: BuyState): string | null {
  if (!state.creditsLive) return "Payments open soon";
  if (!state.authLoaded || state.catalogStatus === "loading") return "One moment…";
  if (state.paymentsMode === "off") return "Payments open soon";
  if (!state.catalogMatches) return "Prices updating";
  // Test mode lets only the ledger's admins pay: everyone else, signed in or not, sees that payments are coming.
  if (!state.signedIn) return state.paymentsMode === "test" ? "Payments open soon" : null;
  if (state.creditsStatus === "ready") {
    if (state.checkoutAvailable) return null;
    return state.frozen ? "Account on hold" : "Payments open soon";
  }
  if (state.creditsStatus === "idle" || state.creditsStatus === "loading") return "One moment…";
  // The account couldn't be read: the ledger answers the checkout itself.
  return null;
}

export type RunBlockReason = "short" | "frozen" | "loading";

/** The words on a run button that can't start, by the reason. */
export const RUN_BLOCK_LABEL: Record<RunBlockReason, string> = {
  short: "Not enough credits",
  frozen: "Account on hold",
  loading: "Checking your credits…",
};

/**
 * Whether a paid run can start. `cost` is the price shown and `minCost` the least the media server could charge
 * for the same input (a length near a minute boundary may be measured a little shorter there). A run waits
 * while the first read of the account is still going (a new account is opened by that read, so a run sent
 * before it would be refused), is off for an account on hold, and is off when even `minCost` is above the
 * balance. When the account can't be read at all the media server decides.
 */
export function runBlock(input: {
  cost: number | null;
  minCost?: number | null;
  status: CreditsStatus;
  total: number | null;
  frozen: boolean;
}): { short: boolean; blocked: boolean; reason: RunBlockReason | null } {
  const { cost, status, total, frozen } = input;
  const none = { short: false, blocked: false, reason: null };
  if (cost === null || cost <= 0) return none;
  if (status === "signed-out" || status === "off") return none;
  if (frozen) return { short: false, blocked: true, reason: "frozen" };
  if (total === null) {
    return status === "idle" || status === "loading" ? { short: false, blocked: true, reason: "loading" } : none;
  }
  const short = cost > total;
  const least = input.minCost ?? cost;
  const blocked = short && least > total;
  return { short, blocked, reason: blocked ? "short" : null };
}

/**
 * How a per-started-minute price was worked out, shown next to it: "2 min × 6", or "2 min × 6 × 2 languages".
 * A 60.5 s file is 2 started minutes.
 */
export function minutesDetail(durationSec: number, perMinute: number, languages = 1): string | null {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
  const minutes = startedMinutes(durationSec);
  return `${minutes} min × ${perMinute}${languages > 1 ? ` × ${languages} languages` : ""}`;
}

/** A history entry's identity (entries carry no id): enough to tell a new entry from one already shown. */
export function historyKey(item: HistoryItem): string {
  return [item.at, item.kind, item.change, item.expired, item.tool ?? "", item.productName ?? "", item.reason ?? ""].join("|");
}

/** A fresh first page of history put over the list on screen: new entries go on top, loaded pages stay. */
export function mergeNewest(current: readonly HistoryItem[], firstPage: readonly HistoryItem[]): HistoryItem[] {
  if (current.length === 0) return [...firstPage];
  const seen = new Set(current.map(historyKey));
  const fresh = firstPage.filter((item) => !seen.has(historyKey(item)));
  return fresh.length > 0 ? [...fresh, ...current] : [...current];
}
