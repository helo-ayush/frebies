"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, CalendarX2, Coins, CreditCard, Gift, History as HistoryIcon, RotateCcw, SlidersHorizontal, Undo2, type LucideIcon } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { CreditOffers } from "@/components/billing/CreditOffers";
import { useCredits } from "@/components/billing/CreditsProvider";
import { DayMeter } from "@/components/billing/DayMeter";
import {
  DAILY_FREE_CREDITS,
  SUPPORT_HREF,
  creditWord,
  dailyLine,
  dailyNote,
  dateTimeText,
  historyWords,
} from "@/components/billing/format";
import { mergeNewest } from "@/components/billing/rules";
import { TEXT_LINK } from "@/components/billing/styles";
import { AppIcon } from "@/components/icons/AppIcon";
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

const TIME = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });

/** "Today", "Yesterday", "Wed, 23 Dec", or "23 Dec 2025" for another year. */
function dayName(ms: number): string {
  const day = new Date(ms);
  const today = new Date();
  if (day.toDateString() === today.toDateString()) return "Today";
  const before = new Date(today);
  before.setDate(today.getDate() - 1);
  if (day.toDateString() === before.toDateString()) return "Yesterday";
  return (day.getFullYear() === today.getFullYear() ? DAY : DAY_YEAR).format(day);
}

/** The tool a run used, for its icon. */
const RUN_PATH: Record<string, string> = {
  upscale: "/image/upscaler",
  vocal: "/audio/vocal-remover",
  tts: "/audio/text-to-speech",
  stt: "/audio/speech-to-text",
  "dub-script": "/video/dubbing",
  dub: "/video/dubbing",
  "dub-revoice": "/video/dubbing",
};

const KIND_ICON: Partial<Record<HistoryItem["kind"], LucideIcon>> = {
  daily: CalendarDays,
  release: RotateCcw,
  topup: CreditCard,
  plan: CreditCard,
  reversal: Undo2,
  refund: Undo2,
  adjust: SlidersHorizontal,
  bonus: Gift,
};

/** A run shows its tool; credits coming in show what they are. */
function EntryIcon({ item }: { item: HistoryItem }) {
  const path = item.kind === "hold" || item.kind === "capture" ? RUN_PATH[item.tool ?? ""] : undefined;
  if (path) return <AppIcon path={path} className="mt-px shrink-0 self-start text-ink" />;
  const Icon = item.kind === "expire" ? (item.reason === "plan_ended" ? CalendarX2 : RotateCcw) : (KIND_ICON[item.kind] ?? Coins);
  return <Icon size={18} strokeWidth={1.9} aria-hidden className="mt-px shrink-0 self-start text-faint" />;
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

  /** The rows under their days, in the person's own time zone. */
  const days: { key: string; name: string; rows: { row: (typeof rows)[number]; index: number }[] }[] = [];
  rows.forEach((row, index) => {
    const key = new Date(row.item.at).toDateString();
    if (days[days.length - 1]?.key !== key) days.push({ key, name: dayName(row.item.at), rows: [] });
    days[days.length - 1].rows.push({ row, index });
  });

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
        <h2 id="history-title" className="text-[18px] font-semibold tracking-[-0.018em]">
          History
        </h2>
        <p className="text-[13px] text-faint">Newest first, in your time zone</p>
      </div>
      {state === "waiting" || state === "loading" ? (
        <div className={`${CARD} divide-y divide-line`}>
          <p className="sr-only">Loading…</p>
          {[0, 1, 2].map((row) => (
            <div key={row} aria-hidden className="flex h-[60px] items-center gap-3.5 px-5">
              <Bone className="h-[18px] w-[18px]" />
              <Bone className="h-3.5 w-32" />
              <Bone className="ml-auto h-3.5 w-8" />
            </div>
          ))}
        </div>
      ) : rows.length === 0 && state !== "error" ? (
        <div className={`${CARD} flex items-center gap-3.5 px-5 py-4`}>
          <HistoryIcon size={18} strokeWidth={1.9} aria-hidden className="shrink-0 text-faint" />
          <p className="text-[14px] leading-[1.5] text-muted">Nothing yet. Your daily credits, runs and purchases appear here.</p>
        </div>
      ) : rows.length > 0 ? (
        <div className={`${CARD} overflow-hidden`}>
          {days.map((day) => (
            <div key={day.key} className="border-line [&+&]:border-t">
              <h3 className="fb-num border-b border-line bg-canvas px-5 py-2 text-[12.5px] font-medium text-muted sm:px-5">{day.name}</h3>
              <ol className="divide-y divide-line">
                {day.rows.map(({ row: { item, words }, index }) => (
                  <li
                    key={`${item.at}-${item.kind}-${index}`}
                    ref={index === firstNew ? firstNewRef : undefined}
                    tabIndex={index === firstNew ? -1 : undefined}
                    className="flex items-center gap-3.5 px-5 py-3 -outline-offset-2"
                  >
                    <EntryIcon item={item} />
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-medium leading-5">{words!.label}</p>
                      <p className="text-[13px] leading-[1.45] text-muted">
                        <time dateTime={new Date(item.at).toISOString()} className="fb-num">
                          {TIME.format(new Date(item.at))}
                        </time>
                        {words!.detail ? ` · ${words!.detail}` : null}
                      </p>
                    </div>
                    <p className={`fb-num shrink-0 text-right text-[14.5px] ${item.change > 0 ? "font-semibold" : "font-medium text-muted"}`}>
                      {signed(item.change)}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      ) : null}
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
            className={buttonClasses("secondary", "md", "min-h-10")}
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
const PAGE = "mx-auto max-w-[880px] px-[var(--fb-pad)] pb-20 pt-[clamp(28px,5vh,56px)]";

const CARD = "rounded-xl border border-line bg-panel";

/** A grey bar where words or a number will be. */
function Bone({ className }: { className: string }) {
  return <span className={`block animate-pulse rounded-md bg-active motion-reduce:animate-none ${className}`} />;
}

/** One kind of credits: its name, how many are left, what happens to them. */
function Kind({ name, value, meter, children }: { name: string; value: ReactNode; meter?: ReactNode; children: ReactNode }) {
  return (
    <div className="px-5 py-4 sm:py-5">
      <div className="flex items-baseline justify-between gap-4">
        <dt className="text-[14px] font-medium">{name}</dt>
        <dd className="fb-num text-[18px] font-semibold leading-6 tracking-[-0.02em]">{value}</dd>
      </div>
      {meter}
      <p className="fb-num mt-1 text-[13px] leading-[1.5] text-muted">{children}</p>
    </div>
  );
}

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-3">
      <h2 className="text-[18px] font-semibold tracking-[-0.018em]">{title}</h2>
      <p className="mt-0.5 text-[14px] leading-[1.5] text-muted">{children}</p>
    </div>
  );
}

/** The balance card's shape while the account is read. */
function BalanceBones() {
  return (
    <div aria-hidden className="overflow-hidden rounded-2xl border border-line bg-panel">
      <div className="px-5 py-6">
        <Bone className="h-10 w-44" />
        <Bone className="mt-3 h-3.5 w-60 max-w-full" />
      </div>
      <div className="border-t border-line px-5 py-5">
        <Bone className="h-4 w-28" />
        <Bone className="mt-3.5 h-2 w-full" />
        <Bone className="mt-3 h-3.5 w-52 max-w-full" />
      </div>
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
        <p className="sr-only">Loading…</p>
        <BalanceBones />
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="mx-auto max-w-[440px] px-[var(--fb-pad)] pb-20 pt-[clamp(48px,14vh,132px)] text-center">
        {CREDITS_LIVE ? <DayMeter left={DAILY_FREE_CREDITS} perDay={DAILY_FREE_CREDITS} className="mx-auto mb-6 h-2 w-[180px]" /> : null}
        <h1 className="text-[24px] font-semibold tracking-[-0.02em]">Sign in to see your credits</h1>
        <p className="mt-2 text-balance text-[15px] leading-[1.5] text-muted">
          Your balance, your pass and everything your credits went on. {FREE_OFFER.sentence}
        </p>
        <div className="mt-6 space-y-2">
          <Link href={`/sign-in?redirect_url=${back}`} className="fb-run">
            <span className="fb-run-label">Sign in</span>
          </Link>
          <Link href={`/sign-up?redirect_url=${back}`} className={buttonClasses("secondary", "lg", "w-full rounded-lg")}>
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
      {CREDITS_LIVE ? null : (
        <p className="mb-5 rounded-lg bg-hover px-4 py-3 text-[14px] leading-[1.5]">
          Credits aren&apos;t switched on yet. Until they are, the AI tools are free for signed-in accounts, within daily
          limits.
        </p>
      )}
      <div className="overflow-hidden rounded-2xl border border-line bg-panel">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-5 px-5 py-6">
          <div className="min-w-0">
            {balance ? (
              <h1 className="fb-num flex flex-wrap items-baseline gap-x-2.5 leading-none">
                <span className="text-[44px] font-semibold tracking-[-0.045em]">{balance.total.toLocaleString("en-IN")}</span>{" "}
                <span className="text-[17px] font-medium tracking-[-0.015em] text-muted">
                  {balance.total === 1 ? "credit" : "credits"}
                </span>
              </h1>
            ) : (
              <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.025em]">Your credits</h1>
            )}
            <p className="mt-2.5 break-words text-[13.5px] leading-[1.5] text-muted">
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
            <a href="#passes" className={buttonClasses("primary", "md", "min-h-10")}>
              Get credits
            </a>
          ) : null}
        </header>

        <section aria-label="Balances" className="border-t border-line">
          {status === "off" ? (
            <p className="px-5 py-5 text-[14px] text-muted">Your balance shows here once credits are switched on.</p>
          ) : balance ? (
            <dl className="grid divide-y divide-line sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Kind
                  name="Daily credits"
                  value={
                    daily?.eligible ? (
                      <>
                        {balance.daily} <span className="text-[14px] font-medium tracking-normal text-muted">of {daily.perDay}</span>
                      </>
                    ) : (
                      String(balance.daily)
                    )
                  }
                  meter={daily?.eligible ? <DayMeter left={balance.daily} perDay={daily.perDay} className="mb-2.5 mt-2.5 h-2" /> : null}
                >
                  {dailyLine(daily, credits.dailyResetsAt, now)}
                </Kind>
              </div>
              <div className="sm:border-r sm:border-line">
                <Kind name={plan?.name ? `${plan.name} pass` : "Pass"} value={balance.plan.toLocaleString("en-IN")}>
                  {plan ? (
                    <>Ends {dateTimeText(plan.expiresAt)}</>
                  ) : (
                    <>
                      No pass running. <a href="#passes" className={TEXT_LINK}>See passes</a>
                    </>
                  )}
                </Kind>
              </div>
              <div>
                <Kind name="Top-up" value={balance.topup.toLocaleString("en-IN")}>
                  Never expire
                </Kind>
              </div>
            </dl>
          ) : (
            <div className="px-5 py-5 text-[14px]" aria-live="polite">
              {status === "loading" || status === "idle" ? (
                <>
                  <p className="sr-only">Loading your credits…</p>
                  <Bone className="h-4 w-28" />
                  <Bone className="mt-3.5 h-2 w-full" />
                  <Bone className="mt-3 h-3.5 w-52 max-w-full" />
                </>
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
            <div className="space-y-1 border-t border-line px-5 py-4 text-[13.5px] leading-[1.5] text-muted">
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
      </div>

      {status !== "loading" && error && balance ? (
        <p className="mt-3 text-[13.5px] text-muted">
          These numbers may be out of date: {error.message}{" "}
          <button type="button" onClick={() => void credits.refresh()} className={TEXT_LINK}>
            Try again
          </button>
        </p>
      ) : null}

      {CREDITS_LIVE ? (
        <div className="mt-12">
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
        sectionClassName="mt-12"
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
