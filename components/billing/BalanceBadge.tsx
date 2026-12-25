"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useCredits } from "@/components/billing/CreditsProvider";
import { DayMeter } from "@/components/billing/DayMeter";
import { SUPPORT_HREF, creditWord, dailyLine, dailyNote, dayText } from "@/components/billing/format";
import { TEXT_LINK } from "@/components/billing/styles";
import "./billing.css";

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
        className={`bl-pill ${size === "lg" ? "" : "lg:!h-9"}`}
      >
        <i aria-hidden data-off={frozen ? "" : undefined} />
        {unread ? (
          "Credits"
        ) : (
          <>
            {shown}
            <span className="hidden font-normal text-muted sm:inline">{total === 1 ? "credit" : "credits"}</span>
          </>
        )}
      </button>

      {open ? (
        <div id={panelId} className="bl-panel fb-unfold shadow-pop">
          <p className="bl-sum">
            {total === null ? (unread ? "…" : shown) : total.toLocaleString("en-IN")}
            <small>
              {total === 1 ? "credit" : "credits"} left{frozen ? <span className="font-medium text-danger">, on hold</span> : null}
            </small>
          </p>

          {balance ? (
            <dl className="bl-parts">
              <Row
                term="Daily"
                value={daily?.eligible ? `${balance.daily} of ${daily.perDay}` : String(balance.daily)}
                detail={dailyLine(daily, credits.dailyResetsAt, now)}
                meter={daily?.eligible ? <DayMeter left={balance.daily} perDay={daily.perDay} className="mb-1.5 mt-2" /> : null}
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
            <div className="mt-4 text-[15px] leading-[1.45] text-muted" aria-live="polite">
              {status === "loading" || unread ? (
                "Loading…"
              ) : (
                <>
                  <p>{error?.message ?? "Your credits couldn't be loaded."}</p>
                  <button
                    type="button"
                    onClick={() => void credits.refresh()}
                    className={`mt-1 min-h-10 ${TEXT_LINK}`}
                  >
                    Try again
                  </button>
                </>
              )}
            </div>
          )}

          {note ? <p className="mt-4 text-[14.5px] leading-[1.45] text-muted">{note}</p> : null}
          {frozen ? (
            <p className="mt-4 text-[14.5px] leading-[1.45] text-muted">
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

          <div className="mt-5 grid grid-cols-2 gap-2">
            <Link href="/pricing" onClick={() => setOpen(false)} className={`${WAY} bg-ink text-canvas hover:opacity-85`}>
              Get credits
            </Link>
            <Link href="/account" onClick={() => setOpen(false)} className={`${WAY} bg-hover hover:bg-active`}>
              Account
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const WAY = "flex h-11 items-center justify-center rounded-full text-[15px] font-medium transition";

function Row({ term, value, detail, meter }: { term: string; value: string; detail?: string; meter?: ReactNode }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <dt>{term}</dt>
        <dd className="text-[16px] font-medium">{value}</dd>
      </div>
      {meter ? <dd aria-hidden>{meter}</dd> : null}
      {detail ? <dd className="text-balance text-[14px] leading-[1.4] text-muted">{detail}</dd> : null}
    </div>
  );
}
