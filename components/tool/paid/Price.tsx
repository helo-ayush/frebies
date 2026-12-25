"use client";

import type { ReactNode } from "react";
import { useCredits } from "@/components/billing/CreditsProvider";
import { FREE_FOR_NOW } from "@/components/billing/RunCredits";
import { Roll } from "@/components/ui/Roll";
import { CREDITS_LIVE } from "@/lib/site/business";
import "./paid.css";

/**
 * What the run will cost, under its button, large enough to be read before the button is pressed: the figure, and what
 * the account has to pay it with. `tail` stands there instead while no balance is known (signed out).
 */
export function Price({ cost, estimate = false, tail }: { cost: number; estimate?: boolean; tail?: ReactNode }) {
  const credits = useCredits();
  const total = credits.balance?.total ?? null;
  if (!CREDITS_LIVE) {
    return (
      <span className="pd-price">
        <span>{FREE_FOR_NOW}</span>
        {tail ? <span className="text-muted">{tail}</span> : null}
      </span>
    );
  }
  return (
    <span className="pd-price">
      <span className="pd-figure">
        {estimate ? "≈ " : ""}
        <Roll value={cost} text={cost.toLocaleString("en-IN")} />
      </span>
      <span className="min-w-0">
        <span className="block text-ink">{cost === 1 ? "credit" : "credits"}</span>
        {total !== null ? <span className="fb-num block text-muted">You have {total.toLocaleString("en-IN")}</span> : tail ? <span className="block text-muted">{tail}</span> : null}
      </span>
    </span>
  );
}
