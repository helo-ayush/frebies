"use client";

import Link from "next/link";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord } from "@/components/billing/format";
import { Arrow } from "@/components/site/kit";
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
      <div className="mt-9 flex flex-wrap items-center gap-x-7 gap-y-4">
        <Link href="/account" className="fb-btn fb-ear !h-[54px] !px-8" style={{ ["--ear" as string]: "14px" }}>
          {typeof total === "number" ? `You have ${creditWord(total)}` : "Your credits"}
          <Arrow />
        </Link>
        <Link href="/dashboard" className="fb-link">
          Open the tools
          <Arrow />
        </Link>
      </div>
    );
  }

  return (
    <div className="mt-9 flex flex-wrap items-center gap-x-7 gap-y-4">
      <Link href={`/sign-up?redirect_url=${back}`} className="fb-btn fb-ear !h-[54px] !px-8" style={{ ["--ear" as string]: "14px" }}>
        {/* While credits are off the offer is the free AI tools, not daily credits. */}
        {CREDITS_LIVE ? "Get your free credits" : FREE_OFFER.button}
        <Arrow />
      </Link>
      <Link href={`/sign-in?redirect_url=${back}`} className="fb-link">
        I have an account
        <Arrow />
      </Link>
    </div>
  );
}
