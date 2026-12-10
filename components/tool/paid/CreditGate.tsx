"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord, dailyNote, getsDaily, refillLine } from "@/components/billing/format";
import { FREE_FOR_NOW, heldLine, priceAskText, type PriceAsk } from "@/components/billing/RunCredits";
import { LockGlyph } from "@/components/icons/NavGlyph";
import { Arrow } from "@/components/site/kit";
import { buttonClasses } from "@/components/ui/Button";
import { canHoldFile, holdFile } from "@/lib/held-file";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";
import type { CreditShortfall } from "@/lib/worker/errors";

/** How long a new account's "run it again" waits after the refusal (the media server keeps one for 15 s). */
const NO_ACCOUNT_SETTLE_MS = 16_000;

/**
 * Asked when a run can't start:
 * - a guest presses run on a tool that uses credits: sign in (the file waits in this browser);
 * - signed in, but the media server did not accept the sign-in: reload or sign in again;
 * - `shortfall` (the worker answered 402): not enough credits, with both numbers. Nothing runs again by itself.
 *   With reason "no_account" the ledger hasn't opened this account yet: reading the account opens it, so the
 *   gate does that and asks for the run again. The page is never reloaded, so the file and settings stay.
 * - `priceChange` (the worker answered 409 PRICE_CHANGED): the run costs more than the page showed. The new
 *   price is shown and the run goes again only from "Run it" (onConfirmPrice), with that price as its ceiling.
 */
export function CreditGate({
  open,
  onClose,
  action,
  cost,
  estimate = false,
  shortfall = null,
  priceChange = null,
  onConfirmPrice,
  file,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  action: string;
  /** What this run costs, as the page worked it out (null while unknown). */
  cost: number | null;
  /** The cost comes from a length measured in the browser: shown with "≈". */
  estimate?: boolean;
  /** The worker's 402: what the run needs and what the account has. */
  shortfall?: CreditShortfall | null;
  /** The worker's 409 PRICE_CHANGED: its price and what the page had shown. */
  priceChange?: Pick<PriceAsk, "required" | "shown" | "reason"> | null;
  /** "Run it": the studio sends the same run again with the new price as its ceiling. */
  onConfirmPrice?: () => void;
  /** What is loaded now. Held on this device while they sign in. */
  file?: File | null;
  settings?: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  const { isSignedIn, signOut } = useAuthSession();
  const credits = useCredits();
  const [now, setNow] = useState(() => Date.now());

  const redirectQuery =
    pathname && pathname !== "/dashboard"
      ? `?redirect_url=${encodeURIComponent(pathname)}`
      : "";

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setNow(Date.now());
      dialog.showModal();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const holding = useRef({ file, settings });
  holding.current = { file, settings };
  const asking = Boolean(isSignedIn && priceChange);
  useEffect(() => {
    // Kept in this browser through a sign-in or a reload; a 402 or a new price leaves the page as it is.
    if (open && !shortfall && !asking && holding.current.file) {
      void holdFile(pathname, holding.current.file, holding.current.settings);
    }
  }, [open, pathname, shortfall, asking]);

  // No ledger account yet: reading the account opens it (and grants today's credits, when the account gets them).
  const refreshCredits = credits.refresh;
  const noAccount = shortfall?.reason === "no_account";
  const [refusedAt, setRefusedAt] = useState<number | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!open || !noAccount) return;
    setRefusedAt(Date.now());
    void refreshCredits();
    // The media server remembers a refusal for a few seconds (lib/billing/worker-billing.ts, REFUSAL_FRESH_MS):
    // "run it again" waits that long, so the new run isn't refused again from that memory.
    const timer = window.setTimeout(() => setTick((n) => n + 1), NO_ACCOUNT_SETTLE_MS + 100);
    return () => window.clearTimeout(timer);
  }, [open, noAccount, refreshCredits]);
  const accountReady =
    credits.status === "ready" && Boolean(credits.balance) && refusedAt !== null && Date.now() - refusedAt >= NO_ACCOUNT_SETTLE_MS;

  useEffect(() => {
    if (isSignedIn && !shortfall && !priceChange && ref.current?.open) {
      ref.current.close();
    }
    // Closing on sign-in is for the guest gate only; a 402 or a new price opens while signed in and stays.
  }, [isSignedIn]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    // A "close" that comes in after the gate was opened again (a fast second answer) is an old one: ignored.
    const handleClose = () => {
      if (!dialog.open) onClose();
    };
    const handleClick = (event: MouseEvent) => {
      if (event.target === dialog) dialog.close();
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("click", handleClick);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("click", handleClick);
    };
  }, [onClose]);

  const shown = shortfall?.required ?? cost;
  // While credits are off, runs cost nothing: the header says so instead of a price that doesn't apply yet.
  // A price the server asks for is always shown as it is.
  const costText = asking && priceChange
    ? creditWord(priceChange.required)
    : !CREDITS_LIVE
      ? FREE_FOR_NOW
      : shown === null || shown === undefined
        ? "Credits"
        : `${estimate && !shortfall ? "≈ " : ""}${creditWord(shown)}`;
  const held = heldLine(credits.balance?.held);
  const linkClass =
    "font-semibold text-ink underline decoration-[color:var(--fb-line-strong)] underline-offset-[3px] hover:text-[var(--fb-coral-deep)]";

  return (
    <dialog
      ref={ref}
      aria-labelledby="credit-gate-title"
      aria-describedby="credit-gate-description"
      className="fixed inset-0 m-auto h-fit max-h-[calc(100dvh-32px)] w-[min(500px,calc(100vw-32px))] overflow-y-auto border border-line-strong bg-panel p-0 text-ink"
    >
      <div className="flex h-14 items-stretch justify-between border-b border-line">
        <span className="grid w-14 place-items-center border-r border-line text-accent-deep">
          <LockGlyph size={19} />
        </span>
        <span className="fb-num flex flex-1 items-center px-4 text-[13px] uppercase text-muted">This run // {costText}</span>
        <button
          type="button"
          onClick={() => ref.current?.close()}
          aria-label="Close dialog"
          data-slot="dialog-close"
          className="grid w-14 place-items-center border-l border-line text-muted transition-colors hover:bg-hover hover:text-ink"
        >
          <X size={18} aria-hidden />
        </button>
      </div>

      {asking && priceChange ? (
        <PriceChangeBody
          ask={priceChange}
          onConfirm={() => onConfirmPrice?.()}
          onNotNow={() => ref.current?.close()}
          linkClass={linkClass}
        />
      ) : isSignedIn && shortfall ? (
        <div className="p-6 sm:p-8">
          <h2 id="credit-gate-title" className="fb-wide text-[clamp(25px,5vw,34px)]">
            {noAccount ? "Setting up your credits" : "Not enough credits"}
          </h2>
          <div id="credit-gate-description" aria-live="polite" className="mt-4 space-y-3 text-[15.5px] leading-[1.5] text-muted">
            {noAccount ? (
              accountReady && credits.balance ? (
                <p>
                  Your credits are ready: you have{" "}
                  <span className="fb-num font-semibold text-ink">{creditWord(credits.balance.total)}</span>. Close this and
                  run it again. Nothing was charged.
                </p>
              ) : credits.status === "error" ? (
                <p>
                  We couldn&apos;t set up your credits just now. {credits.error?.message ?? "Try again in a minute."} Nothing was
                  charged.
                </p>
              ) : (
                <p>One moment: your account&apos;s credits are being set up. Nothing was charged.</p>
              )
            ) : (
              <>
                <p>
                  {shortfall.required !== undefined && shortfall.balance !== undefined ? (
                    <>
                      This run needs <span className="fb-num font-semibold text-ink">{creditWord(shortfall.required)}</span> and
                      you have <span className="fb-num font-semibold text-ink">{shortfall.balance}</span>.
                    </>
                  ) : (
                    "This run needs more credits than you have."
                  )}{" "}
                  Nothing was charged.
                </p>
                {held ? <p>{held}</p> : null}
                {credits.paymentsMode === "off" ? (
                  <p>
                    Payments open soon.{" "}
                    {getsDaily(credits.daily) ? `${refillLine(credits.dailyResetsAt, now)}.` : dailyNote(credits.daily)}
                  </p>
                ) : null}
              </>
            )}
          </div>

          <div className="mt-7 space-y-2.5">
            {noAccount ? (
              credits.status === "error" ? (
                <button type="button" onClick={() => void credits.refresh()} className="fb-run w-full">
                  <span className="fb-run-icon">
                    <Arrow size={18} />
                  </span>
                  <span className="fb-run-label">Try again</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => ref.current?.close()}
                  disabled={!accountReady}
                  aria-busy={!accountReady || undefined}
                  className="fb-run w-full"
                >
                  <span className="fb-run-icon">
                    <Arrow size={18} />
                  </span>
                  <span className="fb-run-label">{accountReady ? "Close and run it again" : "Setting up…"}</span>
                </button>
              )
            ) : (
              <Link href="/pricing" className="fb-run">
                <span className="fb-run-icon">
                  <Arrow size={18} />
                </span>
                <span className="fb-run-label">{credits.paymentsMode === "off" ? "See credit options" : "Get credits"}</span>
              </Link>
            )}
            <button type="button" onClick={() => ref.current?.close()} className={buttonClasses("secondary", "lg", "w-full")}>
              Not now
            </button>
          </div>

          <p className="mt-5 text-[13px] leading-relaxed text-faint">
            Your file and settings stay on this page. <Link href="/account" className={linkClass}>See your credits</Link>
          </p>
        </div>
      ) : isSignedIn ? (
        <div className="p-6 sm:p-8">
          <h2 id="credit-gate-title" className="fb-wide text-[clamp(25px,5vw,34px)]">
            We couldn&apos;t check your sign-in
          </h2>
          <p id="credit-gate-description" className="mt-4 text-[15.5px] leading-[1.5] text-muted">
            You&apos;re signed in, but the server could not confirm it just now. Reload the page and try again.
            If it keeps happening, sign out and sign in again.
          </p>

          <div className="mt-7 space-y-2.5">
            <button type="button" onClick={() => window.location.reload()} className="fb-run w-full">
              <span className="fb-run-icon">
                <Arrow size={18} />
              </span>
              <span className="fb-run-label">Reload and try again</span>
            </button>
            <button type="button" onClick={() => void signOut()} className={buttonClasses("secondary", "lg", "w-full")}>
              Sign out
            </button>
          </div>

          <p className="mt-5 text-[13px] leading-relaxed text-faint">
            {file && canHoldFile(file)
              ? "Your file and settings wait in this browser for up to 60 minutes."
              : "You come straight back to this tool."}
          </p>
        </div>
      ) : (
        <div className="p-6 sm:p-8">
          <h2 id="credit-gate-title" className="fb-wide text-[clamp(25px,5vw,34px)]">
            Sign in to {action}
          </h2>
          <p id="credit-gate-description" className="mt-4 text-[15.5px] leading-[1.5] text-muted">
            {/* The site's one offer line says what holds today (lib/site/offer.ts): only eligible accounts get daily credits. */}
            <span className="font-semibold text-ink">{FREE_OFFER.sentence}</span>{" "}
            No credits are used until the run starts, and a run that fails gives them back.
          </p>

          <div className="mt-7 space-y-2.5">
            <Link href={`/sign-up${redirectQuery}`} className="fb-run">
              <span className="fb-run-icon">
                <Arrow size={18} />
              </span>
              <span className="fb-run-label">Create a free account</span>
            </Link>
            <Link href={`/sign-in${redirectQuery}`} className={buttonClasses("secondary", "lg", "w-full")}>
              I have an account
            </Link>
          </div>

          <p className="mt-5 text-[13px] leading-relaxed text-faint">
            {file && canHoldFile(file)
              ? "Your file and settings wait in this browser while you sign in, for up to 60 minutes."
              : "You come straight back to this tool."}{" "}
            <Link href="/pricing" className={linkClass}>
              How credits work
            </Link>
          </p>
        </div>
      )}
    </dialog>
  );
}

/**
 * The gate's "new price" mode (409 PRICE_CHANGED): what the server will charge, what the page had shown, and
 * one button that sends the run again at that price. Nothing runs again without it.
 */
export function PriceChangeBody({
  ask,
  onConfirm,
  onNotNow,
  linkClass,
}: {
  ask: Pick<PriceAsk, "required" | "shown" | "reason">;
  onConfirm: () => void;
  onNotNow: () => void;
  linkClass: string;
}) {
  return (
    <div className="p-6 sm:p-8">
      <h2 id="credit-gate-title" className="fb-wide text-[clamp(25px,5vw,34px)]">
        Check the new price
      </h2>
      <div id="credit-gate-description" aria-live="polite" className="mt-4 space-y-3 text-[15.5px] leading-[1.5] text-muted">
        <p>
          {priceAskText(ask)} <span className="text-ink">Nothing was charged.</span>
        </p>
        <p>Run it?</p>
      </div>

      <div className="mt-7 space-y-2.5">
        <button type="button" onClick={onConfirm} data-slot="price-confirm" className="fb-run w-full">
          <span className="fb-run-icon">
            <Arrow size={18} />
          </span>
          <span className="fb-run-label">Run it · {creditWord(ask.required)}</span>
        </button>
        <button type="button" onClick={onNotNow} className={buttonClasses("secondary", "lg", "w-full")}>
          Not now
        </button>
      </div>

      <p className="mt-5 text-[13px] leading-relaxed text-faint">
        Your file and settings stay on this page.{" "}
        <Link href="/pricing" target="_blank" rel="noopener" className={linkClass}>
          How prices work
        </Link>
      </p>
    </div>
  );
}
