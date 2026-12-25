"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord, dayText, pricePerCredit } from "@/components/billing/format";
import { buyOffLabel, catalogMatchesBundle } from "@/components/billing/rules";
import { useCatalog } from "@/components/billing/useCatalog";
import { useCheckout, type CheckoutPhase } from "@/components/billing/useCheckout";
import { buttonClasses } from "@/components/ui/Button";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS, TOPUP_PACKS, formatInr, type MonthlyPlan, type TopupPack } from "@/lib/billing/catalog";
import { upscaleCost } from "@/lib/billing/prices";
import { tools } from "@/lib/registry/tools";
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

const PASS_TERMS = "30 days, paid once";

type Offer = (MonthlyPlan | TopupPack) & { terms: string; buyLabel: string };

const PASSES: Offer[] = MONTHLY_PLANS.map((plan) => ({
  ...plan,
  terms: plan.days === 30 ? PASS_TERMS : `${plan.days} days, paid once`,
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
      className={look}
    >
      {busy && mine ? (BUSY_LABEL[phase] ?? "Working…") : label}
    </button>
  );
}

/** What the credits of a card come to, in the one job that is easiest to picture (lib/billing/prices.ts). */
const PHOTO_COST = upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 });
const photos = (credits: number) => Math.floor(credits / PHOTO_COST).toLocaleString("en-IN");

const CARD = "app-light group relative flex flex-col rounded-2xl border bg-panel p-5";

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 whitespace-nowrap rounded-full bg-ink px-2.5 py-1 text-[11.5px] font-semibold leading-none text-on-ink">
      {children}
    </span>
  );
}

/** The body every plan shares: name, price, button, then three short lines. */
function PlanCard({
  name,
  tag,
  price,
  terms,
  action,
  lines,
  lead,
}: {
  name: string;
  tag?: string;
  price: string;
  terms: string;
  action: ReactNode;
  lines: ReactNode[];
  lead?: boolean;
}) {
  return (
    <li data-light className={`${CARD} ${lead ? "border-ink" : "border-line"}`}>
      <p className="flex min-h-6 items-center justify-between gap-2 text-[15px] font-semibold">
        {name}
        {tag ? <Tag>{tag}</Tag> : null}
      </p>
      <p className="fb-num mt-5 text-[42px] font-semibold leading-none tracking-[-0.05em]">{price}</p>
      <p className="mt-2.5 text-[13.5px] text-muted">{terms}</p>
      <div className="mt-6">{action}</div>
      <ul className="mt-6 space-y-2.5 text-[14px] leading-5">
        {lines.map((line, index) => (
          <li key={index} className={`flex items-start gap-2.5 ${index === 0 ? "font-semibold" : "text-muted"}`}>
            <Check size={16} strokeWidth={2.25} aria-hidden className="mt-0.5 shrink-0 text-ink" />
            <span className="fb-num min-w-0">{line}</span>
          </li>
        ))}
      </ul>
    </li>
  );
}

const FREE_TOOLS = tools.filter((tool) => tool.tier === "free" && tool.status === "live").length;

/** What everybody has without paying, as the first plan on /pricing. */
function FreeCard({ buy, returnTo }: { buy: BuyState; returnTo: string }) {
  const signUp = `/sign-up?redirect_url=${encodeURIComponent(sanitizeRedirectUrl(returnTo, returnTo))}`;
  return (
    <PlanCard
      name="Free"
      price={formatInr(0)}
      terms="Forever, no card"
      action={
        buy.isLoaded && buy.isSignedIn ? (
          <Link href="/dashboard" className={buttonClasses("secondary", "md", "min-h-10 w-full")}>
            Open the tools
          </Link>
        ) : (
          <Link href={signUp} className={buttonClasses("primary", "md", "min-h-10 w-full")}>
            Create an account
          </Link>
        )
      }
      lines={[
        CREDITS_LIVE ? `${DAILY_FREE_CREDITS} credits every day` : "AI tools free for now",
        CREDITS_LIVE ? `Up to ${photos(DAILY_FREE_CREDITS)} upscales a day` : "Within daily limits",
        `${FREE_TOOLS} tools that need no credits`,
      ]}
    />
  );
}

function PassCard({ offer, buy, lead, strong }: { offer: Offer; buy: BuyState; lead: boolean; strong: boolean }) {
  const relation = passRelation(offer, buy);
  const isCurrent = relation === "current" || relation === "current-used";
  const lines: ReactNode[] = [
    creditWord(offer.credits),
    `Up to ${photos(offer.credits)} photo upscales`,
    `${pricePerCredit(offer.pricePaise, offer.credits)} a credit`,
  ];
  if (isCurrent && buy.activePlan) {
    lines.push(
      `Active until ${dayText(buy.activePlan.expiresAt)}, ${
        relation === "current-used" ? "all credits used" : `${creditWord(buy.planLeft)} left`
      }`,
    );
  } else if (relation === "upgrade") {
    lines.push("Adds to the credits you have");
  }
  return (
    <PlanCard
      name={offer.name}
      tag={isCurrent ? "Your pass" : lead ? "Best value" : undefined}
      price={formatInr(offer.pricePaise)}
      terms={offer.terms}
      action={<BuyButton offer={offer} buy={buy} strong={strong} />}
      lines={lines}
      lead={isCurrent || (lead && !buy.activePlan)}
    />
  );
}

/** One top-up: credits on the left, price on the right, buy under them. */
function TopupCard({ offer, buy }: { offer: Offer; buy: BuyState }) {
  return (
    <li data-light className={`${CARD} border-line`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="fb-num text-[17px] font-semibold tracking-[-0.02em]">{offer.name}</p>
          <p className="fb-num mt-1 text-[13.5px] text-muted">{pricePerCredit(offer.pricePaise, offer.credits)} a credit</p>
        </div>
        <p className="fb-num text-[24px] font-semibold leading-none tracking-[-0.04em]">{formatInr(offer.pricePaise)}</p>
      </div>
      <div className="mt-5">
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

/** The passes side by side, after the free plan on /pricing. `quiet`: another button on the page is the filled one. */
function PassTable({ offers, buy, quiet, free }: { offers: Offer[]; buy: BuyState; quiet: boolean; free?: ReactNode }) {
  const lead = leadId(offers);
  return (
    <ul className={`grid gap-3 ${free ? "sm:grid-cols-2 xl:grid-cols-4" : "md:grid-cols-3"}`}>
      {free}
      {offers.map((offer) => (
        <PassCard key={offer.id} offer={offer} buy={buy} lead={offer.id === lead} strong={offer.id === lead && !quiet} />
      ))}
    </ul>
  );
}

function TopupTable({ offers, buy }: { offers: Offer[]; buy: BuyState }) {
  return (
    <ul className="grid gap-3 md:grid-cols-3">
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
          <p className={`mb-4 text-[13.5px] text-muted ${returnTo === "/pricing" ? "text-center" : ""}`}>
            Buying as <span className="font-medium text-ink">{user.email}</span>. Credits go to this account.
          </p>
        ) : null}
        <CheckoutMessage buy={buy} offers={PASSES} />
        {/* On /pricing the free plan's button is the filled one until they are signed in. */}
        <PassTable offers={PASSES} buy={buy} quiet={returnTo === "/pricing" && !isSignedIn} free={returnTo === "/pricing" ? <FreeCard buy={buy} returnTo={returnTo} /> : undefined} />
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
