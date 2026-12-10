"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { creditWord, dayText } from "@/components/billing/format";
import { orderMatchesOffer } from "@/components/billing/rules";
import { LedgerBrowserError, ledgerBrowser, type CheckoutOrder, type OrderOutcome } from "@/lib/billing/ledger-browser";

/**
 * Buying credits: POST /v1/checkout makes the order, Razorpay Checkout takes the payment, and the ledger
 * grants the credits once it has checked the payment itself (POST /v1/checkout/verify, the Razorpay webhook,
 * or its reconcile job). This page never grants anything.
 *
 * Razorpay's script is loaded before any order is made, so a blocked script never leaves orders behind. The
 * order the ledger makes must be for the card that was clicked, at the price and credits that card shows;
 * otherwise the payment window is not opened. When the window is closed without a payment, the page says so
 * at once and leaves the buttons on, then checks the order quietly twice in case a payment (a UPI app, a bank
 * page) still lands. Only after a payment was tried does it wait on the ledger for about a minute.
 */

const SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";
const SCRIPT_TIMEOUT_MS = 15_000;
/** Waits between order checks after a tried payment that isn't confirmed yet: about a minute in all. */
const POLL_DELAYS_MS = [2_000, 3_000, 4_000, 6_000, 8_000, 10_000, 12_000, 15_000];
/** Quiet checks after the window was closed with no payment tried. */
const QUIET_DELAYS_MS = [4_000, 15_000];
/** The site's coral, dark enough to carry white text (the fill under the run buttons). */
const THEME_COLOR = "#d8431b";

type RazorpayHandlerResponse = {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
};
type RazorpayInstance = { open: () => void; on?: (event: string, callback: (payload: unknown) => void) => void };
type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayInstance;

let scriptLoad: Promise<RazorpayConstructor> | null = null;

function razorpayGlobal(): RazorpayConstructor | null {
  const value = (window as unknown as { Razorpay?: unknown }).Razorpay;
  return typeof value === "function" ? (value as RazorpayConstructor) : null;
}

/** Loads Razorpay's checkout.js once, on demand, and gives up after 15 s (a later try loads it again). */
function loadRazorpay(): Promise<RazorpayConstructor> {
  const ready = razorpayGlobal();
  if (ready) return Promise.resolve(ready);
  if (scriptLoad) return scriptLoad;
  const attempt = new Promise<RazorpayConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    const done = (ok: boolean) => {
      window.clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      const ctor = ok ? razorpayGlobal() : null;
      if (ctor) {
        resolve(ctor);
        return;
      }
      script.remove();
      if (scriptLoad === attempt) scriptLoad = null;
      reject(new Error("The payment window couldn't load."));
    };
    const timer = window.setTimeout(() => done(false), SCRIPT_TIMEOUT_MS);
    script.onload = () => done(true);
    script.onerror = () => done(false);
    document.head.appendChild(script);
  });
  scriptLoad = attempt;
  return attempt;
}

export type CheckoutPhase =
  | "idle"
  | "starting"
  | "open"
  | "verifying"
  | "confirming"
  | "paid"
  | "closed"
  | "unconfirmed"
  | "failed";

export type CheckoutState = {
  phase: CheckoutPhase;
  /** The product being bought (or last bought). */
  productId: string | null;
  /** What to tell the person now. */
  message: string | null;
};

/** The card being bought: what the page shows for it. The ledger's order has to match it. */
export type CheckoutOffer = { id: string; pricePaise: number; credits: number; currency: string };

export type CheckoutPrefill = {
  /** Fill Razorpay's email field with the signed-in email. Only when this page already shows it. */
  email?: boolean;
  /** Same for the name. */
  name?: boolean;
};

const IDLE: CheckoutState = { phase: "idle", productId: null, message: null };

export const CLOSED_MESSAGE = "Payment window closed. If you didn't finish paying, nothing was charged.";
export const PRICES_CHANGED_MESSAGE = "Prices have changed since this page loaded. Reload the page to see them. Nothing was charged.";

function paidMessage(outcome: Extract<OrderOutcome, { status: "paid" }>, order: CheckoutOrder | null): string {
  const credits = outcome.credits || order?.credits || 0;
  const plan = outcome.plan;
  if (plan && order?.productId.startsWith("plan-")) {
    return `Payment received. ${creditWord(credits)} added; your pass runs until ${dayText(plan.expiresAt)}.`;
  }
  return `Payment received. ${creditWord(credits)} added.`;
}

/** Errors after which the order is worth checking: the payment may well have gone through. */
function checkOrderAfter(err: unknown): boolean {
  if (!(err instanceof LedgerBrowserError)) return true;
  return !["PAYMENT_NOT_GRANTED", "PAYMENT_MISMATCH", "PAYMENT_NOT_CAPTURED", "ORDER_NOT_FOUND", "ACCOUNT_FROZEN"].includes(err.code);
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

export function useCheckout() {
  const { user } = useAuthSession();
  const { refresh } = useCredits();
  const [state, setState] = useState<CheckoutState>(IDLE);
  const busy = useRef(false);
  const order = useRef<CheckoutOrder | null>(null);
  const settled = useRef(false);
  /** A payment was tried in the window (Razorpay reported a failed one). */
  const attempted = useRef(false);
  const stopPolling = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const userRef = useRef(user);
  userRef.current = user;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopPolling.current?.abort();
    };
  }, []);

  const set = useCallback((next: CheckoutState) => {
    if (mounted.current) setState(next);
  }, []);

  const finish = useCallback(
    (outcome: Extract<OrderOutcome, { status: "paid" }>) => {
      settled.current = true;
      busy.current = false;
      set({ phase: "paid", productId: order.current?.productId ?? null, message: paidMessage(outcome, order.current) });
      void refresh();
    },
    [refresh, set],
  );

  /** Asks the ledger about the order for about a minute, after a payment was tried. Shows "Confirming…" meanwhile. */
  const confirm = useCallback(
    async (orderId: string) => {
      stopPolling.current?.abort();
      const stop = new AbortController();
      stopPolling.current = stop;
      const productId = order.current?.productId ?? null;
      set({ phase: "confirming", productId, message: "Confirming your payment…" });
      for (const delay of POLL_DELAYS_MS) {
        await wait(delay);
        if (stop.signal.aborted || settled.current) return;
        try {
          const outcome = await ledgerBrowser.order(orderId, { signal: stop.signal });
          if (stop.signal.aborted || settled.current) return;
          if (outcome.status === "paid") {
            finish(outcome);
            return;
          }
          if (outcome.status === "failed") {
            settled.current = true;
            busy.current = false;
            set({ phase: "failed", productId, message: "The payment didn't go through, so nothing was charged. Try again." });
            return;
          }
        } catch (err) {
          if (stop.signal.aborted) return;
          if (err instanceof LedgerBrowserError && (err.code === "ORDER_NOT_FOUND" || err.code === "AUTH_REQUIRED")) {
            busy.current = false;
            set({ phase: "failed", productId, message: err.message });
            return;
          }
          // Anything else (offline, busy, rate limited): keep checking until the minute is up.
        }
      }
      if (stop.signal.aborted || settled.current) return;
      busy.current = false;
      set({
        phase: "unconfirmed",
        productId,
        message:
          "No payment has come through for this order yet. If money left your account, the credits are added by themselves as soon as Razorpay confirms it, usually within a few minutes.",
      });
      void refresh();
    },
    [finish, refresh, set],
  );

  /** The window was closed with no payment tried: say so now, keep the buttons on, and check twice in the background. */
  const closedQuietly = useCallback(
    async (orderId: string) => {
      stopPolling.current?.abort();
      const stop = new AbortController();
      stopPolling.current = stop;
      busy.current = false;
      set({ phase: "closed", productId: order.current?.productId ?? null, message: CLOSED_MESSAGE });
      for (const delay of QUIET_DELAYS_MS) {
        await wait(delay);
        if (stop.signal.aborted || settled.current || order.current?.orderId !== orderId) return;
        try {
          const outcome = await ledgerBrowser.order(orderId, { signal: stop.signal });
          if (stop.signal.aborted || settled.current || order.current?.orderId !== orderId) return;
          if (outcome.status === "paid") {
            finish(outcome);
            return;
          }
          if (outcome.status === "failed") return;
        } catch {
          if (stop.signal.aborted) return;
          // Quiet: the message on screen stays as it is.
        }
      }
    },
    [finish, set],
  );

  const verify = useCallback(
    async (response: RazorpayHandlerResponse) => {
      const current = order.current;
      if (!current || settled.current) return;
      attempted.current = true;
      set({ phase: "verifying", productId: current.productId, message: "Checking your payment…" });
      try {
        const outcome = await ledgerBrowser.verify({
          razorpay_order_id: response.razorpay_order_id ?? current.orderId,
          razorpay_payment_id: response.razorpay_payment_id ?? "",
          razorpay_signature: response.razorpay_signature ?? "",
        });
        if (outcome.status === "paid") {
          finish(outcome);
          return;
        }
        await confirm(current.orderId);
      } catch (err) {
        if (checkOrderAfter(err)) {
          await confirm(current.orderId);
          return;
        }
        settled.current = true;
        busy.current = false;
        set({
          phase: "failed",
          productId: current.productId,
          message: err instanceof LedgerBrowserError ? err.message : "The payment couldn't be checked. Try again.",
        });
      }
    },
    [confirm, finish, set],
  );

  /** Starts buying `offer`. Does nothing while another checkout is under way. */
  const start = useCallback(
    async (offer: CheckoutOffer, prefill: CheckoutPrefill = {}) => {
      if (busy.current) return;
      const productId = offer.id;
      busy.current = true;
      settled.current = false;
      attempted.current = false;
      stopPolling.current?.abort();
      order.current = null;
      set({ phase: "starting", productId, message: "Starting checkout…" });

      // The payment window first: a script that can't load (an extension, a network block) makes no order.
      let Razorpay: RazorpayConstructor;
      try {
        Razorpay = await loadRazorpay();
      } catch {
        busy.current = false;
        set({
          phase: "failed",
          productId,
          message: "The payment window couldn't load. Check your connection and try again. Nothing was charged.",
        });
        return;
      }

      let created: CheckoutOrder;
      try {
        created = await ledgerBrowser.checkout(productId);
      } catch (err) {
        busy.current = false;
        set({
          phase: "failed",
          productId,
          message: err instanceof LedgerBrowserError ? err.message : "Checkout couldn't start. Try again.",
        });
        return;
      }
      // The window shows what the ledger charges: it opens only when that is what this card says.
      if (!orderMatchesOffer(created, offer)) {
        busy.current = false;
        set({ phase: "failed", productId, message: PRICES_CHANGED_MESSAGE });
        return;
      }
      order.current = created;

      // Only what the signed-in person already sees on this page, and only from their own account.
      const who = userRef.current;
      const fill: Record<string, string> = {};
      if (prefill.email && who?.email) fill.email = who.email;
      if (prefill.name && who?.fullName) fill.name = who.fullName;

      const options: Record<string, unknown> = {
        key: created.keyId,
        order_id: created.orderId,
        amount: created.amount,
        currency: created.currency,
        name: "frebies",
        image: "https://frebies.in/icon-512.png",
        description: created.productName,
        theme: { color: THEME_COLOR },
        ...(Object.keys(fill).length > 0 ? { prefill: fill } : {}),
        handler: (response: RazorpayHandlerResponse) => {
          void verify(response ?? {});
        },
        modal: {
          escape: true,
          ondismiss: () => {
            if (settled.current || order.current?.orderId !== created.orderId) return;
            // A payment that was tried may still go through (a UPI app, a bank page): wait on the ledger for it.
            // With none tried, nothing was charged; the order is only checked quietly.
            if (attempted.current) void confirm(created.orderId);
            else void closedQuietly(created.orderId);
          },
        },
      };

      try {
        const checkout = new Razorpay(options);
        checkout.on?.("payment.failed", () => {
          attempted.current = true;
          // Razorpay shows the reason in its own window and lets the person try another way.
          set({
            phase: "open",
            productId,
            message: "That payment didn't go through. Try again in the Razorpay window, or close it.",
          });
        });
        set({ phase: "open", productId, message: "Finish the payment in the Razorpay window." });
        checkout.open();
      } catch {
        busy.current = false;
        set({ phase: "failed", productId, message: "The payment window couldn't open. Try again. Nothing was charged." });
      }
    },
    [closedQuietly, confirm, set, verify],
  );

  /** Stops checking on an order and clears the message. */
  const reset = useCallback(() => {
    stopPolling.current?.abort();
    if (state.phase === "starting" || state.phase === "open" || state.phase === "verifying") return;
    busy.current = false;
    set(IDLE);
  }, [set, state.phase]);

  return { state, start, reset };
}
