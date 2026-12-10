/**
 * The browser's client for the credit ledger (the frebies-ledger Worker; see ledger/src/routes/browser.ts).
 *
 *   GET  /v1/catalog                public: packs, passes, prices, paymentsMode
 *   GET  /v1/me                     the account: balances, daily credits, pass, paymentsMode
 *   GET  /v1/history?cursor=        the journal, newest first, 50 a page
 *   POST /v1/checkout               { productId } -> a Razorpay order
 *   POST /v1/checkout/verify        Razorpay's handler response -> paid, or 202 pending
 *   GET  /v1/orders/:orderId        an order's status
 *
 * Every call but the catalog carries the signed-in user's Clerk session token, taken the same way as for
 * the media worker (lib/worker/client.ts). With nobody signed in nothing is sent: the call fails at once
 * with 401 AUTH_REQUIRED. Each request has a timeout, replies are read as text and parsed defensively, and
 * every field the site uses is checked before it is used. A GET is sent once more after a network error or
 * a 502/504; a POST is never sent twice by this client.
 *
 * Nothing here grants anything: credits only ever change on the ledger.
 */
import type { PriceLine } from "@/lib/billing/prices";
import { getClerkSessionToken } from "@/lib/worker/client";

export const LEDGER_URL = (process.env.NEXT_PUBLIC_LEDGER_URL || "https://ledger.frebies.in").replace(/\/+$/, "");

/** What a request that got no answer says. */
export const NETWORK_MESSAGE = "The credit service isn't answering right now. Your credits are safe; try again in a minute.";

const GET_TIMEOUT_MS = 10_000;
const POST_TIMEOUT_MS = 20_000;
const GET_RETRY_DELAY_MS = 800;
/** Replies are small JSON objects; anything bigger is not from the ledger. */
const MAX_REPLY_CHARS = 512 * 1024;

export type PaymentsMode = "off" | "test" | "live";

export type DailyStatus = "pending" | "eligible" | "unverified" | "disposable" | "identity_reused" | "ip_limit" | "blocked";

export interface LedgerBalance {
  /** daily + plan + topup: what can be spent right now. */
  total: number;
  daily: number;
  plan: number;
  topup: number;
  /** Reserved by runs still going (not part of total). */
  held: number;
}

export interface LedgerPlan {
  id: string | null;
  name: string | null;
  /** When the pass ends, ms since epoch. */
  expiresAt: number;
}

export interface LedgerMe {
  userId: string;
  status: "active" | "frozen";
  balance: LedgerBalance;
  daily: {
    eligible: boolean;
    status: DailyStatus | (string & {});
    perDay: number;
    /** The next 00:00 India time, ms since epoch. */
    resetAt: number;
  };
  plan: LedgerPlan | null;
  paymentsMode: PaymentsMode;
  /** This user can start a checkout right now (mode, keys, account not on hold). */
  checkoutAvailable: boolean;
  catalogVersion: number;
  priceVersion: number;
  admin: boolean;
}

export interface CatalogProduct {
  id: string;
  name: string;
  credits: number;
  pricePaise: number;
  /** "₹149" */
  price: string;
  currency: string;
  /** Passes only. */
  days?: number;
}

export interface LedgerCatalog {
  catalogVersion: number;
  priceVersion: number;
  currency: string;
  dailyFreeCredits: number;
  topups: CatalogProduct[];
  plans: CatalogProduct[];
  prices: PriceLine[];
  paymentsMode: PaymentsMode;
}

export type HistoryKind =
  | "daily"
  | "topup"
  | "plan"
  | "hold"
  | "capture"
  | "release"
  | "expire"
  | "refund"
  | "reversal"
  | "adjust"
  | "bonus"
  | (string & {});

export interface HistoryItem {
  /** ms since epoch */
  at: number;
  kind: HistoryKind;
  /** What the spendable balance moved by (credits in reserve are not counted). */
  change: number;
  /** Credits that ran out with this entry (yesterday's daily credits, an ended pass). */
  expired: number;
  tool?: string;
  cost?: number;
  granted?: number;
  productName?: string | null;
  reason?: string;
}

export interface HistoryPage {
  items: HistoryItem[];
  nextCursor: string | null;
}

export interface CheckoutOrder {
  /** Razorpay's order id (order_...). */
  orderId: string;
  keyId: string;
  amount: number;
  currency: string;
  productId: string;
  productName: string;
  credits: number;
  mode: "test" | "live";
}

export type OrderOutcome =
  | { status: "paid"; orderId: string; productId: string | null; credits: number; balance: LedgerBalance | null; plan: LedgerPlan | null }
  | { status: "pending"; orderId: string; message: string | null }
  | { status: "failed"; orderId: string };

export type LedgerErrorCode =
  | "AUTH_REQUIRED"
  | "INSUFFICIENT_CREDITS"
  | "ACCOUNT_FROZEN"
  | "ADMIN_2FA_REQUIRED"
  | "RATE_LIMITED"
  | "PAYMENTS_OFF"
  | "CHECKOUT_BUSY"
  | "PAYMENTS_MISCONFIGURED"
  | "PAYMENT_PROVIDER_ERROR"
  | "LEDGER_UNAVAILABLE"
  | "NETWORK"
  | "TIMEOUT"
  | "ABORTED"
  | "BAD_REPLY"
  | "INTERNAL"
  | (string & {});

/** Every failure of this client. `message` is fit to show; `status` is null when no answer arrived. */
export class LedgerBrowserError extends Error {
  readonly status: number | null;
  readonly code: LedgerErrorCode;
  /** 429: how long to wait. */
  readonly retryAfterSec?: number;
  /** 5xx: quote this when asking for help. */
  readonly errorId?: string;

  constructor(info: { status: number | null; code: LedgerErrorCode; message: string; retryAfterSec?: number; errorId?: string }) {
    super(info.message);
    this.name = "LedgerBrowserError";
    this.status = info.status;
    this.code = info.code;
    this.retryAfterSec = info.retryAfterSec;
    this.errorId = info.errorId;
  }
}

export function isLedgerError(err: unknown): err is LedgerBrowserError {
  return err instanceof LedgerBrowserError;
}

/* ---------------------------------------------------------------------------------------------------------
 * Reading replies
 * ------------------------------------------------------------------------------------------------------- */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function badReply(what: string): LedgerBrowserError {
  return new LedgerBrowserError({
    status: 502,
    code: "BAD_REPLY",
    message: `The credit service sent an unexpected reply (${what}). Try again in a moment.`,
  });
}

function count(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) throw badReply(what);
  return value;
}

function optCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) ? value : undefined;
}

/** The latest time a JavaScript Date can hold (ms since epoch). */
const MAX_TIME_MS = 8.64e15;

/** A moment in ms since epoch that a Date can show: a whole number above 0 and at most 8.64e15. */
export function isTimeMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_TIME_MS;
}

/** A required time field; anything a Date can't hold is a bad reply, not a crash later when it is shown. */
function time(value: unknown, what: string): number {
  if (!isTimeMs(value)) throw badReply(what);
  return value;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string" || !value) throw badReply(what);
  return value;
}

function optStr(value: unknown, max = 200): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

function mode(value: unknown): PaymentsMode {
  return value === "test" || value === "live" ? value : "off";
}

function parseBalance(value: unknown): LedgerBalance {
  if (!isRecord(value)) throw badReply("balance");
  const daily = count(value.daily, "balance.daily");
  const plan = count(value.plan, "balance.plan");
  const topup = count(value.topup, "balance.topup");
  const held = count(value.held, "balance.held");
  const total = count(value.total, "balance.total");
  return { total, daily, plan, topup, held };
}

function parsePlan(value: unknown): LedgerPlan | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) throw badReply("plan");
  return {
    id: optStr(value.id, 60) ?? null,
    name: optStr(value.name, 80) ?? null,
    expiresAt: time(value.expiresAt, "plan.expiresAt"),
  };
}

function parseMe(data: unknown): LedgerMe {
  if (!isRecord(data)) throw badReply("account");
  const daily = isRecord(data.daily) ? data.daily : null;
  if (!daily) throw badReply("daily");
  return {
    userId: str(data.userId, "userId"),
    status: data.status === "frozen" ? "frozen" : "active",
    balance: parseBalance(data.balance),
    daily: {
      eligible: daily.eligible === true,
      status: optStr(daily.status, 40) ?? "pending",
      perDay: count(daily.perDay, "daily.perDay"),
      resetAt: time(daily.resetAt, "daily.resetAt"),
    },
    plan: parsePlan(data.plan),
    paymentsMode: mode(data.paymentsMode),
    checkoutAvailable: data.checkoutAvailable === true,
    catalogVersion: optCount(data.catalogVersion) ?? 0,
    priceVersion: optCount(data.priceVersion) ?? 0,
    admin: data.admin === true,
  };
}

function parseProduct(value: unknown, withDays: boolean): CatalogProduct {
  if (!isRecord(value)) throw badReply("product");
  return {
    id: str(value.id, "product.id"),
    name: str(value.name, "product.name"),
    credits: count(value.credits, "product.credits"),
    pricePaise: count(value.pricePaise, "product.pricePaise"),
    price: str(value.price, "product.price"),
    currency: str(value.currency, "product.currency"),
    ...(withDays ? { days: count(value.days, "product.days") } : {}),
  };
}

function parseCatalog(data: unknown): LedgerCatalog {
  if (!isRecord(data) || !Array.isArray(data.topups) || !Array.isArray(data.plans)) throw badReply("catalog");
  const prices = Array.isArray(data.prices)
    ? data.prices.filter(
        (line): line is PriceLine =>
          isRecord(line) && typeof line.tool === "string" && typeof line.name === "string" && typeof line.summary === "string",
      )
    : [];
  return {
    catalogVersion: count(data.catalogVersion, "catalogVersion"),
    priceVersion: count(data.priceVersion, "priceVersion"),
    currency: str(data.currency, "currency"),
    dailyFreeCredits: count(data.dailyFreeCredits, "dailyFreeCredits"),
    topups: data.topups.map((p) => parseProduct(p, false)),
    plans: data.plans.map((p) => parseProduct(p, true)),
    prices,
    paymentsMode: mode(data.paymentsMode),
  };
}

function parseHistory(data: unknown): HistoryPage {
  if (!isRecord(data) || !Array.isArray(data.items)) throw badReply("history");
  const items: HistoryItem[] = [];
  for (const raw of data.items) {
    if (!isRecord(raw)) continue;
    const at = isTimeMs(raw.at) ? raw.at : undefined;
    const change = optCount(raw.change);
    const kind = optStr(raw.kind, 20);
    // An entry without a time a Date can show (or without a change or kind) is left out, not shown broken.
    if (at === undefined || change === undefined || !kind) continue;
    items.push({
      at,
      kind,
      change,
      expired: optCount(raw.expired) ?? 0,
      tool: optStr(raw.tool, 40),
      cost: optCount(raw.cost),
      granted: optCount(raw.granted),
      productName: optStr(raw.productName, 80) ?? null,
      reason: optStr(raw.reason, 40),
    });
  }
  const next = data.nextCursor;
  // The ledger seals its cursors (base64url, up to 120 characters, ledger/src/routes/browser.ts decodeCursor).
  return { items, nextCursor: typeof next === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(next) ? next : null };
}

const ORDER_ID_RE = /^order_[A-Za-z0-9]{1,40}$/;

function parseCheckout(data: unknown): CheckoutOrder {
  if (!isRecord(data)) throw badReply("order");
  const orderId = str(data.orderId, "orderId");
  if (!ORDER_ID_RE.test(orderId)) throw badReply("orderId");
  const keyId = str(data.keyId, "keyId");
  if (!/^rzp_(test|live)_[A-Za-z0-9]{1,40}$/.test(keyId)) throw badReply("keyId");
  return {
    orderId,
    keyId,
    amount: count(data.amount, "amount"),
    currency: str(data.currency, "currency"),
    productId: str(data.productId, "productId"),
    productName: optStr(data.productName, 80) ?? "frebies credits",
    credits: count(data.credits, "credits"),
    mode: data.mode === "live" ? "live" : "test",
  };
}

function parseOutcome(data: unknown, orderId: string): OrderOutcome {
  if (!isRecord(data)) throw badReply("order status");
  const status = optStr(data.status, 20) ?? "pending";
  if (status === "paid") {
    return {
      status: "paid",
      orderId,
      productId: optStr(data.productId, 60) ?? null,
      credits: optCount(data.credits) ?? 0,
      balance: isRecord(data.balance) ? parseBalance(data.balance) : null,
      plan: parsePlan(data.plan),
    };
  }
  if (status === "failed") return { status: "failed", orderId };
  // "pending", "created" and anything this page doesn't know yet: not settled, keep asking.
  return { status: "pending", orderId, message: optStr(data.message, 200) ?? null };
}

/* ---------------------------------------------------------------------------------------------------------
 * Errors
 * ------------------------------------------------------------------------------------------------------- */

function waitText(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return "a moment";
  if (seconds < 60) {
    const s = Math.max(1, Math.ceil(seconds));
    return `${s} ${s === 1 ? "second" : "seconds"}`;
  }
  const m = Math.ceil(seconds / 60);
  return `${m} ${m === 1 ? "minute" : "minutes"}`;
}

function retryAfterSeconds(body: Json, header: string | null): number | undefined {
  const fromBody = body.retryAfterSec;
  if (typeof fromBody === "number" && Number.isFinite(fromBody) && fromBody >= 0) return fromBody;
  // Retry-After is only readable cross-origin when the ledger exposes it; the body carries it anyway.
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : undefined;
}

/** The plain message for each refusal the ledger can send. */
function errorFor(status: number, body: Json, retryHeader: string | null): LedgerBrowserError {
  const code = optStr(body.code, 40) ?? "";
  const server = optStr(body.error, 240);
  const errorId = optStr(body.errorId, 24);
  const make = (c: LedgerErrorCode, message: string, extra: { retryAfterSec?: number } = {}) =>
    new LedgerBrowserError({ status, code: c, message, errorId, ...extra });

  if (status === 401) return make("AUTH_REQUIRED", "Your sign-in has run out. Sign in again to see your credits.");
  if (status === 402) return make("INSUFFICIENT_CREDITS", "Not enough credits for that.");
  if (status === 403) {
    if (code === "ACCOUNT_FROZEN") {
      return make("ACCOUNT_FROZEN", "This account is on hold, so credits can't be bought or used right now. Contact support to sort it out.");
    }
    if (code === "ADMIN_2FA_REQUIRED") {
      return make("ADMIN_2FA_REQUIRED", "Confirm your second sign-in step in your account settings, then try again.");
    }
    return make(code || "FORBIDDEN", server ?? "That isn't allowed from here.");
  }
  if (status === 429) {
    const retryAfterSec = retryAfterSeconds(body, retryHeader);
    return make("RATE_LIMITED", `Too many requests. Try again in ${waitText(retryAfterSec)}.`, { retryAfterSec });
  }
  // Not every account gets daily credits, so this says nothing about them.
  if (status === 503 && code === "PAYMENTS_OFF") return make("PAYMENTS_OFF", "Payments aren't open yet. They open soon.");
  if (status === 503 && code === "CHECKOUT_BUSY") return make("CHECKOUT_BUSY", "Checkout is busy right now. Try again in a little while.");
  if (status === 503 && code === "PAYMENTS_MISCONFIGURED") return make(code, "Payments aren't available right now. Try again later.");
  if (status === 502 && code === "PAYMENT_PROVIDER_ERROR") return make(code, "The payment couldn't be started. Try again.");
  if (status >= 500) {
    const id = errorId ? ` (Error id: ${errorId})` : "";
    if (code === "LEDGER_UNAVAILABLE" || status === 503) {
      return make(code || "LEDGER_UNAVAILABLE", `The credit service is busy. Try again shortly.${id}`);
    }
    return make(code || "INTERNAL", `Something went wrong on our side. Try again.${id}`);
  }
  switch (code) {
    case "BAD_SIGNATURE":
      return make(code, "We couldn't confirm this payment here. If it went through, your credits arrive by themselves within a few minutes.");
    case "PAYMENT_NOT_FOUND":
      return make(code, "Razorpay hasn't reported this payment yet. If you paid, your credits arrive by themselves within a few minutes.");
    case "PAYMENT_MISMATCH":
      return make(code, "This payment doesn't belong to this order. If money left your account, contact support.");
    case "PAYMENT_NOT_CAPTURED":
      return make(code, "The payment didn't go through, so no credits were added. No money was taken for it.");
    case "PAYMENT_NOT_GRANTED":
      return make(code, "This payment didn't match the order, so it will be refunded. No credits were added.");
    case "ORDER_NOT_FOUND":
      return make(code, "We couldn't find that order.");
    case "UNKNOWN_PRODUCT":
      return make(code, "That pack isn't on sale any more. Reload the page.");
    case "BAD_CURSOR":
      return make(code, "Couldn't load more history. Reload the page.");
    default:
      return make(code || "BAD_REQUEST", server ?? "That didn't work. Try again.");
  }
}

/* ---------------------------------------------------------------------------------------------------------
 * Sending
 * ------------------------------------------------------------------------------------------------------- */

type Send = {
  method: "GET" | "POST";
  path: string;
  body?: Json;
  /** Public routes go without a token. */
  auth?: boolean;
  signal?: AbortSignal;
};

type Deps = {
  fetch: typeof fetch;
  token: () => Promise<string | null>;
  baseUrl: string;
};

const defaultDeps: Deps = {
  fetch: (input, init) => fetch(input, init),
  token: async () => (await getClerkSessionToken())?.token ?? null,
  baseUrl: LEDGER_URL,
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

async function sendOnce(deps: Deps, req: Send, token: string | null): Promise<unknown> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, req.method === "GET" ? GET_TIMEOUT_MS : POST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (req.signal?.aborted) controller.abort();
  req.signal?.addEventListener("abort", onAbort, { once: true });

  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (req.body) headers["Content-Type"] = "application/json";

  try {
    if (req.signal?.aborted) throw new LedgerBrowserError({ status: null, code: "ABORTED", message: "Stopped." });
    let res: Response;
    try {
      res = await deps.fetch(`${deps.baseUrl}${req.path}`, {
        method: req.method,
        headers,
        body: req.body ? JSON.stringify(req.body) : undefined,
        mode: "cors",
        credentials: "omit",
        cache: req.auth === false ? "default" : "no-store",
        signal: controller.signal,
      });
    } catch {
      if (req.signal?.aborted) throw new LedgerBrowserError({ status: null, code: "ABORTED", message: "Stopped." });
      if (timedOut) {
        throw new LedgerBrowserError({ status: null, code: "TIMEOUT", message: "The credit service took too long to answer. Try again." });
      }
      // No answer at all: most often the credit service, not the person's connection.
      throw new LedgerBrowserError({
        status: null,
        code: "NETWORK",
        message: NETWORK_MESSAGE,
      });
    }

    let raw = "";
    try {
      raw = await res.text();
    } catch {
      if (req.signal?.aborted) throw new LedgerBrowserError({ status: null, code: "ABORTED", message: "Stopped." });
      throw new LedgerBrowserError({ status: null, code: timedOut ? "TIMEOUT" : "NETWORK", message: "The reply from the credit service was cut off. Try again." });
    }
    if (raw.length > MAX_REPLY_CHARS) throw badReply("too large");
    let body: unknown = null;
    if (raw.trim()) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
    }
    if (!res.ok) throw errorFor(res.status, isRecord(body) ? body : {}, res.headers.get("retry-after"));
    if (body === null) throw badReply("not JSON");
    // A 202 from verify is a "pending" answer, not a failure.
    return body;
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onAbort);
  }
}

async function send(deps: Deps, req: Send): Promise<unknown> {
  let token: string | null = null;
  if (req.auth !== false) {
    token = await deps.token().catch(() => null);
    // Nobody signed in (or the sign-in can't be proven): the ledger is not called at all.
    if (!token) throw new LedgerBrowserError({ status: 401, code: "AUTH_REQUIRED", message: "Sign in to see your credits." });
  }
  try {
    return await sendOnce(deps, req, token);
  } catch (err) {
    const retryable =
      req.method === "GET" &&
      err instanceof LedgerBrowserError &&
      (err.code === "NETWORK" || err.status === 502 || err.status === 504) &&
      !req.signal?.aborted;
    if (!retryable) throw err;
    await sleep(GET_RETRY_DELAY_MS, req.signal);
    if (req.signal?.aborted) throw new LedgerBrowserError({ status: null, code: "ABORTED", message: "Stopped." });
    return sendOnce(deps, req, token);
  }
}

/* ---------------------------------------------------------------------------------------------------------
 * The calls
 * ------------------------------------------------------------------------------------------------------- */

export interface LedgerBrowserClient {
  catalog(opts?: { signal?: AbortSignal }): Promise<LedgerCatalog>;
  me(opts?: { signal?: AbortSignal }): Promise<LedgerMe>;
  history(cursor?: string | null, opts?: { signal?: AbortSignal }): Promise<HistoryPage>;
  checkout(productId: string, opts?: { signal?: AbortSignal }): Promise<CheckoutOrder>;
  verify(
    response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
    opts?: { signal?: AbortSignal },
  ): Promise<OrderOutcome>;
  order(orderId: string, opts?: { signal?: AbortSignal }): Promise<OrderOutcome>;
}

/** A client with its own fetch, token source or base URL (tests). The site uses `ledgerBrowser`. */
export function createLedgerBrowserClient(overrides: Partial<Deps> = {}): LedgerBrowserClient {
  const deps: Deps = { ...defaultDeps, ...overrides, baseUrl: (overrides.baseUrl ?? defaultDeps.baseUrl).replace(/\/+$/, "") };
  return {
    async catalog(opts = {}) {
      return parseCatalog(await send(deps, { method: "GET", path: "/v1/catalog", auth: false, signal: opts.signal }));
    },
    async me(opts = {}) {
      return parseMe(await send(deps, { method: "GET", path: "/v1/me", signal: opts.signal }));
    },
    async history(cursor, opts = {}) {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      return parseHistory(await send(deps, { method: "GET", path: `/v1/history${query}`, signal: opts.signal }));
    },
    async checkout(productId, opts = {}) {
      return parseCheckout(await send(deps, { method: "POST", path: "/v1/checkout", body: { productId }, signal: opts.signal }));
    },
    async verify(response, opts = {}) {
      const orderId = response.razorpay_order_id;
      const body = {
        razorpay_order_id: String(response.razorpay_order_id ?? ""),
        razorpay_payment_id: String(response.razorpay_payment_id ?? ""),
        razorpay_signature: String(response.razorpay_signature ?? ""),
      };
      return parseOutcome(await send(deps, { method: "POST", path: "/v1/checkout/verify", body, signal: opts.signal }), orderId);
    },
    async order(orderId, opts = {}) {
      if (!ORDER_ID_RE.test(orderId)) {
        throw new LedgerBrowserError({ status: 400, code: "BAD_ORDER_ID", message: "We couldn't find that order." });
      }
      const path = `/v1/orders/${encodeURIComponent(orderId)}`;
      return parseOutcome(await send(deps, { method: "GET", path, signal: opts.signal }), orderId);
    },
  };
}

export const ledgerBrowser: LedgerBrowserClient = createLedgerBrowserClient();
