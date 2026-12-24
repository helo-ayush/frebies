"use client";

import Link from "next/link";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord } from "@/components/billing/format";
import { buttonClasses } from "@/components/ui/Button";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";

/** The pricing hero's buttons: sign in for the daily credits, or, signed in, what you have now. */
export function PricingHeroActions() {
  const { isLoaded, isSignedIn } = useAuthSession();
  const credits = useCredits();
  const back = encodeURIComponent(sanitizeRedirectUrl("/pricing", "/pricing"));

  if (isLoaded && isSignedIn) {
    const total = credits.balance?.total;
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Link href="/account" className={buttonClasses("secondary", "lg", "fb-num rounded-lg")}>
          {typeof total === "number" ? `You have ${creditWord(total)}` : "Your credits"}
        </Link>
        <Link href="/dashboard" className={buttonClasses("secondary", "lg", "rounded-lg")}>
          Open the tools
        </Link>
      </div>
    );
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Link href={`/sign-up?redirect_url=${back}`} className="fb-run !w-auto">
        {/* While credits are off the offer is the free AI tools, not daily credits. */}
        <span className="fb-run-label">{CREDITS_LIVE ? "Get your free credits" : FREE_OFFER.button}</span>
      </Link>
      <Link href={`/sign-in?redirect_url=${back}`} className={buttonClasses("secondary", "lg", "rounded-lg")}>
        I have an account
      </Link>
    </div>
  );
}
