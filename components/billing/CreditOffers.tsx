"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord, dayText, pricePerCredit } from "@/components/billing/format";
import { buyOffLabel, catalogMatchesBundle } from "@/components/billing/rules";
import { useCatalog } from "@/components/billing/useCatalog";
import { useCheckout, type CheckoutPhase } from "@/components/billing/useCheckout";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { MONTHLY_PLANS, TOPUP_PACKS, formatInr, type MonthlyPlan, type TopupPack } from "@/lib/billing/catalog";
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

/** A buy button that can't be used: plain, readable text in a hairline box, so the reason is easy to read. */
function OffButton({ children }: { children: ReactNode }) {
  return (
    <button
      type="button"
      disabled
      className="flex h-[46px] w-full cursor-not-allowed items-center justify-center border border-[var(--fb-line-strong)] bg-transparent px-4 text-[14px] font-medium uppercase text-[var(--fb-ink)]"
    >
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
      <Link href={signInHref} className="fb-btn w-full">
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
      className="fb-btn w-full"
    >
      {busy && mine ? (BUSY_LABEL[phase] ?? "Working…") : label}
    </button>
  );
}

function OfferCard({ offer, buy, lead }: { offer: Offer; buy: BuyState; lead: boolean }) {
  const perCredit = pricePerCredit(offer.pricePaise, offer.credits);
  const relation = passRelation(offer, buy);
  const isCurrent = relation === "current" || relation === "current-used";
  return (
    <li className="relative flex flex-col border-b border-line px-5 pb-6 pt-6 sm:px-6 md:border-b-0 md:border-r md:last:border-r-0">
      {lead ? <span aria-hidden className="absolute inset-x-0 top-0 h-[3px] bg-[var(--fb-coral)]" /> : null}
      <p className="fb-label flex items-center justify-between gap-3">
        <span>{offer.kind === "plan" ? `${offer.name} pass` : offer.name}</span>
        {isCurrent ? (
          <span className="flex items-center gap-1.5 !text-[12.5px] font-semibold text-[var(--fb-ink)]">
            <span aria-hidden className="h-2 w-2 bg-[var(--fb-coral)]" />
            Your pass
          </span>
        ) : lead ? (
          <span className="flex items-center gap-1.5 !text-[12.5px] font-semibold text-[var(--fb-ink)]">
            <span aria-hidden className="h-2 w-2 bg-[var(--fb-coral)]" />
            Best value
          </span>
        ) : null}
      </p>
      <p className="fb-wide fb-num mt-4 text-[clamp(34px,3.4vw,52px)]">{formatInr(offer.pricePaise)}</p>
      <p className="mt-3 text-[15.5px] font-semibold">{creditWord(offer.credits)}</p>
      <p className="mt-1 text-[14px] text-muted">
        <span className="fb-num">{perCredit}</span> a credit
      </p>
      <p className="mt-4 text-[13px] uppercase text-[var(--fb-muted)]">{offer.terms}</p>
      {isCurrent && buy.activePlan ? (
        <p className="mt-2 text-[14px] font-medium">
          Active until {dayText(buy.activePlan.expiresAt)}
          {relation === "current-used" ? " · all its credits used" : ` · ${creditWord(buy.planLeft)} left`}
        </p>
      ) : relation === "upgrade" ? (
        <p className="mt-2 text-[14px] text-muted">Adds its credits to what you have and runs 30 days from today.</p>
      ) : null}
      <div className="mt-6 pt-1 md:mt-auto">
        <BuyButton offer={offer} buy={buy} />
      </div>
    </li>
  );
}

/** The best price per credit in a group, which gets the coral edge. */
function leadId(offers: Offer[]): string | null {
  let best: Offer | null = null;
  for (const offer of offers) if (!best || offer.pricePaise / offer.credits < best.pricePaise / best.credits) best = offer;
  return best?.id ?? null;
}

function OfferGrid({ offers, buy }: { offers: Offer[]; buy: BuyState }) {
  const lead = leadId(offers);
  return (
    <ul className={`grid border border-line bg-panel ${offers.length === 2 ? "md:grid-cols-2" : "md:grid-cols-3"}`}>
      {offers.map((offer) => (
        <OfferCard key={offer.id} offer={offer} buy={buy} lead={offer.id === lead} />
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
      ? "border-[var(--fb-danger)]"
      : phase === "paid"
        ? "border-[var(--fb-ink)]"
        : phase === "closed"
          ? "border-[var(--fb-line-strong)]"
          : "border-[var(--fb-coral)]";
  return (
    <div aria-live="polite">
      {here && message ? (
        <div className={`mb-4 flex flex-wrap items-center justify-between gap-3 border-l-2 bg-panel px-4 py-3 text-[14px] ${tone}`}>
          <p className="min-w-0 flex-1">{message}</p>
          {phase === "confirming" || phase === "failed" || phase === "unconfirmed" || phase === "paid" || phase === "closed" ? (
            <button
              type="button"
              onClick={checkout.reset}
              className="text-[13px] font-semibold uppercase text-muted underline decoration-[color:var(--fb-line-strong)] underline-offset-[3px] hover:text-ink"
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
      <section id="passes" aria-label="Monthly passes" className={`scroll-mt-[calc(var(--fb-nav)+16px)] ${sectionClassName}`}>
        {passesHeading}
        {isSignedIn && user?.email && !offLabel ? (
          <p className="mb-4 text-[14px] text-muted">
            Buying as <span className="font-semibold text-ink">{user.email}</span>. Credits go to this account.
          </p>
        ) : null}
        <CheckoutMessage buy={buy} offers={PASSES} />
        <OfferGrid offers={PASSES} buy={buy} />
      </section>
      <section id="top-ups" aria-label="Top-ups" className={`scroll-mt-[calc(var(--fb-nav)+16px)] ${sectionClassName}`}>
        {topupsHeading}
        <CheckoutMessage buy={buy} offers={TOPUPS} />
        <OfferGrid offers={TOPUPS} buy={buy} />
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
