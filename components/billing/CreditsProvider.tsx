"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { sitePaymentsMode, type CreditsStatus } from "@/components/billing/rules";
import {
  LedgerBrowserError,
  ledgerBrowser,
  type LedgerBalance,
  type LedgerMe,
  type LedgerPlan,
  type PaymentsMode,
} from "@/lib/billing/ledger-browser";
import { CREDITS_LIVE } from "@/lib/site/business";

/**
 * The signed-in person's credits, read from the ledger (GET /v1/me).
 *
 * Nothing is read until a page asks for the numbers with useCredits({ load: true }): the paid studios (through
 * useRunCredits), /pricing, /account, and the balance key once its panel is opened. The first GET /v1/me opens
 * the ledger account and grants the day's credits, so the free tools and other pages never send it. While
 * credits are off in this build (CREDITS_LIVE in lib/site/business.ts) nothing is read at all: the state is
 * "off". Signed out it does nothing and calls nothing.
 *
 * Once asked, it reads the account, again when the window comes back into focus (at most every 30 s, and only
 * while a page still wants the numbers), just after the daily refill or the end of a pass, and whenever a paid
 * tool calls refresh() (when a job is accepted and when it ends). A ledger that cannot be reached only leaves
 * the numbers unknown: no page waits for it.
 */

export type { CreditsStatus };

export interface CreditsState {
  status: CreditsStatus;
  /** Null until the first read worked. */
  balance: LedgerBalance | null;
  /** The next refill of the daily credits (00:00 India time), ms; null until known. */
  dailyResetsAt: number | null;
  /** The running 30-day pass, if any. */
  plan: LedgerPlan | null;
  /** The ledger's mode as this build takes it ("live" counts only when PAYMENTS_LIVE is on). */
  paymentsMode: PaymentsMode;
  /** Whether this account gets the daily credits, and the ledger's word for why not. */
  daily: { eligible: boolean; status: string; perDay: number } | null;
  /** The account is on hold (a dispute, or an admin). */
  frozen: boolean;
  /** This person can start a checkout now (mode, keys, account in order). */
  checkoutAvailable: boolean;
  /** The last read failed (the numbers above are from before, if any). */
  error: LedgerBrowserError | null;
  /** When the numbers were read, ms. */
  updatedAt: number | null;
  /**
   * When the read behind the numbers on screen began, ms: anything that changed on the ledger before then
   * (a failed run's credits given back) is in them.
   */
  readAt: number | null;
  /** Read the account again now (coalesced; safe to call often). */
  refresh: () => Promise<void>;
}

const FOCUS_GAP_MS = 30_000;
/** refresh() calls closer together than this share one read. */
const REFRESH_GAP_MS = 2_000;
const DAY_MS = 86_400_000;

const noop = async () => {};

const SIGNED_OUT: CreditsState = {
  status: "signed-out",
  balance: null,
  dailyResetsAt: null,
  plan: null,
  paymentsMode: "off",
  daily: null,
  frozen: false,
  checkoutAvailable: false,
  error: null,
  updatedAt: null,
  readAt: null,
  refresh: noop,
};

const OFF: CreditsState = { ...SIGNED_OUT, status: "off" };

const CreditsContext = createContext<CreditsState>(SIGNED_OUT);
/** Registers a page that wants the numbers; returns the function that takes it off again. */
const DemandContext = createContext<() => () => void>(() => () => {});

export function CreditsProvider({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, user } = useAuthSession();
  const signedIn = isLoaded && isSignedIn && Boolean(user?.id);
  const userId = CREDITS_LIVE && signedIn ? (user?.id ?? null) : null;

  const [me, setMe] = useState<LedgerMe | null>(null);
  const [status, setStatus] = useState<CreditsStatus>("signed-out");
  const [error, setError] = useState<LedgerBrowserError | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [demand, setDemand] = useState(0);
  const wanted = demand > 0;

  const userRef = useRef<string | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const trailing = useRef<Promise<void> | null>(null);
  const controller = useRef<AbortController | null>(null);
  /** When the last read started, ms; 0 = never for this user (or due again). */
  const lastRead = useRef(0);

  const want = useCallback(() => {
    setDemand((n) => n + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      setDemand((n) => Math.max(0, n - 1));
    };
  }, []);

  const read = useCallback((): Promise<void> => {
    const forUser = userRef.current;
    if (!forUser) return Promise.resolve();
    if (inflight.current) return inflight.current;
    const abort = new AbortController();
    controller.current = abort;
    const startedAt = Date.now();
    lastRead.current = startedAt;
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        const next = await ledgerBrowser.me({ signal: abort.signal });
        if (userRef.current !== forUser || abort.signal.aborted) return;
        if (next.userId !== forUser) {
          // The token and the page disagree about who is signed in: show nothing rather than someone's numbers.
          setMe(null);
          setError(new LedgerBrowserError({ status: 401, code: "AUTH_REQUIRED", message: "Sign in again to see your credits." }));
          setStatus("error");
          return;
        }
        setMe(next);
        setError(null);
        setStatus("ready");
        setUpdatedAt(Date.now());
        setReadAt(startedAt);
      } catch (err) {
        if (userRef.current !== forUser || abort.signal.aborted) return;
        const failure =
          err instanceof LedgerBrowserError
            ? err
            : new LedgerBrowserError({ status: null, code: "NETWORK", message: "Couldn't load your credits. Try again." });
        setError(failure);
        // Numbers read earlier stay on screen; with none, the state says so.
        setStatus((current) => (current === "ready" ? "ready" : "error"));
      } finally {
        if (inflight.current === run) inflight.current = null;
      }
    })();
    inflight.current = run;
    return run;
  }, []);

  const refresh = useCallback((): Promise<void> => {
    if (!userRef.current) return Promise.resolve();
    const since = Date.now() - lastRead.current;
    if (!inflight.current && since >= REFRESH_GAP_MS) return read();
    // A read is going or has just been made: one more read after it, for whatever changed since.
    if (!trailing.current) {
      const wait = Math.max(REFRESH_GAP_MS - since, 250);
      const next: Promise<void> = new Promise<void>((resolve) => {
        window.setTimeout(() => {
          void (inflight.current ?? Promise.resolve())
            .then(() => {
              trailing.current = null;
              return read();
            })
            .finally(resolve);
        }, wait);
      });
      trailing.current = next;
    }
    return trailing.current;
  }, [read]);

  // Sign-in, sign-out and a change of user start over. Nothing is read until a page asks.
  useEffect(() => {
    userRef.current = userId;
    controller.current?.abort();
    inflight.current = null;
    trailing.current = null;
    lastRead.current = 0;
    setMe(null);
    setError(null);
    setUpdatedAt(null);
    setReadAt(null);
    setStatus(userId ? "idle" : "signed-out");
    return () => {
      controller.current?.abort();
    };
  }, [userId]);

  // A page wants the numbers: read them the first time, and again when the last read is older than 30 s.
  useEffect(() => {
    if (!userId || !wanted) return;
    if (lastRead.current === 0) setStatus((current) => (current === "idle" ? "loading" : current));
    if (Date.now() - lastRead.current >= FOCUS_GAP_MS) void read();
  }, [userId, wanted, read]);

  // Back to the tab: read again if the last read is older than 30 s (only while a page wants the numbers).
  useEffect(() => {
    if (!userId || !wanted) return;
    const onFocus = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastRead.current >= FOCUS_GAP_MS) void read();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [userId, wanted, read]);

  // Just after the daily refill or the end of a pass, the numbers change by themselves: read them then.
  const resetAt = me?.daily.resetAt ?? null;
  const planEnds = me?.plan?.expiresAt ?? null;
  useEffect(() => {
    if (!userId || !wanted) return;
    const now = Date.now();
    const next = [resetAt, planEnds].filter((t): t is number => typeof t === "number" && t > now).sort((a, b) => a - b)[0];
    if (!next || next - now > DAY_MS + 60_000) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === "visible") void read();
      else lastRead.current = 1; // read on the next focus
    }, next - now + 3_000);
    return () => window.clearTimeout(timer);
  }, [userId, wanted, resetAt, planEnds, read]);

  const value = useMemo<CreditsState>(() => {
    if (!signedIn) return SIGNED_OUT;
    if (!CREDITS_LIVE || !userId) return OFF;
    const mode = sitePaymentsMode(me?.paymentsMode ?? "off");
    return {
      // Before the reset effect has run for a new sign-in, the state still says "signed-out".
      status: status === "signed-out" ? "idle" : status,
      balance: me?.balance ?? null,
      dailyResetsAt: me?.daily.resetAt ?? null,
      plan: me?.plan ?? null,
      paymentsMode: mode,
      daily: me ? { eligible: me.daily.eligible, status: me.daily.status, perDay: me.daily.perDay } : null,
      frozen: me?.status === "frozen",
      checkoutAvailable: mode !== "off" && (me?.checkoutAvailable ?? false),
      error,
      updatedAt,
      readAt,
      refresh,
    };
  }, [signedIn, userId, status, me, error, updatedAt, readAt, refresh]);

  return (
    <DemandContext.Provider value={want}>
      <CreditsContext.Provider value={value}>{children}</CreditsContext.Provider>
    </DemandContext.Provider>
  );
}

/**
 * The signed-in person's credits (a signed-out state when nobody is signed in, "off" while credits are off).
 * `load: true` asks for the numbers while the calling component is on screen; without it the state is read
 * as it is, and nothing is fetched on its account.
 */
export function useCredits(options?: { load?: boolean }): CreditsState {
  const want = useContext(DemandContext);
  const load = options?.load === true;
  useEffect(() => (load ? want() : undefined), [load, want]);
  return useContext(CreditsContext);
}
