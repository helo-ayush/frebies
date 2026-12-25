"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useCredits } from "@/components/billing/CreditsProvider";
import { SUPPORT_HREF, creditWord, dailyNote, getsDaily, refillLine } from "@/components/billing/format";
import { RUN_BLOCK_LABEL, runBlock, type RunBlockReason } from "@/components/billing/rules";
import { TEXT_LINK } from "@/components/billing/styles";
import { ToolText } from "@/components/tool/kit";
import { CREDITS_LIVE } from "@/lib/site/business";
import { priceChange } from "@/lib/worker/errors";

/**
 * What a paid run costs next to what the person has. The cost is worked out in the browser with
 * lib/billing/prices.ts from what the page knows (image size, decoded length, characters); the media
 * worker prices the run again from what it measures itself, so a cost from a decoded length is marked "≈".
 *
 * Every paid control goes through useRunCredits: the main run buttons, and the secondary ones that start a
 * new run ("Try again", "Another take", the history's "again" keys, which ask first in a small panel).
 * While credits are off in this build (CREDITS_LIVE) runs cost nothing, and the cost lines say so.
 */

export type RunCreditsInfo = {
  signedIn: boolean;
  /** Spendable credits, once known. */
  total: number | null;
  /** The cost is above the balance (show the notice). */
  short: boolean;
  /** The run can't start: not enough credits, the account is on hold, or its first read is still going. */
  blocked: boolean;
  reason: RunBlockReason | null;
  /** What the run button says instead of its label while blocked; null when it can run. */
  blockLabel: string | null;
  /** Show CreditShortNotice under the run button (short of credits, or the account is on hold). */
  notice: boolean;
};

/**
 * `cost` is the price shown; `minCost` the least the worker could charge for the same input (a length near a
 * minute boundary can be measured a little shorter there). The run button only stays off below that. `back`
 * is credits a failed run is giving back that the numbers on screen don't show yet (useCreditsBack): they
 * count as spendable, so "Try again" doesn't read "Not enough credits" until the balance is read again. Asks
 * for the account's numbers while the calling studio is on screen.
 */
export function useRunCredits(cost: number | null, minCost: number | null = cost, back = 0): RunCreditsInfo {
  const credits = useCredits({ load: true });
  const signedIn = credits.status !== "signed-out";
  const shownTotal = credits.balance?.total ?? null;
  const total = shownTotal === null ? null : shownTotal + Math.max(0, back);
  const block = runBlock({ cost, minCost, status: credits.status, total, frozen: credits.frozen });
  return {
    signedIn,
    total,
    short: block.short,
    blocked: block.blocked,
    reason: block.reason,
    blockLabel: block.reason ? RUN_BLOCK_LABEL[block.reason] : null,
    notice: block.short || block.reason === "frozen",
  };
}

/** While credits are off, runs cost nothing: the words that stand in for a price. */
export const FREE_FOR_NOW = "Free for now";

/**
 * The price ceiling to send with a paid run (X-Max-Credits): the price the page showed for it, in whole
 * credits. A run shown as free sends 0: one priced while credits are off ("Free for now"), a free step
 * ("Translate again · free", a free re-voice), or one whose price isn't known yet. The worker never charges
 * more than this; when its own price is higher it answers 409 PRICE_CHANGED and the page asks (PriceAsk).
 */
export function ceilingFor(cost: number | null | undefined): number {
  if (!CREDITS_LIVE || cost === null || cost === undefined || !Number.isFinite(cost) || cost <= 0) return 0;
  return Math.ceil(cost);
}

/**
 * A run the media server priced above what the page showed (409 PRICE_CHANGED). Nothing was held or started.
 * The page shows the new price and waits: only a click on its "Run it" sends the run again, with `required` as
 * the new ceiling. A second 409 makes a new ask the same way; nothing is ever sent again by itself.
 */
export type PriceAsk = {
  /** What the server will charge, in credits. */
  required: number;
  /** What the page had shown (the ceiling it sent); 0 for a run shown as free. */
  shown: number;
  /** How the server got its price, e.g. "The server measured your file". */
  reason?: string;
  /** Sends the same run again (same file and settings) with this ceiling. */
  run: (ceiling: number) => void;
};

/** The ask for a 409 PRICE_CHANGED, or null for any other error (or a 409 without a usable price). */
export function priceAskFor(
  err: unknown,
  shown: number,
  run: (ceiling: number) => void,
  reason?: string,
): PriceAsk | null {
  const change = priceChange(err);
  const required = change?.required;
  if (!change || required === undefined || !Number.isFinite(required) || required <= 0) return null;
  return { required: Math.ceil(required), shown: Math.max(0, change.maxCredits ?? shown), reason, run };
}

/** "The server measured your file: this run costs 6 credits, not 4." ("not free" when it was shown as free). */
export function priceAskText(ask: Pick<PriceAsk, "required" | "shown" | "reason">): string {
  const was = ask.shown > 0 ? ask.shown.toLocaleString("en-IN") : "free";
  return `${ask.reason ?? "The server measured your file"}: this run costs ${creditWord(ask.required)}, not ${was}.`;
}

/**
 * Credits a failed run gives back that the numbers on screen may not show yet: its own amount, at most what
 * the balance shows as held, while the shown numbers were read before the run's credits were back (`since`:
 * when the page first saw them given back; null while they are still on their way). Zero once a read of the
 * account that began after `since` is on screen.
 */
export function creditsBack(
  run: { amount: number; since: number | null } | null | undefined,
  numbers: { held: number | null | undefined; readAt: number | null | undefined },
): number {
  if (!run || !(run.amount > 0)) return 0;
  const held = Math.max(0, numbers.held ?? 0);
  if (run.since !== null && numbers.readAt !== null && numbers.readAt !== undefined && numbers.readAt >= run.since) return 0;
  return Math.min(run.amount, held);
}

type JobCharge = { amount: number; state: string } | null | undefined;
const chargeOf = (job: unknown): JobCharge => (job as { credits?: JobCharge } | null)?.credits;

/**
 * For "Try again" and the other keys of a failed job: the credits that job is giving back (creditsBack), from
 * the job's own credits as the media server reports them ("held" until the ledger has them back, then
 * "released"). Returns a function of the job.
 */
export function useCreditsBack<T extends { id: string }>(
  jobs: readonly T[],
  isFailed: (job: T) => boolean,
): (job: T | null | undefined) => number {
  const credits = useCredits();
  /** When each failed job was first seen with its credits given back. */
  const seen = useRef<Map<string, number>>(new Map());
  const key = jobs
    .filter(isFailed)
    .map((job) => `${job.id}:${chargeOf(job)?.state ?? ""}`)
    .join(",");
  useEffect(() => {
    const now = Date.now();
    const failed = new Set<string>();
    for (const job of jobs) {
      if (!isFailed(job)) continue;
      failed.add(job.id);
      if (chargeOf(job)?.state === "released" && !seen.current.has(job.id)) seen.current.set(job.id, now);
    }
    for (const id of seen.current.keys()) if (!failed.has(id)) seen.current.delete(id);
    // `key` stands for `jobs` and `isFailed`: only failed jobs and their credits matter.
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const held = credits.balance?.held ?? null;
  const readAt = credits.readAt;
  return useCallback(
    (job: T | null | undefined) => {
      if (!job || !isFailed(job)) return 0;
      const charge = chargeOf(job);
      if (!charge || (charge.state !== "held" && charge.state !== "released")) return 0;
      // Not yet seen as released (or still held): its credits may not be back in the numbers on screen.
      const since = charge.state === "released" ? (seen.current.get(job.id) ?? Number.POSITIVE_INFINITY) : null;
      return creditsBack({ amount: charge.amount, since }, { held, readAt });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [held, readAt, key],
  );
}

/** "≈ 12 credits (2 min × 6) · you have 36", for the line under a run button. */
export function RunCost({
  cost,
  estimate = false,
  fallback,
  tail,
  detail,
}: {
  cost: number | null;
  estimate?: boolean;
  /** Shown while the cost is unknown (no file yet). */
  fallback?: string;
  /** Shown after the cost when there is no balance to show (signed out, or not loaded). */
  tail?: string;
  /** How the cost was worked out ("2 min × 6"), shown with it, balance or not. */
  detail?: string | null;
}) {
  const credits = useCredits();
  if (!CREDITS_LIVE) {
    return (
      <>
        <span>{FREE_FOR_NOW}</span>
        {tail ? (
          <>
            <span aria-hidden>·</span>
            <span>{tail}</span>
          </>
        ) : null}
      </>
    );
  }
  const total = credits.balance?.total ?? null;
  if (cost === null) return <>{fallback ?? null}</>;
  return (
    <>
      <span className="fb-num">
        {estimate ? "≈ " : ""}
        {creditWord(cost)}
        {detail ? ` (${detail})` : ""}
      </span>
      {total !== null ? (
        <>
          <span aria-hidden>·</span>
          <span className="fb-num">you have {total.toLocaleString("en-IN")}</span>
        </>
      ) : tail ? (
        <>
          <span aria-hidden>·</span>
          <span>{tail}</span>
        </>
      ) : null}
    </>
  );
}

/** Ticks once a minute, for "in 5 h 12 m". */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** "3 more are held by a run that's still going; they come back if it fails." Null when none are held. */
export function heldLine(held: number | null | undefined): string | null {
  if (!held || held <= 0) return null;
  return `${held.toLocaleString("en-IN")} more ${held === 1 ? "is" : "are"} held by a run that's still going; ${
    held === 1 ? "it comes" : "they come"
  } back if it fails.`;
}

/**
 * Shown in the run area when a signed-in person can't pay for the run: not enough credits (with a cheaper
 * setting that fits, when the studio has one), or the account is on hold. While payments are off it says
 * when the daily credits refill, or why this account gets none.
 */
export function CreditShortNotice({
  cost,
  estimate = false,
  className = "",
  cheaper = null,
}: {
  cost: number;
  estimate?: boolean;
  className?: string;
  /** A setting that costs less and fits the balance, with a one-click switch. */
  cheaper?: { label: string; onSwitch: () => void } | null;
}) {
  const credits = useCredits();
  const now = useMinute();
  const box = `rounded-2xl bg-hover py-3 pl-[18px] pr-3 text-[14.5px] leading-[1.45] text-muted ${className}`;

  if (credits.frozen) {
    return (
      <div role="status" className={box}>
        <p>
          <span className="font-medium text-ink">This account is on hold.</span> It can&apos;t run paid tools right now.{" "}
          <Link href={SUPPORT_HREF} className={TEXT_LINK}>
            Contact support
          </Link>
        </p>
      </div>
    );
  }

  // What the run costs and what they have stand on the line above; this says how far apart the two are.
  const more = Math.max(1, Math.ceil(cost - (credits.balance?.total ?? 0)));
  const paymentsOff = credits.paymentsMode === "off";
  const held = heldLine(credits.balance?.held);
  return (
    <div role="status" className={box}>
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-[15px] font-medium text-ink">
          You need {estimate ? "about " : ""}
          <span className="fb-num">{more.toLocaleString("en-IN")}</span> more {more === 1 ? "credit" : "credits"}
        </p>
        <Link href="/pricing" className="flex h-10 shrink-0 items-center rounded-full bg-ink px-4 text-[14.5px] font-medium text-canvas transition-opacity hover:opacity-85">
          {paymentsOff ? "See options" : "Get credits"}
        </Link>
      </div>
      {cheaper ? (
        <p className="mt-1.5">
          <button type="button" onClick={cheaper.onSwitch} className={TEXT_LINK}>
            {cheaper.label}: switch
          </button>
        </p>
      ) : null}
      {held ? <p className="mt-1.5 pr-1">{held}</p> : null}
      {paymentsOff ? (
        <p className="mt-1.5 pr-1">{getsDaily(credits.daily) ? `${refillLine(credits.dailyResetsAt, now)}.` : dailyNote(credits.daily)}</p>
      ) : null}
    </div>
  );
}

/** For "Not enough credits" labels: the one place that words it. */
export const NOT_ENOUGH = RUN_BLOCK_LABEL.short;

export { creditWord };

/**
 * Reads the balance again when one of `jobs` stops running (finished, failed, cancelled or gone), and again
 * when the credits of one that ended are settled (the media server reports them "released" or "captured" once
 * the ledger has them), so the badge and the cost line show what the run really took or gave back.
 */
export function useRefreshWhenJobsEnd<T extends { id: string }>(jobs: readonly T[], isRunning: (job: T) => boolean): void {
  const { refresh, status } = useCredits();
  const last = useRef<Map<string, { running: boolean; credits: string }>>(new Map());
  const key = jobs.map((job) => `${job.id}:${isRunning(job) ? 1 : 0}:${chargeOf(job)?.state ?? ""}`).join(",");
  useEffect(() => {
    if (status === "signed-out" || status === "off") {
      last.current = new Map();
      return;
    }
    const now = new Map(jobs.map((job) => [job.id, { running: isRunning(job), credits: chargeOf(job)?.state ?? "" }]));
    let changed = false;
    for (const [id, before] of last.current) {
      const after = now.get(id);
      if (before.running && !after?.running) changed = true;
      else if (after && !after.running && after.credits !== before.credits && after.credits !== "held") changed = true;
    }
    last.current = now;
    if (changed) void refresh();
    // `key` stands for `jobs` and `isRunning`: only who is running and their credits matter.
  }, [key, status, refresh]);
}

/* ---------------------------------------------------------------------------------------------------------
 * Secondary controls that start a new paid run
 * ------------------------------------------------------------------------------------------------------- */

/** "Try again · 3 credits", "Translate again · free"; while blocked, the reason. While credits are off, only the label. */
export function againLabel(label: string, cost: number | null, run: Pick<RunCreditsInfo, "blockLabel">, estimate = false): string {
  if (!CREDITS_LIVE || cost === null) return label;
  if (cost === 0) return `${label} · free`;
  if (run.blockLabel) return run.blockLabel === NOT_ENOUGH ? `${NOT_ENOUGH} (${cost})` : run.blockLabel;
  return `${label} · ${estimate ? "≈ " : ""}${creditWord(cost)}`;
}

/**
 * A text key that starts a new paid run ("Try again", "Transcribe again"), with its price on it. Off while the
 * run can't start, saying why.
 */
export function PaidText({
  label,
  cost,
  estimate = false,
  back = 0,
  onRun,
  icon,
  disabled = false,
  title,
  className = "",
}: {
  label: string;
  /** What the new run costs: 0 for free, null when unknown (only the label shows). */
  cost: number | null;
  estimate?: boolean;
  /** Credits a failed run is giving back that the balance doesn't show yet (useCreditsBack). */
  back?: number;
  onRun: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  const run = useRunCredits(cost, cost, back);
  return (
    <ToolText onClick={onRun} disabled={disabled || run.blocked} icon={icon} title={title} className={className}>
      {againLabel(label, cost, run, estimate)}
    </ToolText>
  );
}

const PANEL_WIDTH = 300;
/** About how tall the panel is, to decide whether it fits under its key. */
const PANEL_HEIGHT = 190;
const EDGE = 8;

/**
 * Where a panel opened from `trigger` fits: the box it may show in is the screen cut down by the first
 * ancestor that clips (a studio frame does), and the panel goes under the key unless there is more room above,
 * shifted sideways to stay inside that box. `left` is relative to the key.
 */
export function panelPlace(trigger: HTMLElement): { left: number; width: number; above: boolean } {
  const rect = trigger.getBoundingClientRect();
  const box = { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
  let el: HTMLElement | null = trigger.parentElement;
  while (el && el !== document.body) {
    const style = getComputedStyle(el);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      const clip = el.getBoundingClientRect();
      box.left = Math.max(box.left, clip.left);
      box.right = Math.min(box.right, clip.right);
      box.top = Math.max(box.top, clip.top);
      box.bottom = Math.min(box.bottom, clip.bottom);
      break;
    }
    el = el.parentElement;
  }
  const width = Math.min(PANEL_WIDTH, Math.max(200, box.right - box.left - 2 * EDGE));
  // Right edges lined up with the key, then kept inside the box.
  let left = rect.width - width;
  const absLeft = rect.left + left;
  if (absLeft < box.left + EDGE) left += box.left + EDGE - absLeft;
  const absRight = rect.left + left + width;
  if (absRight > box.right - EDGE) left -= absRight - (box.right - EDGE);
  const below = box.bottom - rect.bottom;
  const aboveRoom = rect.top - box.top;
  return { left: Math.round(left), width: Math.round(width), above: below < PANEL_HEIGHT && aboveRoom > below };
}

/**
 * An icon key in a history row that runs the item again. It asks first, in a small panel by the key that
 * says what the new run costs and what the account has; the run starts only from that panel's button.
 */
export function PaidAgainIcon({
  label,
  title,
  cost,
  estimate = false,
  back = 0,
  onRun,
  children,
}: {
  /** The key's accessible name, e.g. "Upscale photo.jpg again". */
  label: string;
  /** The panel's question, e.g. "Upscale this image again?" */
  title: string;
  cost: number | null;
  estimate?: boolean;
  /** Credits a failed run is giving back that the balance doesn't show yet (useCreditsBack). */
  back?: number;
  onRun: () => void;
  /** The icon. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const run = useRunCredits(open ? cost : null, open ? cost : null, back);
  const credits = useCredits();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const paid = CREDITS_LIVE && cost !== null && cost > 0;
  const blocked = paid && run.blocked;

  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  useEffect(() => {
    if (!open) return;
    // Into the panel: the run key, or Cancel while the run can't start (only on opening).
    (blockedRef.current ? cancelRef.current : confirmRef.current)?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const go = () => {
    setOpen(false);
    onRun();
  };

  /** Where the panel goes: under the key, or above it when the studio (which clips) or the screen ends first. */
  const [place, setPlace] = useState<{ left: number; width: number; above: boolean }>({ left: 0, width: PANEL_WIDTH, above: false });
  const toggle = () => {
    if (!open && triggerRef.current) setPlace(panelPlace(triggerRef.current));
    setOpen((value) => !value);
  };

  return (
    <div
      ref={rootRef}
      className="relative"
      onBlur={(event) => {
        // Tabbing out of the key and its panel closes the panel.
        if (open && !rootRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={toggle}
        className={`grid h-10 w-10 shrink-0 place-items-center rounded-full transition-colors ${
          open ? "bg-active text-ink" : "text-muted hover:bg-hover hover:text-ink"
        }`}
      >
        {children}
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label={title}
          style={{ left: place.left, width: place.width }}
          className={`fb-unfold absolute z-40 rounded-[22px] bg-raised p-5 text-left shadow-pop ${
            place.above ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]"
          }`}
        >
          <p className="break-words text-[16px] font-medium leading-snug tracking-[-0.012em] text-ink">{title}</p>
          <p className="mt-1.5 text-[14.5px] leading-[1.45] text-muted">
            {paid ? (
              <>
                It runs again as a new job for{" "}
                <span className="fb-num font-medium text-ink">
                  {estimate ? "≈ " : ""}
                  {creditWord(cost)}
                </span>
                {run.total !== null ? (
                  <>
                    . You have <span className="fb-num">{run.total.toLocaleString("en-IN")}</span>.
                  </>
                ) : (
                  "."
                )}
              </>
            ) : CREDITS_LIVE ? (
              "It runs again as a new job."
            ) : (
              "It runs again as a new job, free for now."
            )}
          </p>
          {blocked && run.reason === "frozen" ? (
            <p className="mt-1.5 text-[14.5px] leading-[1.45] text-muted">
              This account is on hold.{" "}
              <Link href={SUPPORT_HREF} className={TEXT_LINK}>
                Contact support
              </Link>
            </p>
          ) : blocked && run.reason === "short" ? (
            <p className="mt-1.5 text-[14.5px] leading-[1.45] text-muted">
              Not enough credits for it.{" "}
              <Link href="/pricing" className={TEXT_LINK}>
                {credits.paymentsMode === "off" ? "See credit options" : "Get credits"}
              </Link>
            </p>
          ) : null}
          <div className="mt-3.5 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
            <button
              ref={confirmRef}
              type="button"
              onClick={go}
              disabled={blocked}
              className="min-h-11 rounded-full bg-ink px-4 text-[15px] font-medium text-canvas transition-opacity hover:opacity-85 disabled:bg-hover disabled:text-muted disabled:hover:opacity-100"
            >
              {paid ? (blocked ? (run.blockLabel ?? NOT_ENOUGH) : `Run again · ${creditWord(cost)}`) : "Run again"}
            </button>
            <button ref={cancelRef} type="button" onClick={() => setOpen(false)} className="min-h-11 rounded-full bg-hover px-4 text-[15px] font-medium transition-colors hover:bg-active">
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
