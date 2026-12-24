"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Coins } from "lucide-react";
import { useCredits } from "@/components/billing/CreditsProvider";
import { DayMeter } from "@/components/billing/DayMeter";
import { SUPPORT_HREF, creditWord, dailyLine, dailyNote, dayText } from "@/components/billing/format";
import { TEXT_LINK } from "@/components/billing/styles";
import { buttonClasses } from "@/components/ui/Button";

/**
 * The signed-in person's credits, as a small key in the top bars. Its panel breaks the total down: today's
 * daily credits and when they refill, the pass and when it ends, top-ups, and credits held by runs still
 * going. Hidden when signed out, and while credits are off.
 *
 * It never asks the ledger by itself: on pages that don't use credits (the free tools, the landing page) it
 * shows "Credits" without a number until it is opened, and opening it reads the account. On the paid tools,
 * /pricing and /account, which read the account anyway, it shows the number. The panel is a disclosure: it
 * closes on Escape, a click outside, or when focus moves out of it.
 */
export function BalanceBadge({ className = "", size = "md" }: { className?: string; size?: "md" | "lg" }) {
  const [open, setOpen] = useState(false);
  const credits = useCredits({ load: open });
  const [now, setNow] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 30_000);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  if (credits.status === "signed-out" || credits.status === "off") return null;
  // The credit service can't be reached at all (not running yet, or offline): show nothing rather than a dash.
  if (!credits.balance && credits.status === "error" && (credits.error?.code === "NETWORK" || credits.error?.code === "TIMEOUT")) {
    return null;
  }

  const { balance, daily, plan, status, error, frozen } = credits;
  const total = balance?.total ?? null;
  /** Not read on this page yet: the key says "Credits" and reads them when opened. */
  const unread = total === null && status === "idle";
  const shown = total === null ? (status === "loading" ? "…" : "–") : total.toLocaleString("en-IN");
  const label =
    total === null
      ? unread
        ? "Your credits"
        : status === "loading"
          ? "Loading your credits"
          : "Your credits couldn't be loaded"
      : `${creditWord(total)} left`;
  const note = dailyNote(daily);
  const height = size === "lg" ? "h-[44px]" : "h-9";

  return (
    <div
      ref={rootRef}
      className={`relative ${className}`}
      onBlur={(event) => {
        if (open && !rootRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          setOpen((value) => !value);
          if (!open && (status === "error" || (credits.updatedAt && Date.now() - credits.updatedAt > 30_000))) void credits.refresh();
        }}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${label}. Show the breakdown`}
        title={label}
        className={`group flex ${height} items-center gap-2 rounded-md border border-line-strong px-3 text-[14px] transition-colors ${
          open ? "bg-active" : "bg-raised hover:bg-hover"
        }`}
      >
        <Coins size={16} strokeWidth={1.9} aria-hidden className={`shrink-0 ${frozen ? "text-faint" : "text-muted"}`} />
        {unread ? (
          <span className="text-[13.5px] font-medium">Credits</span>
        ) : (
          <>
            <span className="fb-num font-semibold">{shown}</span>
            <span className="hidden text-[13px] text-muted sm:inline">{total === 1 ? "credit" : "credits"}</span>
          </>
        )}
      </button>

      {open ? (
        <div
          id={panelId}
          className="fb-unfold absolute right-0 top-[calc(100%+8px)] z-[60] w-[min(320px,calc(100vw-24px))] overflow-hidden rounded-xl bg-raised text-ink shadow-pop"
        >
          <div className="flex items-baseline justify-between gap-4 px-4 pb-3.5 pt-4">
            <p className="flex items-baseline gap-2">
              <span className="fb-num text-[28px] font-semibold leading-none tracking-[-0.03em]">
                {total === null ? (unread ? "…" : shown) : total.toLocaleString("en-IN")}
              </span>
              <span className="text-[13.5px] text-muted">{total === 1 ? "credit" : "credits"} left</span>
            </p>
            {frozen ? <span className="text-[13px] font-medium text-danger">On hold</span> : null}
          </div>

          {balance ? (
            <dl className="divide-y divide-line border-t border-line text-[13.5px]">
              <Row
                term="Daily"
                value={daily?.eligible ? `${balance.daily} of ${daily.perDay}` : String(balance.daily)}
                detail={dailyLine(daily, credits.dailyResetsAt, now)}
                meter={daily?.eligible ? <DayMeter left={balance.daily} perDay={daily.perDay} className="mb-2 mt-2.5 h-1.5" /> : null}
              />
              {plan || balance.plan > 0 ? (
                <Row
                  term={plan?.name ? `${plan.name} pass` : "Pass"}
                  value={balance.plan.toLocaleString("en-IN")}
                  detail={plan ? `Ends ${dayText(plan.expiresAt)}` : undefined}
                />
              ) : null}
              <Row term="Top-up" value={balance.topup.toLocaleString("en-IN")} detail={balance.topup > 0 ? "Never expire" : undefined} />
              {balance.held > 0 ? (
                <Row term="In use" value={balance.held.toLocaleString("en-IN")} detail="Held by runs still going" />
              ) : null}
            </dl>
          ) : (
            <div className="border-t border-line px-4 py-4 text-[14px] text-muted" aria-live="polite">
              {status === "loading" || unread ? (
                "Loading…"
              ) : (
                <>
                  <p>{error?.message ?? "Your credits couldn't be loaded."}</p>
                  <button
                    type="button"
                    onClick={() => void credits.refresh()}
                    className={`mt-2 ${TEXT_LINK}`}
                  >
                    Try again
                  </button>
                </>
              )}
            </div>
          )}

          {note ? <p className="border-t border-line px-4 py-3 text-[13px] leading-[1.45] text-muted">{note}</p> : null}
          {frozen ? (
            <p className="border-t border-line px-4 py-3 text-[13px] leading-[1.45] text-muted">
              This account is on hold, so credits can&apos;t be used or bought right now.{" "}
              <Link
                href={SUPPORT_HREF}
                onClick={() => setOpen(false)}
                className={TEXT_LINK}
              >
                Contact support
              </Link>
            </p>
          ) : null}

          <div className="grid grid-cols-2 gap-2 border-t border-line px-4 py-3">
            <Link href="/pricing" onClick={() => setOpen(false)} className={buttonClasses("primary", "md")}>
              Get credits
            </Link>
            <Link href="/account" onClick={() => setOpen(false)} className={buttonClasses("secondary", "md")}>
              Account
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Row({ term, value, detail, meter }: { term: string; value: string; detail?: string; meter?: ReactNode }) {
  return (
    <div className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <dt className="font-medium">{term}</dt>
        <dd className="fb-num font-semibold">{value}</dd>
      </div>
      {meter}
      {detail ? <p className="fb-num mt-0.5 text-[12.5px] leading-[1.4] text-muted">{detail}</p> : null}
    </div>
  );
}
