import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { DAILY_FREE_CREDITS } from "@/lib/billing/catalog";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";

/** What an account gets every day, with one of the coins to flip. */
export function CreditMeter({ href, onNavigate }: { href: string; onNavigate?: () => void }) {
  return (
    <Link href={href} onClick={onNavigate} data-room="plain" data-clay-area className="credit-card group">
      {CREDITS_LIVE ? (
        <>
          <Clay name="coin" eager className="credit-coin" />
          <span className="app-count block !text-[38px] leading-none">{DAILY_FREE_CREDITS}</span>
          <span className="mt-0.5 block text-[14px] text-muted">free credits a day</span>
        </>
      ) : (
        <span className="block text-[14px]">{FREE_OFFER.lines.join(" ")}</span>
      )}
      <span className="mt-3 flex items-center gap-1.5 text-[14px] font-medium">
        Create an account
        <ArrowRight size={15} strokeWidth={1.9} className="transition-transform duration-300 group-hover:translate-x-1" aria-hidden />
      </span>
    </Link>
  );
}
