"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord, dayText, pricePerCredit } from "@/components/billing/format";
import { buyOffLabel, catalogMatchesBundle } from "@/components/billing/rules";
import { useCatalog } from "@/components/billing/useCatalog";
import { useCheckout, type CheckoutPhase } from "@/components/billing/useCheckout";
import { AppIcon } from "@/components/icons/AppIcon";
import { buttonClasses } from "@/components/ui/Button";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { MONTHLY_PLANS, TOPUP_PACKS, formatInr, type MonthlyPlan, type TopupPack } from "@/lib/billing/catalog";
import { dubCost, sttCost, upscaleCost } from "@/lib/billing/prices";
import { CREDITS_LIVE } from "@/lib/site/business";

/**
 * The passes and top-ups with their buy buttons, for /pricing and /account. Prices and credits come from
 * lib/billing/catalog.ts (the ledger charges the same numbers; the browser never sends a price).
 *
 * Buy buttons (components/billing/rules.ts, buyOffLabel): off with "Payments open soon" while credits or
 * payments are off, or the ledger is in test mode for anyone it doesn't let pay; off with "Prices updating"
 * when the ledger sells other prices than this page shows; signed out -> sign in, then back here; signed in ->
 * Razorpay checkout (components/billing/useCheckout.ts), which opens only for an order matching the card.
 */

const BUSY_LABEL: Partial<Record<CheckoutPhase, string>> = {
  starting: "Starting…",
  open: "Paying…",
  verifying: "Checking…",
  confirming: "Confirming…",
};

const PASS_TERMS = "30 days · paid once · no autopay";

type Offer = (MonthlyPlan | TopupPack) & { terms: string; buyLabel: string };

const PASSES: Offer[] = MONTHLY_PLANS.map((plan) => ({
  ...plan,
  terms: plan.days === 30 ? PASS_TERMS : `${plan.days} days · paid once · no autopay`,
  buyLabel: `Buy ${plan.name}`,
}));

const TOPUPS: Offer[] = TOPUP_PACKS.map((pack) => ({ ...pack, terms: "Never expire", buyLabel: `Buy ${pack.credits} credits` }));

function useBuyState(returnTo: "/pricing" | "/account") {
  const { isLoaded, isSignedIn, user } = useAuthSession();
  // Selling needs the account (can this person check out, is it on hold): read it while this is on screen.
  const credits = useCredits({ load: true });
  const catalog = useCatalog();
  const checkout = useCheckout();
  const signInHref = `/sign-in?redirect_url=${encodeURIComponent(sanitizeRedirectUrl(returnTo, returnTo))}`;

  /** Why the buttons are off, in the words they show; null when they work. */
  const offLabel = buyOffLabel({
    creditsLive: CREDITS_LIVE,
    authLoaded: isLoaded,
    signedIn: Boolean(isSignedIn),
    catalogStatus: catalog.status,
    paymentsMode: catalog.paymentsMode,
    catalogMatches: catalog.catalog ? catalogMatchesBundle(catalog.catalog) : true,
    creditsStatus: credits.status,
    checkoutAvailable: credits.checkoutAvailable,
    frozen: credits.frozen,
  });

  // The pass this account has now (still running), and how many of its credits are left.
  const activePlan = credits.plan && credits.plan.expiresAt > Date.now() ? credits.plan : null;
  const planLeft = credits.balance?.plan ?? 0;

  return { isLoaded, isSignedIn, user, catalog, checkout, offLabel, signInHref, activePlan, planLeft };
}

type BuyState = ReturnType<typeof useBuyState>;

/** How a pass card relates to the pass the account already has. */
type PassRelation = "none" | "current" | "current-used" | "upgrade" | "smaller";

function passRelation(offer: Offer, buy: BuyState): PassRelation {
  if (offer.kind !== "plan" || !buy.activePlan) return "none";
  const current = MONTHLY_PLANS.find((plan) => plan.id === buy.activePlan?.id);
  if (offer.id === buy.activePlan.id) return buy.planLeft > 0 ? "current" : "current-used";
  if (!current) return "none";
  return offer.pricePaise > current.pricePaise ? "upgrade" : "smaller";
}

/** A buy button that can't be used: readable text on a flat grey, so the reason is easy to read. */
function OffButton({ children }: { children: ReactNode }) {
  return (
    <button
      type="button"
      disabled
      className="flex h-10 w-full cursor-not-allowed items-center justify-center whitespace-nowrap rounded-md bg-active px-3 text-[13.5px] font-medium text-muted"
    >
      {children}
    </button>
  );
}

function BuyButton({ offer, buy, strong }: { offer: Offer; buy: BuyState; strong: boolean }) {
  const { checkout, offLabel, isSignedIn, signInHref } = buy;
  const phase = checkout.state.phase;
  const mine = checkout.state.productId === offer.id;
  const busy = phase === "starting" || phase === "open" || phase === "verifying" || phase === "confirming";

  const look = buttonClasses(strong ? "primary" : "secondary", "md", "min-h-10 w-full");

  if (offLabel) return <OffButton>{offLabel}</OffButton>;
  const relation = passRelation(offer, buy);
  if (relation === "current") return <OffButton>Your current pass</OffButton>;
  if (relation === "smaller") return <OffButton>Your pass is bigger</OffButton>;
  const label =
    relation === "upgrade" ? `Upgrade to ${offer.name}` : relation === "current-used" ? `Buy ${offer.name} again` : offer.buyLabel;
  if (!isSignedIn) {
    return (
      <Link href={signInHref} className={look}>
        Sign in to buy
      </Link>
    );
  }
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy && mine ? true : undefined}
      onClick={() =>
        void checkout.start({ id: offer.id, pricePaise: offer.pricePaise, credits: offer.credits, currency: offer.currency }, { email: true })
      }
      className={look}
    >
      {busy && mine ? (BUSY_LABEL[phase] ?? "Working…") : label}
    </button>
  );
}

/** What one pass's credits cover, one kind of work at a time, priced like the runs themselves (lib/billing/prices.ts). */
const BUYS: { path: string; cost: number; text: (n: string) => string }[] = [
  { path: "/image/upscaler", cost: upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 }), text: (n) => `${n} quick upscales` },
  { path: "/audio/speech-to-text", cost: sttCost({ durationSec: 60 }), text: (n) => `${n} minutes of transcription` },
  { path: "/video/dubbing", cost: dubCost({ durationSec: 60, languages: 1 }), text: (n) => `${n} minutes dubbed, one language` },
];

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 whitespace-nowrap rounded-full bg-active px-2.5 py-1 text-[12px] font-medium leading-none text-ink">
      {children}
    </span>
  );
}

/** One column of the pass table. The best price per credit stands on a raised card. */
function PassCard({ offer, buy, lead, strong, examples }: { offer: Offer; buy: BuyState; lead: boolean; strong: boolean; examples: boolean }) {
  const relation = passRelation(offer, buy);
  const isCurrent = relation === "current" || relation === "current-used";
  return (
    <li
      className={`flex flex-col rounded-xl p-5 ${
        lead ? "bg-raised shadow-[0_0_0_1px_rgb(var(--c-line-strong)),0_10px_28px_-14px_rgb(0_0_0/0.35)]" : "max-md:bg-raised/50"
      }`}
    >
      <p className="flex min-h-6 items-center justify-between gap-3 text-[15px] font-semibold">
        <span>{offer.name} pass</span>
        {isCurrent || lead ? <Tag>{isCurrent ? "Your pass" : "Best value"}</Tag> : null}
      </p>
      <p className="fb-num mt-4 text-[40px] font-semibold leading-none tracking-[-0.04em]">{formatInr(offer.pricePaise)}</p>
      <p className="mt-2.5 text-[13px] text-muted">{offer.terms}</p>
      <div className="mt-5">
        <BuyButton offer={offer} buy={buy} strong={strong} />
      </div>
      <p className="mt-5 flex items-baseline justify-between gap-3 border-t border-line-strong/70 pt-4 text-[14px]">
        <span className="fb-num font-semibold">{creditWord(offer.credits)}</span>
        <span className="fb-num text-[13px] text-muted">{pricePerCredit(offer.pricePaise, offer.credits)} a credit</span>
      </p>
      {isCurrent && buy.activePlan ? (
        <p className="fb-num mt-2 text-balance text-[13px] leading-[1.5] text-muted">
          Active until {dayText(buy.activePlan.expiresAt)}
          {relation === "current-used" ? " · all its credits used" : ` · ${creditWord(buy.planLeft)} left`}
        </p>
      ) : relation === "upgrade" ? (
        <p className="fb-num mt-2 text-balance text-[13px] leading-[1.5] text-muted">Adds its credits to what you have and runs 30 days from today.</p>
      ) : null}
      {examples ? (
        <div className="mt-4">
          <p className="text-[13px] text-faint">Enough for any one of</p>
          <ul className="mt-2.5 space-y-2.5 text-[13.5px] leading-5">
            {BUYS.map((item) => (
              <li key={item.path} className="flex items-center gap-2.5">
                <AppIcon path={item.path} size={16} className="shrink-0 text-faint" />
                <span className="fb-num">{item.text(Math.floor(offer.credits / item.cost).toLocaleString("en-IN"))}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

/** One top-up as a row: credits, price, buy. */
function TopupRow({ offer, buy, lead }: { offer: Offer; buy: BuyState; lead: boolean }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-3.5 pl-4 pr-3.5 sm:grid-cols-[minmax(0,1fr)_96px_172px] sm:gap-x-6 sm:pl-5">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[15px] font-semibold">
          <span className="fb-num">{offer.name}</span>
          {lead ? <Tag>Best value</Tag> : null}
        </p>
        <p className="fb-num mt-0.5 text-[13px] text-muted">
          <span className="font-semibold text-ink sm:hidden">{formatInr(offer.pricePaise)} · </span>
          {pricePerCredit(offer.pricePaise, offer.credits)} a credit
        </p>
      </div>
      <p className="fb-num text-right text-[20px] font-semibold tracking-[-0.025em] max-sm:hidden">{formatInr(offer.pricePaise)}</p>
      <div className="min-w-[140px]">
        <BuyButton offer={offer} buy={buy} strong={false} />
      </div>
    </li>
  );
}

/** The best price per credit in a group, which gets the "Best value" mark. */
function leadId(offers: Offer[]): string | null {
  let best: Offer | null = null;
  for (const offer of offers) if (!best || offer.pricePaise / offer.credits < best.pricePaise / best.credits) best = offer;
  return best?.id ?? null;
}

/** The passes side by side on one tray. `quiet`: another button on the page is the filled one. */
function PassTable({ offers, buy, quiet, examples }: { offers: Offer[]; buy: BuyState; quiet: boolean; examples: boolean }) {
  const lead = leadId(offers);
  return (
    <ul className="grid gap-1.5 rounded-2xl border border-line bg-side p-1.5 md:auto-cols-fr md:grid-flow-col">
      {offers.map((offer) => (
        <PassCard key={offer.id} offer={offer} buy={buy} lead={offer.id === lead} strong={offer.id === lead && !quiet} examples={examples} />
      ))}
    </ul>
  );
}

function TopupTable({ offers, buy }: { offers: Offer[]; buy: BuyState }) {
  const lead = leadId(offers);
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
      {offers.map((offer) => (
        <TopupRow key={offer.id} offer={offer} buy={buy} lead={offer.id === lead} />
      ))}
    </ul>
  );
}

/** What the checkout of one of `offers` is doing. Read out as it changes. */
function CheckoutMessage({ buy, offers }: { buy: BuyState; offers: Offer[] }) {
  const { checkout } = buy;
  const { phase, message, productId } = checkout.state;
  const here = Boolean(productId && offers.some((offer) => offer.id === productId));
  const tone =
    phase === "failed" || phase === "unconfirmed"
      ? "bg-danger-soft text-danger"
      : phase === "paid"
        ? "bg-success-soft"
        : "bg-hover";
  return (
    <div aria-live="polite">
      {here && message ? (
        <div className={`mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-4 py-2 text-[14px] leading-[1.45] ${tone}`}>
          <p className="min-w-0 flex-1 basis-[220px] py-1">{message}</p>
          {phase === "confirming" || phase === "failed" || phase === "unconfirmed" || phase === "paid" || phase === "closed" ? (
            <button
              type="button"
              onClick={checkout.reset}
              className="-mr-2 h-9 shrink-0 rounded-md px-2.5 text-[13.5px] font-medium text-ink transition-colors hover:bg-active"
            >
              {phase === "confirming" ? "Stop checking" : "Dismiss"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

type OffersProps = {
  returnTo: "/pricing" | "/account";
  passesHeading: ReactNode;
  topupsHeading: ReactNode;
  className?: string;
  sectionClassName?: string;
};

function OffersBody({ returnTo, passesHeading, topupsHeading, className = "", sectionClassName = "" }: OffersProps) {
  const buy = useBuyState(returnTo);
  const { isSignedIn, user, offLabel } = buy;
  return (
    <div className={className}>
      <section id="passes" aria-label="Monthly passes" className={`scroll-mt-[calc(var(--fb-bar)+16px)] ${sectionClassName}`}>
        {passesHeading}
        {isSignedIn && user?.email && !offLabel ? (
          <p className="mb-3 text-[13.5px] text-muted">
            Buying as <span className="font-medium text-ink">{user.email}</span>. Credits go to this account.
          </p>
        ) : null}
        <CheckoutMessage buy={buy} offers={PASSES} />
        {/* On /pricing the sign-up button is the filled one until they are signed in. */}
        <PassTable offers={PASSES} buy={buy} quiet={returnTo === "/pricing" && !isSignedIn} examples={returnTo === "/pricing"} />
      </section>
      <section id="top-ups" aria-label="Top-ups" className={`scroll-mt-[calc(var(--fb-bar)+16px)] ${sectionClassName}`}>
        {topupsHeading}
        <CheckoutMessage buy={buy} offers={TOPUPS} />
        <TopupTable offers={TOPUPS} buy={buy} />
      </section>
    </div>
  );
}

/**
 * Passes first, then top-ups, each under its own heading (given by the page), sharing one checkout. A change
 * of signed-in account starts the checkout over, so one person's purchase message never shows for another.
 */
export function CreditOffers(props: OffersProps) {
  const { user } = useAuthSession();
  return <OffersBody key={user?.id ?? "guest"} {...props} />;
}
