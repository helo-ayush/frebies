"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord, dayText, pricePerCredit } from "@/components/billing/format";
import { Pile } from "@/components/billing/Pile";
import { buyOffLabel, catalogMatchesBundle } from "@/components/billing/rules";
import { useCatalog } from "@/components/billing/useCatalog";
import { useCheckout, type CheckoutPhase } from "@/components/billing/useCheckout";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { MONTHLY_PLANS, TOPUP_PACKS, formatInr, type MonthlyPlan, type TopupPack } from "@/lib/billing/catalog";
import { upscaleCost } from "@/lib/billing/prices";
import { CREDITS_LIVE } from "@/lib/site/business";
import "./billing.css";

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

type Offer = (MonthlyPlan | TopupPack) & { terms: string; buyLabel: string };

const PASSES: Offer[] = MONTHLY_PLANS.map((plan) => ({
  ...plan,
  terms: `for ${plan.days} days`,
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

/** A buy button that can't be used: it says why. */
function OffButton({ children }: { children: ReactNode }) {
  return (
    <button type="button" disabled className="bl-buy">
      {children}
    </button>
  );
}

function BuyButton({ offer, buy }: { offer: Offer; buy: BuyState }) {
  const { checkout, offLabel, isSignedIn, signInHref } = buy;
  const phase = checkout.state.phase;
  const mine = checkout.state.productId === offer.id;
  const busy = phase === "starting" || phase === "open" || phase === "verifying" || phase === "confirming";

  if (offLabel) return <OffButton>{offLabel}</OffButton>;
  const relation = passRelation(offer, buy);
  if (relation === "current") return <OffButton>Your current pass</OffButton>;
  if (relation === "smaller") return <OffButton>Your pass is bigger</OffButton>;
  const label =
    relation === "upgrade" ? `Upgrade to ${offer.name}` : relation === "current-used" ? `Buy ${offer.name} again` : offer.buyLabel;
  if (!isSignedIn) {
    return (
      <Link href={signInHref} aria-label={offer.kind === "plan" ? undefined : offer.buyLabel} className="bl-buy">
        {offer.kind === "plan" ? `Get ${offer.name}` : "Buy"}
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
      className="bl-buy"
    >
      {busy && mine ? (BUSY_LABEL[phase] ?? "Working…") : label}
    </button>
  );
}

/** What the credits of a card come to, in the one job that is easiest to picture (lib/billing/prices.ts). */
const PHOTO_COST = upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 });
const photos = (credits: number) => Math.floor(credits / PHOTO_COST).toLocaleString("en-IN");

/** One pass: its pile of coins, the price, what it holds, and the button. `lead` stands in colour from the start. */
function PassCard({ offer, buy, lead }: { offer: Offer; buy: BuyState; lead: boolean }) {
  const relation = passRelation(offer, buy);
  const isCurrent = relation === "current" || relation === "current-used";
  const detail =
    isCurrent && buy.activePlan
      ? `Active until ${dayText(buy.activePlan.expiresAt)}, ${relation === "current-used" ? "all credits used" : `${creditWord(buy.planLeft)} left`}`
      : relation === "upgrade"
        ? "Adds to the credits you have"
        : `Up to ${photos(offer.credits)} photo upscales`;
  return (
    <li data-light data-clay-area data-room="audio" data-lead={isCurrent || (lead && !buy.activePlan) || undefined} className="tool-card bl-card">
      <span className="tool-flood" aria-hidden />
      <div className="bl-stage">
        <Pile credits={offer.credits} />
      </div>
      <div className="bl-words">
        <h3 className="bl-name">
          {offer.name}
          {isCurrent ? <span>Your pass</span> : lead ? <span>Best value</span> : null}
        </h3>
        <p className="bl-price">
          {formatInr(offer.pricePaise)} <small>{offer.terms}</small>
        </p>
        <p className="bl-gets">
          {creditWord(offer.credits)}, <b>{pricePerCredit(offer.pricePaise, offer.credits)} each</b>
          <span>{detail}</span>
        </p>
      </div>
      <BuyButton offer={offer} buy={buy} />
    </li>
  );
}

/** One top-up: a smaller pile lying beside its price. */
function TopupCard({ offer, buy }: { offer: Offer; buy: BuyState }) {
  return (
    <li data-light data-clay-area data-room="video" className="tool-card bl-card is-flat">
      <span className="tool-flood" aria-hidden />
      <div className="bl-stage">
        <Pile credits={offer.credits} />
      </div>
      <div className="bl-words">
        <p className="bl-price">{formatInr(offer.pricePaise)}</p>
        <p className="bl-gets">
          {offer.name}
          <span>{pricePerCredit(offer.pricePaise, offer.credits)} each</span>
        </p>
      </div>
      <BuyButton offer={offer} buy={buy} />
    </li>
  );
}

/** The best price per credit in a group, which gets the "Best value" mark. */
function leadId(offers: Offer[]): string | null {
  let best: Offer | null = null;
  for (const offer of offers) if (!best || offer.pricePaise / offer.credits < best.pricePaise / best.credits) best = offer;
  return best?.id ?? null;
}

function PassTable({ offers, buy }: { offers: Offer[]; buy: BuyState }) {
  const lead = leadId(offers);
  return (
    <ul className="bl-cards">
      {offers.map((offer) => (
        <PassCard key={offer.id} offer={offer} buy={buy} lead={offer.id === lead} />
      ))}
    </ul>
  );
}

function TopupTable({ offers, buy }: { offers: Offer[]; buy: BuyState }) {
  return (
    <ul className="bl-cards is-flat">
      {offers.map((offer) => (
        <TopupCard key={offer.id} offer={offer} buy={buy} />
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
        <div className={`fb-unfold mb-4 flex min-h-[56px] flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl py-2 pl-5 pr-2.5 text-[15px] leading-[1.45] ${tone}`}>
          <p className="min-w-0 flex-1 basis-[220px] py-1">{message}</p>
          {phase === "confirming" || phase === "failed" || phase === "unconfirmed" || phase === "paid" || phase === "closed" ? (
            <button
              type="button"
              onClick={checkout.reset}
              className="h-10 shrink-0 rounded-full px-4 text-[14.5px] font-medium text-ink transition-colors hover:bg-ink/10"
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
          <p className="-mt-2.5 mb-4 break-words text-[15px] text-muted">
            Buying as <span className="font-medium text-ink">{user.email}</span>. Credits go to this account.
          </p>
        ) : null}
        <CheckoutMessage buy={buy} offers={PASSES} />
        <PassTable offers={PASSES} buy={buy} />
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
