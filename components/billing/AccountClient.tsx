"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { CreditOffers } from "@/components/billing/CreditOffers";
import { useCredits } from "@/components/billing/CreditsProvider";
import {
  SUPPORT_HREF,
  creditWord,
  dailyLine,
  dailyNote,
  dateTimeText,
  historyWords,
  shortDateTimeText,
} from "@/components/billing/format";
import { mergeNewest } from "@/components/billing/rules";
import { Arrow, Sq } from "@/components/site/kit";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { LedgerBrowserError, ledgerBrowser, type HistoryItem } from "@/lib/billing/ledger-browser";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";

/**
 * /account: the signed-in person's balances, pass, today's daily credits and history (GET /v1/history,
 * 50 at a time), plus the packs to buy. Signed out it only asks them to sign in, and calls nothing. While
 * credits are off in this build (CREDITS_LIVE) it reads nothing either.
 *
 * The history is read once the account has been read (that first read opens a new account and grants its
 * daily credits, so the history then has them), and its newest entries are read again whenever the balance
 * is. It starts over when the signed-in account changes.
 */

function signed(n: number): string {
  if (n > 0) return `+${n.toLocaleString("en-IN")}`;
  if (n < 0) return `−${Math.abs(n).toLocaleString("en-IN")}`;
  return "0";
}

const LINK =
  "font-semibold text-[var(--fb-ink)] underline decoration-[color:var(--fb-line-strong)] underline-offset-[3px] hover:text-[var(--fb-coral-deep)]";

type HistoryState = "waiting" | "loading" | "ready" | "more" | "error";

/**
 * `ready`: the account has been read (so a new account's first daily credits are in the history).
 * `failed`: the account couldn't be read; the balances above already say why, so this says nothing more.
 * `updatedAt`: when the balance was last read; the newest entries are read again then.
 */
function History({ ready, failed, updatedAt }: { ready: boolean; failed: boolean; updatedAt: number | null }) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<HistoryState>("waiting");
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const started = useRef(false);
  /** After "Load more": items before it, so focus can go to the first new row. */
  const focusFrom = useRef<number | null>(null);
  const firstNewRef = useRef<HTMLLIElement>(null);
  const endRef = useRef<HTMLParagraphElement>(null);

  const load = useCallback(async (from: string | null, mode: "first" | "more") => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setState(mode === "more" ? "more" : "loading");
    setError(null);
    try {
      const page = await ledgerBrowser.history(from, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setItems((current) => {
        if (mode === "more") {
          focusFrom.current = current.length;
          return [...current, ...page.items];
        }
        return page.items;
      });
      setCursor(page.nextCursor);
      setState("ready");
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof LedgerBrowserError ? err.message : "Couldn't load your history. Try again.");
      setState("error");
    }
  }, []);

  /** The newest page again, put over what is shown (loaded pages stay). Quiet: no loading state. */
  const refreshNewest = useCallback(async () => {
    if (abort.current && !abort.current.signal.aborted && state !== "ready") return;
    try {
      const page = await ledgerBrowser.history(null);
      setItems((current) => mergeNewest(current, page.items));
    } catch {
      // Quiet: the list on screen stays as it is.
    }
  }, [state]);

  // The first page, once the account has been read.
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    void load(null, "first");
  }, [ready, load]);

  // The balance was read again (a run ended, a purchase, back to the tab): new entries go on top.
  const seenUpdate = useRef<number | null>(null);
  useEffect(() => {
    if (!updatedAt) return;
    if (seenUpdate.current === null) {
      seenUpdate.current = updatedAt;
      return;
    }
    if (updatedAt === seenUpdate.current) return;
    seenUpdate.current = updatedAt;
    if (started.current && state === "ready") void refreshNewest();
  }, [updatedAt, state, refreshNewest]);

  useEffect(() => () => abort.current?.abort(), []);

  const rows = items
    .map((item, index) => ({ item, index, words: historyWords(item) }))
    .filter((row) => row.words !== null);
  const firstNew = focusFrom.current === null ? -1 : rows.findIndex((row) => row.index >= (focusFrom.current ?? 0));

  // After "Load more", focus the first new row (the button may be gone), or the end note when nothing new shows.
  useEffect(() => {
    if (focusFrom.current === null || state !== "ready") return;
    focusFrom.current = null;
    (firstNewRef.current ?? endRef.current)?.focus();
  }, [items, state]);

  if (!ready && failed) return null;

  return (
    <section aria-labelledby="history-title" className="border-t border-[var(--fb-line)] py-[clamp(40px,5vw,64px)]">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <h2 id="history-title" className="fb-wide text-[clamp(24px,2.6vw,38px)]">
          History
        </h2>
        <p className="text-[14px] text-[var(--fb-muted)]">Newest first. Times are in your time zone.</p>
      </div>
      {state === "waiting" || state === "loading" ? (
        <p className="border-t border-[var(--fb-line-strong)] py-6 text-[15px] text-[var(--fb-muted)]">Loading…</p>
      ) : rows.length === 0 && state !== "error" ? (
        <p className="border-t border-[var(--fb-line-strong)] py-6 text-[15px] text-[var(--fb-muted)]">
          Nothing yet. Your daily credits, runs and purchases appear here.
        </p>
      ) : (
        <ol className="border-t border-[var(--fb-line-strong)]">
          {rows.map(({ item, words }, index) => (
            <li
              key={`${item.at}-${item.kind}-${index}`}
              ref={index === firstNew ? firstNewRef : undefined}
              tabIndex={index === firstNew ? -1 : undefined}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 border-b border-[var(--fb-line)] py-3.5 outline-offset-2 sm:grid-cols-[150px_minmax(0,1fr)_auto]"
            >
              <time dateTime={new Date(item.at).toISOString()} className="fb-num text-[13.5px] text-[var(--fb-muted)] max-sm:col-span-2">
                {shortDateTimeText(item.at)}
              </time>
              <div className="min-w-0">
                <p className="text-[15.5px] font-medium">{words!.label}</p>
                {words!.detail ? <p className="text-[13.5px] text-[var(--fb-muted)]">{words!.detail}</p> : null}
              </div>
              <p className={`fb-num text-right text-[16px] font-semibold ${item.change < 0 ? "text-[var(--fb-muted)]" : ""}`}>
                {signed(item.change)}
              </p>
            </li>
          ))}
        </ol>
      )}
      <div aria-live="polite" className="mt-5 flex flex-wrap items-center gap-4">
        {state === "error" ? (
          <>
            <p className="text-[14.5px] text-[var(--fb-danger)]">{error}</p>
            <button type="button" onClick={() => void load(items.length > 0 ? cursor : null, items.length > 0 ? "more" : "first")} className={LINK}>
              Try again
            </button>
          </>
        ) : cursor ? (
          <button
            type="button"
            onClick={() => void load(cursor, "more")}
            disabled={state === "more"}
            className="h-11 border border-[var(--fb-line-strong)] bg-[var(--fb-panel)] px-5 text-[13.5px] font-semibold uppercase transition-colors hover:border-[var(--fb-ink)] disabled:cursor-progress disabled:opacity-60"
          >
            {state === "more" ? "Loading…" : "Load more"}
          </button>
        ) : state === "ready" && rows.length > 0 && items.length > 50 ? (
          <p ref={endRef} tabIndex={-1} className="text-[14px] text-[var(--fb-muted)] outline-offset-2">
            That&apos;s all your history.
          </p>
        ) : null}
      </div>
    </section>
  );
}

function Stat({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="bg-[var(--fb-panel)] px-5 py-5 sm:px-6">
      <p className="fb-label">{label}</p>
      <p className="fb-wide fb-num mt-3 text-[clamp(28px,2.6vw,40px)]">{value}</p>
      {children ? <div className="mt-2 text-[13.5px] leading-[1.45] text-[var(--fb-muted)]">{children}</div> : null}
    </div>
  );
}

export function AccountClient() {
  const { isLoaded, isSignedIn, user } = useAuthSession();
  const credits = useCredits({ load: true });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const back = encodeURIComponent(sanitizeRedirectUrl("/account", "/account"));

  if (!isLoaded) {
    return (
      <div className="px-[var(--fb-pad)] pb-24 pt-[clamp(44px,6.5vw,104px)]">
        <p className="fb-label">Loading…</p>
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="px-[var(--fb-pad)] pb-[clamp(64px,8vw,128px)] pt-[clamp(44px,6.5vw,104px)]">
        <p className="fb-label flex items-center gap-3">
          <Sq />
          Account //
        </p>
        <h1 className="fb-wide mt-6 max-w-[16ch] text-[clamp(30px,7vw,44px)] md:text-[clamp(44px,5vw,80px)]">Sign in to see your credits</h1>
        <p className="mt-6 max-w-[640px] text-[clamp(17px,1.3vw,20px)] leading-[1.5] text-[#3d3c41]">
          Your balance, your pass and everything your credits went on are here once you sign in. {FREE_OFFER.sentence}
        </p>
        <div className="mt-9 flex flex-wrap items-center gap-x-7 gap-y-4">
          <Link href={`/sign-in?redirect_url=${back}`} className="fb-btn fb-ear !h-[54px] !px-8" style={{ ["--ear" as string]: "14px" }}>
            Sign in
            <Arrow />
          </Link>
          <Link href={`/sign-up?redirect_url=${back}`} className="fb-link">
            Create a free account
            <Arrow />
          </Link>
        </div>
        <p className="mt-8 text-[14.5px] text-[var(--fb-muted)]">
          The free tools never need an account. <Link href="/pricing" className={LINK}>How credits work</Link>
        </p>
      </div>
    );
  }

  const { balance, daily, plan, status, error, frozen } = credits;
  const note = dailyNote(daily);

  return (
    <div className="px-[var(--fb-pad)]">
      <header className="pb-[clamp(32px,4vw,56px)] pt-[clamp(44px,6.5vw,104px)]">
        <p className="fb-label flex items-center gap-3">
          <Sq />
          Account //
        </p>
        <h1 className="fb-wide mt-6 text-[clamp(30px,7vw,44px)] md:text-[clamp(44px,5vw,80px)]">Your credits</h1>
        {user?.email ? (
          <p className="mt-4 text-[15.5px] text-[var(--fb-muted)]">
            Signed in as <span className="font-semibold text-[var(--fb-ink)]">{user.email}</span>
          </p>
        ) : null}
        {CREDITS_LIVE ? null : (
          <p className="mt-6 max-w-[720px] border-l-2 border-[var(--fb-coral)] bg-[var(--fb-panel)] px-4 py-3 text-[15px] leading-[1.5] text-[#3d3c41]">
            Credits aren&apos;t switched on yet. Until they are, the AI tools are free for signed-in accounts, within daily
            limits.
          </p>
        )}
      </header>

      <section aria-label="Balances" className="border border-[var(--fb-line)] bg-[var(--fb-panel)]">
        {status === "off" ? (
          <p className="px-5 py-6 text-[15px] text-[var(--fb-muted)] sm:px-6">Your balance shows here once credits are switched on.</p>
        ) : balance ? (
          <div className="grid gap-px bg-[var(--fb-line)] sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Total" value={balance.total.toLocaleString("en-IN")}>
              {frozen ? (
                <p>On hold</p>
              ) : balance.held > 0 ? (
                <p>{creditWord(balance.held)} held by runs still going</p>
              ) : balance.total === 0 ? (
                <p>Nothing to spend yet</p>
              ) : (
                <p>Ready to spend</p>
              )}
            </Stat>
            <Stat label="Today's daily credits" value={daily?.eligible ? `${balance.daily} / ${daily.perDay}` : String(balance.daily)}>
              <p>{dailyLine(daily, credits.dailyResetsAt, now)}</p>
            </Stat>
            <Stat label={plan?.name ? `${plan.name} pass` : "Pass"} value={String(balance.plan)}>
              {plan ? (
                <p>Ends {dateTimeText(plan.expiresAt)}</p>
              ) : (
                <p>
                  No pass running. <a href="#passes" className={LINK}>See passes</a>
                </p>
              )}
            </Stat>
            <Stat label="Top-up" value={String(balance.topup)}>
              <p>Never expire</p>
            </Stat>
          </div>
        ) : (
          <div className="px-5 py-6 text-[15px] sm:px-6" aria-live="polite">
            {status === "loading" || status === "idle" ? (
              <p className="text-[var(--fb-muted)]">Loading your credits…</p>
            ) : (
              <>
                <p>{error?.message ?? "Your credits couldn't be loaded."}</p>
                <button type="button" onClick={() => void credits.refresh()} className={`mt-2 ${LINK}`}>
                  Try again
                </button>
              </>
            )}
          </div>
        )}
        {note || frozen ? (
          <div className="space-y-1 border-t border-[var(--fb-line)] px-5 py-4 text-[14px] text-[var(--fb-muted)] sm:px-6">
            {frozen ? (
              <p>
                <span className="font-semibold text-[var(--fb-ink)]">This account is on hold.</span> Credits can&apos;t be used
                or bought right now.{" "}
                <Link href={SUPPORT_HREF} className={LINK}>
                  Contact support
                </Link>
              </p>
            ) : null}
            {note ? <p>{note}</p> : null}
          </div>
        ) : null}
      </section>

      {status !== "loading" && error && balance ? (
        <p className="mt-3 text-[14px] text-[var(--fb-muted)]">
          These numbers may be out of date: {error.message}{" "}
          <button type="button" onClick={() => void credits.refresh()} className={LINK}>
            Try again
          </button>
        </p>
      ) : null}

      {CREDITS_LIVE ? (
        <div className="mt-[clamp(40px,5vw,64px)]">
          {/* A change of signed-in account starts the history over: one person's entries never mix with another's. */}
          <History
            key={user?.id ?? "none"}
            ready={status === "ready"}
            failed={status === "error" && !balance}
            updatedAt={credits.updatedAt}
          />
        </div>
      ) : null}

      <CreditOffers
        returnTo="/account"
        sectionClassName="border-t border-[var(--fb-line)] py-[clamp(40px,5vw,64px)]"
        passesHeading={
          <div className="mb-6">
            <h2 className="fb-wide text-[clamp(24px,2.6vw,38px)]">Monthly passes</h2>
            <p className="mt-3 max-w-[640px] text-[15.5px] leading-[1.5] text-[#3d3c41]">
              30 days of credits, paid once, with no autopay. <Link href="/pricing" className={LINK}>How credits work</Link>
            </p>
          </div>
        }
        topupsHeading={
          <div className="mb-6">
            <h2 className="fb-wide text-[clamp(24px,2.6vw,38px)]">Top-ups</h2>
            <p className="mt-3 max-w-[640px] text-[15.5px] leading-[1.5] text-[#3d3c41]">Credits that never expire.</p>
          </div>
        }
      />
    </div>
  );
}
