"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useCredits } from "@/components/billing/CreditsProvider";
import { SUPPORT_HREF, creditWord, dailyLine, dailyNote, dayText } from "@/components/billing/format";
import { Arrow } from "@/components/site/kit";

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
  const height = size === "lg" ? "h-[44px]" : "h-10";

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
        className={`group flex ${height} items-center gap-2 border border-line-strong bg-panel px-3 text-[14px] transition-colors hover:border-ink ${
          open ? "border-ink" : ""
        }`}
      >
        <span aria-hidden className={`h-[9px] w-[9px] shrink-0 ${frozen ? "bg-line-strong" : "bg-[var(--fb-coral)]"}`} />
        {unread ? (
          <span className="text-[12.5px] uppercase text-muted">Credits</span>
        ) : (
          <>
            <span className="fb-num font-semibold">{shown}</span>
            <span className="hidden text-[12.5px] uppercase text-muted sm:inline">{total === 1 ? "credit" : "credits"}</span>
          </>
        )}
      </button>

      {open ? (
        <div
          id={panelId}
          className="fb-unfold absolute right-0 top-[calc(100%+8px)] z-[60] w-[min(320px,calc(100vw-24px))] border border-line-strong bg-panel text-ink"
        >
          <div className="flex items-end justify-between gap-4 border-b border-line px-4 pb-3 pt-4">
            <div>
              <p className="fb-label !text-[12px]">Your credits</p>
              <p className="fb-wide fb-num mt-2 text-[30px]">{total === null ? (unread ? "…" : shown) : total.toLocaleString("en-IN")}</p>
            </div>
            {frozen ? <span className="fb-label !text-[12px] text-[var(--fb-danger)]">On hold</span> : null}
          </div>

          {balance ? (
            <dl className="divide-y divide-line text-[14px]">
              <Row
                term="Daily"
                value={daily?.eligible ? `${balance.daily} of ${daily.perDay}` : String(balance.daily)}
                detail={dailyLine(daily, credits.dailyResetsAt, now)}
              />
              {plan || balance.plan > 0 ? (
                <Row
                  term={plan?.name ? `${plan.name} pass` : "Pass"}
                  value={String(balance.plan)}
                  detail={plan ? `Ends ${dayText(plan.expiresAt)}` : undefined}
                />
              ) : null}
              <Row term="Top-up" value={String(balance.topup)} detail={balance.topup > 0 ? "Never expire" : undefined} />
              {balance.held > 0 ? <Row term="In use" value={String(balance.held)} detail="Held by runs still going" /> : null}
            </dl>
          ) : (
            <div className="px-4 py-4 text-[14px] text-muted" aria-live="polite">
              {status === "loading" || unread ? (
                "Loading…"
              ) : (
                <>
                  <p>{error?.message ?? "Your credits couldn't be loaded."}</p>
                  <button
                    type="button"
                    onClick={() => void credits.refresh()}
                    className="mt-2 font-semibold text-ink underline decoration-[color:var(--fb-line-strong)] underline-offset-[3px] hover:text-[var(--fb-coral-deep)]"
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
                className="font-semibold text-ink underline decoration-[color:var(--fb-line-strong)] underline-offset-[3px] hover:text-[var(--fb-coral-deep)]"
              >
                Contact support
              </Link>
            </p>
          ) : null}

          <div className="grid grid-cols-2 border-t border-line">
            <Link
              href="/pricing"
              onClick={() => setOpen(false)}
              className="group flex h-12 items-center justify-between gap-2 border-r border-line px-4 text-[13.5px] font-semibold uppercase transition-colors hover:text-[var(--fb-coral-deep)]"
            >
              Get credits
              <Arrow size={14} />
            </Link>
            <Link
              href="/account"
              onClick={() => setOpen(false)}
              className="flex h-12 items-center justify-between gap-2 px-4 text-[13.5px] font-semibold uppercase transition-colors hover:text-[var(--fb-coral-deep)]"
            >
              Account
              <Arrow size={14} />
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Row({ term, value, detail }: { term: string; value: string; detail?: string }) {
  return (
    <div className="px-4 py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-muted">{term}</dt>
        <dd className="fb-num font-semibold">{value}</dd>
      </div>
      {detail ? <p className="mt-0.5 text-[12.5px] leading-[1.4] text-muted">{detail}</p> : null}
    </div>
  );
}
