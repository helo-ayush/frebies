"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, CalendarX2, Coins, CreditCard, Gift, RotateCcw, SlidersHorizontal, Undo2, type LucideIcon } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { CreditOffers } from "@/components/billing/CreditOffers";
import { useCredits } from "@/components/billing/CreditsProvider";
import { DayMeter } from "@/components/billing/DayMeter";
import {
  SUPPORT_HREF,
  creditWord,
  dailyLine,
  dailyNote,
  dateTimeText,
  historyWords,
} from "@/components/billing/format";
import { mergeNewest } from "@/components/billing/rules";
import { TEXT_LINK } from "@/components/billing/styles";
import { Clay } from "@/components/clay/Clay";
import { AppIcon } from "@/components/icons/AppIcon";
import { Roll } from "@/components/ui/Roll";
import { sanitizeRedirectUrl } from "@/lib/auth/clerk-config";
import { LedgerBrowserError, ledgerBrowser, type HistoryItem } from "@/lib/billing/ledger-browser";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";
import "./billing.css";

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
  if (path) return <AppIcon path={path} size={19} className="mt-0.5 shrink-0 self-start text-ink" />;
  const Icon = item.kind === "expire" ? (item.reason === "plan_ended" ? CalendarX2 : RotateCcw) : (KIND_ICON[item.kind] ?? Coins);
  return <Icon size={19} strokeWidth={1.7} aria-hidden className="mt-0.5 shrink-0 self-start text-faint" />;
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
      <div className="bl-head">
        <h2 id="history-title" className="app-h2">
          History
        </h2>
        <p>Newest first, in your time zone</p>
      </div>
      {state === "waiting" || state === "loading" ? (
        <div className="bl-days">
          <p className="sr-only">Loading…</p>
          <div className="bl-date" aria-hidden>
            <span className="bl-bone h-4 w-16" />
            <div>
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex h-[60px] items-center gap-4">
                  <span className="bl-bone h-5 w-5" />
                  <span className="bl-bone h-4 w-40" />
                  <span className="bl-bone ml-auto h-6 w-10" />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : rows.length === 0 && state !== "error" ? (
        <p className="rounded-2xl bg-hover px-6 py-7 text-[16px] leading-[1.5] text-muted">Nothing yet. Your daily credits, runs and purchases appear here.</p>
      ) : rows.length > 0 ? (
        <div className="bl-days">
          {days.map((day) => (
            <div key={day.key} className="bl-date">
              <h3 className="fb-num">{day.name}</h3>
              <ol>
                {day.rows.map(({ row: { item, words }, index }) => (
                  <li
                    key={`${item.at}-${item.kind}-${index}`}
                    ref={index === firstNew ? firstNewRef : undefined}
                    tabIndex={index === firstNew ? -1 : undefined}
                    className="bl-entry"
                  >
                    <EntryIcon item={item} />
                    <div className="min-w-0 flex-1">
                      <p className="text-[16px] leading-6">{words!.label}</p>
                      <p className="text-[14.5px] leading-[1.45] text-muted">
                        <time dateTime={new Date(item.at).toISOString()} className="fb-num">
                          {TIME.format(new Date(item.at))}
                        </time>
                        {words!.detail ? `, ${words!.detail}` : null}
                      </p>
                    </div>
                    <p className={`bl-change ${item.change > 0 ? "" : "text-muted"}`}>{signed(item.change)}</p>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      ) : null}
      <div aria-live="polite" className="mt-4 flex flex-wrap items-center gap-3 lg:pl-[176px]">
        {state === "error" ? (
          <>
            <p className="text-[15px] text-danger">{error}</p>
            <button type="button" onClick={() => void load(items.length > 0 ? cursor : null, items.length > 0 ? "more" : "first")} className={TEXT_LINK}>
              Try again
            </button>
          </>
        ) : cursor ? (
          <button
            type="button"
            onClick={() => void load(cursor, "more")}
            disabled={state === "more"}
            className="app-key h-11 !rounded-full px-5 text-[15px] font-medium"
          >
            {state === "more" ? "Loading…" : "Load more"}
          </button>
        ) : state === "ready" && rows.length > 0 && items.length > 50 ? (
          <p ref={endRef} tabIndex={-1} className="text-[15px] text-muted outline-offset-2">
            That&apos;s all your history.
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** The page's column. */
const PAGE = "mx-auto max-w-[1500px] px-3 pb-20 max-lg:pt-1";

/** One kind of credits: how many are left, its name, what happens to them. */
function Kind({ name, value, meter, children }: { name: string; value: ReactNode; meter?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd className="bl-count">{value}</dd>
      {meter ? <dd aria-hidden>{meter}</dd> : null}
      <dd className="bl-note">{children}</dd>
    </div>
  );
}

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="bl-head">
      <h2 className="app-h2">{title}</h2>
      <p>{children}</p>
    </div>
  );
}

/** The balances' shape while the account is read. */
function Bones() {
  return (
    <div aria-hidden className="bl-have">
      {[0, 1, 2].map((one) => (
        <div key={one}>
          <span className="bl-bone h-4 w-20" />
          <span className="bl-bone mt-3 h-9 w-24" />
          <span className="bl-bone mt-3 h-4 w-40 max-w-full" />
        </div>
      ))}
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
        <div data-room="audio" className="bl-room is-account in-room">
          <span aria-hidden className="bl-bone h-[88px] w-52" />
          <Bones />
        </div>
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className={PAGE}>
        <div data-room="audio" data-clay-area className="bl-room in-room lg:!min-h-[calc(100dvh-var(--fb-bar)-40px)]">
          <Clay name="coin" lively playable />
          <h1 className="app-h1">
            Sign in to see <span className="whitespace-nowrap">your credits</span>
          </h1>
          <p className="bl-lead">Your balance, your pass and everything your credits went on. {FREE_OFFER.sentence}</p>
          <div className="mt-8 flex flex-wrap gap-2.5">
            <Link href={`/sign-in?redirect_url=${back}`} className="fb-run">
              Sign in
            </Link>
            <Link href={`/sign-up?redirect_url=${back}`} className="bl-soft max-[860px]:w-full">
              Create a free account
            </Link>
          </div>
          <p className="mt-7 text-[15px] leading-[1.5] text-[var(--on-room-2)]">
            The free tools never need an account.{" "}
            <Link href="/pricing" className="bl-link">
              How credits work
            </Link>
          </p>
        </div>
      </div>
    );
  }

  const { balance, daily, plan, status, error, frozen } = credits;
  const note = dailyNote(daily);

  return (
    <div className={PAGE}>
      {CREDITS_LIVE ? null : (
        <p className="mb-3 rounded-2xl bg-hover px-5 py-4 text-[15px] leading-[1.5]">
          Credits aren&apos;t switched on yet. Until they are, the AI tools are free for signed-in accounts, within daily
          limits.
        </p>
      )}
      <div data-room={frozen ? "plain" : "audio"} data-clay-area className="bl-room is-account in-room">
        <header>
          <Clay name="coin" lively={!frozen} playable />
          {balance ? (
            <h1 className="bl-total">
              <Roll value={balance.total} text={balance.total.toLocaleString("en-IN")} />{" "}
              <small>{balance.total === 1 ? "credit" : "credits"}</small>
            </h1>
          ) : (
            <h1 className="app-h1">Your credits</h1>
          )}
          <p className="bl-lead break-words">
            {balance ? (
              <>
                {frozen
                  ? "On hold"
                  : balance.held > 0
                    ? `${creditWord(balance.held)} held by runs still going`
                    : balance.total === 0
                      ? "Nothing to spend yet"
                      : "Ready to spend"}
                {user?.email ? ". " : null}
              </>
            ) : null}
            {user?.email ? <span className="inline-block">Signed in as {user.email}</span> : null}
          </p>
          {balance && !frozen ? (
            <a href="#passes" className="fb-run mt-6">
              Get credits
            </a>
          ) : null}
        </header>

        <section aria-label="Balances">
          {status === "off" ? (
            <p className="bl-lead">Your balance shows here once credits are switched on.</p>
          ) : balance ? (
            <dl className="bl-have">
              <Kind
                name="Daily"
                value={
                  daily?.eligible ? (
                    <>
                      {balance.daily} <small>of {daily.perDay}</small>
                    </>
                  ) : (
                    String(balance.daily)
                  )
                }
                meter={daily?.eligible ? <DayMeter left={balance.daily} perDay={daily.perDay} className="mb-2.5 mt-1.5" /> : null}
              >
                {dailyLine(daily, credits.dailyResetsAt, now)}
              </Kind>
              <Kind name={plan?.name ? `${plan.name} pass` : "Pass"} value={balance.plan.toLocaleString("en-IN")}>
                {plan ? (
                  <>Ends {dateTimeText(plan.expiresAt)}</>
                ) : (
                  <>
                    No pass running.{" "}
                    <a href="#passes" className="bl-link">
                      See passes
                    </a>
                  </>
                )}
              </Kind>
              <Kind name="Top-up" value={balance.topup.toLocaleString("en-IN")}>
                Never expire
              </Kind>
            </dl>
          ) : (
            <div aria-live="polite">
              {status === "loading" || status === "idle" ? (
                <>
                  <p className="sr-only">Loading your credits…</p>
                  <Bones />
                </>
              ) : (
                <>
                  <p className="text-[16px]">{error?.message ?? "Your credits couldn't be loaded."}</p>
                  <button type="button" onClick={() => void credits.refresh()} className="fb-run mt-5">
                    Try again
                  </button>
                </>
              )}
            </div>
          )}
          {note || frozen ? (
            <div className="mt-6 space-y-1 text-[15px] leading-[1.5]">
              {frozen ? (
                <p>
                  <span className="font-medium">This account is on hold.</span> Credits can&apos;t be used or bought right now.{" "}
                  <Link href={SUPPORT_HREF} className="bl-link">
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
        <p className="mt-3 text-[15px] text-muted">
          These numbers may be out of date: {error.message}{" "}
          <button type="button" onClick={() => void credits.refresh()} className={TEXT_LINK}>
            Try again
          </button>
        </p>
      ) : null}

      {CREDITS_LIVE ? (
        <div className="mt-[clamp(36px,6.5vh,60px)]">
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
        sectionClassName="mt-[clamp(44px,8vh,76px)]"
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
