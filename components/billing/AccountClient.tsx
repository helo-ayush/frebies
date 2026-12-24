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
import { TEXT_LINK } from "@/components/billing/styles";
import { buttonClasses } from "@/components/ui/Button";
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
    <section aria-labelledby="history-title">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="history-title" className="text-[18px] font-semibold tracking-[-0.012em]">
          History
        </h2>
        <p className="text-[13px] text-faint">Newest first, in your time zone</p>
      </div>
      {state === "waiting" || state === "loading" ? (
        <p className="rounded-xl border border-line bg-panel px-4 py-5 text-[14px] text-muted sm:px-5">Loading…</p>
      ) : rows.length === 0 && state !== "error" ? (
        <p className="rounded-xl border border-line bg-panel px-4 py-5 text-[14px] text-muted sm:px-5">
          Nothing yet. Your daily credits, runs and purchases appear here.
        </p>
      ) : (
        <ol className="divide-y divide-line rounded-xl border border-line bg-panel px-4 sm:px-5">
          {rows.map(({ item, words }, index) => (
            <li
              key={`${item.at}-${item.kind}-${index}`}
              ref={index === firstNew ? firstNewRef : undefined}
              tabIndex={index === firstNew ? -1 : undefined}
              className="flex items-center justify-between gap-4 py-3 outline-offset-2"
            >
              <div className="min-w-0">
                <p className="text-[14.5px] font-medium">{words!.label}</p>
                <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">
                  <time dateTime={new Date(item.at).toISOString()} className="fb-num">
                    {shortDateTimeText(item.at)}
                  </time>
                  {words!.detail ? ` · ${words!.detail}` : null}
                </p>
              </div>
              <p className={`fb-num shrink-0 text-right text-[15px] font-medium ${item.change < 0 ? "text-muted" : ""}`}>
                {signed(item.change)}
              </p>
            </li>
          ))}
        </ol>
      )}
      <div aria-live="polite" className="mt-3 flex flex-wrap items-center gap-3">
        {state === "error" ? (
          <>
            <p className="text-[14px] text-danger">{error}</p>
            <button type="button" onClick={() => void load(items.length > 0 ? cursor : null, items.length > 0 ? "more" : "first")} className={TEXT_LINK}>
              Try again
            </button>
          </>
        ) : cursor ? (
          <button
            type="button"
            onClick={() => void load(cursor, "more")}
            disabled={state === "more"}
            className={buttonClasses("secondary", "md", "!h-10")}
          >
            {state === "more" ? "Loading…" : "Load more"}
          </button>
        ) : state === "ready" && rows.length > 0 && items.length > 50 ? (
          <p ref={endRef} tabIndex={-1} className="text-[13.5px] text-muted outline-offset-2">
            That&apos;s all your history.
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** The page's column. */
const PAGE = "mx-auto max-w-[860px] px-[var(--fb-pad)] pb-20 pt-[clamp(28px,5vh,56px)]";

/** One kind of credits: its name, what happens to it, how many are left. */
function Kind({ name, value, children }: { name: string; value: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-5 py-3.5">
      <dt className="min-w-0">
        <span className="block text-[14.5px] font-medium">{name}</span>
        <span className="mt-0.5 block text-[13px] leading-[1.45] text-muted">{children}</span>
      </dt>
      <dd className="fb-num shrink-0 text-[16px] font-medium">{value}</dd>
    </div>
  );
}

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-3">
      <h2 className="text-[18px] font-semibold tracking-[-0.012em]">{title}</h2>
      <p className="mt-0.5 text-[14px] leading-[1.5] text-muted">{children}</p>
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
      <div className={PAGE}>
        <p className="text-[14px] text-muted">Loading…</p>
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="mx-auto max-w-[440px] px-[var(--fb-pad)] pb-20 pt-[clamp(56px,16vh,150px)] text-center">
        <h1 className="text-[24px] font-semibold tracking-[-0.02em]">Sign in to see your credits</h1>
        <p className="mt-2.5 text-[15px] leading-[1.5] text-muted">
          Your balance, your pass and everything your credits went on. {FREE_OFFER.sentence}
        </p>
        <div className="mt-6 space-y-2">
          <Link href={`/sign-in?redirect_url=${back}`} className="fb-run">
            <span className="fb-run-label">Sign in</span>
          </Link>
          <Link href={`/sign-up?redirect_url=${back}`} className={buttonClasses("secondary", "lg", "w-full")}>
            Create a free account
          </Link>
        </div>
        <p className="mt-5 text-[13.5px] leading-[1.5] text-muted">
          The free tools never need an account. <Link href="/pricing" className={TEXT_LINK}>How credits work</Link>
        </p>
      </div>
    );
  }

  const { balance, daily, plan, status, error, frozen } = credits;
  const note = dailyNote(daily);

  return (
    <div className={PAGE}>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          {balance ? (
            <h1 className="fb-num text-[34px] font-semibold leading-tight tracking-[-0.03em]">{creditWord(balance.total)}</h1>
          ) : (
            <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.02em]">Your credits</h1>
          )}
          <p className="mt-1 break-words text-[14px] text-muted">
            {balance ? (
              <>
                {frozen
                  ? "On hold"
                  : balance.held > 0
                    ? `${creditWord(balance.held)} held by runs still going`
                    : balance.total === 0
                      ? "Nothing to spend yet"
                      : "Ready to spend"}
                {user?.email ? " · " : null}
              </>
            ) : null}
            {user?.email ? `Signed in as ${user.email}` : null}
          </p>
        </div>
        {balance && !frozen ? (
          <a href="#passes" className={buttonClasses("primary", "md", "!h-10")}>
            Get credits
          </a>
        ) : null}
      </header>
      {CREDITS_LIVE ? null : (
        <p className="mt-5 rounded-lg bg-hover px-4 py-3 text-[14px] leading-[1.5]">
          Credits aren&apos;t switched on yet. Until they are, the AI tools are free for signed-in accounts, within daily
          limits.
        </p>
      )}

      <section aria-label="Balances" className="mt-6 rounded-xl border border-line bg-panel px-4 sm:px-5">
        {status === "off" ? (
          <p className="py-5 text-[14px] text-muted">Your balance shows here once credits are switched on.</p>
        ) : balance ? (
          <dl className="divide-y divide-line">
            <Kind name="Daily credits" value={daily?.eligible ? `${balance.daily} of ${daily.perDay}` : String(balance.daily)}>
              {dailyLine(daily, credits.dailyResetsAt, now)}
            </Kind>
            <Kind name={plan?.name ? `${plan.name} pass` : "Pass"} value={String(balance.plan)}>
              {plan ? (
                <>Ends {dateTimeText(plan.expiresAt)}</>
              ) : (
                <>
                  No pass running. <a href="#passes" className={TEXT_LINK}>See passes</a>
                </>
              )}
            </Kind>
            <Kind name="Top-up" value={String(balance.topup)}>
              Never expire
            </Kind>
          </dl>
        ) : (
          <div className="py-5 text-[14px]" aria-live="polite">
            {status === "loading" || status === "idle" ? (
              <p className="text-muted">Loading your credits…</p>
            ) : (
              <>
                <p>{error?.message ?? "Your credits couldn't be loaded."}</p>
                <button type="button" onClick={() => void credits.refresh()} className={`mt-2 ${TEXT_LINK}`}>
                  Try again
                </button>
              </>
            )}
          </div>
        )}
        {note || frozen ? (
          <div className="space-y-1 border-t border-line py-3.5 text-[13.5px] leading-[1.5] text-muted">
            {frozen ? (
              <p>
                <span className="font-medium text-ink">This account is on hold.</span> Credits can&apos;t be used or bought
                right now.{" "}
                <Link href={SUPPORT_HREF} className={TEXT_LINK}>
                  Contact support
                </Link>
              </p>
            ) : null}
            {note ? <p>{note}</p> : null}
          </div>
        ) : null}
      </section>

      {status !== "loading" && error && balance ? (
        <p className="mt-3 text-[13.5px] text-muted">
          These numbers may be out of date: {error.message}{" "}
          <button type="button" onClick={() => void credits.refresh()} className={TEXT_LINK}>
            Try again
          </button>
        </p>
      ) : null}

      {CREDITS_LIVE ? (
        <div className="mt-10">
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
        sectionClassName="mt-10"
        passesHeading={
          <Heading title="Monthly passes">
            30 days of credits, paid once, with no autopay. <Link href="/pricing" className={TEXT_LINK}>How credits work</Link>
          </Heading>
        }
        topupsHeading={<Heading title="Top-ups">Credits that never expire.</Heading>}
      />
    </div>
  );
}
