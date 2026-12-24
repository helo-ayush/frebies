import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { DAILY_FREE_CREDITS } from "@/lib/billing/catalog";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";

/** What an account gets every day, as a full meter: one bar for each credit. */
export function CreditMeter({ href, onNavigate }: { href: string; onNavigate?: () => void }) {
  return (
    <Link href={href} onClick={onNavigate} data-light className="app-light group block rounded-xl border border-line bg-panel p-3.5">
      {CREDITS_LIVE ? (
        <>
          <span className="flex items-baseline gap-1.5">
            <span className="fb-num text-[24px] font-semibold leading-6 tracking-[-0.05em]">{DAILY_FREE_CREDITS}</span>
            <span className="text-[13px] font-medium text-muted">free credits a day</span>
          </span>
          <span aria-hidden className="mt-3 flex h-4 items-end gap-[3px]">
            {Array.from({ length: DAILY_FREE_CREDITS }, (_, index) => (
              <span
                key={index}
                className="h-[6px] flex-1 origin-bottom rounded-[2px] bg-accent transition-[height] duration-300 ease-out group-hover:h-4 motion-reduce:transition-none"
                style={{ transitionDelay: `${index * 28}ms` }}
              />
            ))}
          </span>
        </>
      ) : (
        <span className="block text-[13.5px] font-semibold">{FREE_OFFER.lines.join(" ")}</span>
      )}
      <span className="mt-3 flex items-center justify-between text-[13px] font-semibold">
        Create an account
        <ArrowRight size={15} strokeWidth={2.1} className="text-faint transition-[transform,color] duration-300 group-hover:translate-x-1 group-hover:text-ink" aria-hidden />
      </span>
    </Link>
  );
}
