/** Browser endpoints (Clerk session token): balance, history, catalog, checkout and order status. */
import {
  CATALOG_VERSION,
  CURRENCY,
  DAILY_FREE_CREDITS,
  MONTHLY_PLANS,
  TOPUP_PACKS,
  findProduct,
  formatInr,
  nextDailyResetAt,
  type Product,
} from "../../../lib/billing/catalog";
import { PRICE_TABLE, PRICE_VERSION } from "../../../lib/billing/prices";
import type { Ctx } from "../context";
import { hmacHex, openText, randomHex, sealText } from "../crypto";
import { loadAccountForMe } from "../eligibility";
import { hmacSecrets, razorpayKeys, strongSecret, type Config, type Env } from "../env";
import { ipKeys } from "../identity";
import { ApiError, JSON_LIMIT, badRequest, conflict, forbidden, isRecord, json, notFound, parseJsonObject, readBody, tooMany, unavailable } from "../http";
import { effectiveBalance, type AccountRow, type EntryRow } from "../ledger";
import { grantCaptured, reconcileOrder } from "../payments";
import { RazorpayError, createRazorpayOrder, fetchRazorpayPayment, verifyPaymentSignature } from "../razorpay";

const ORDER_ID_RE = /^order_[A-Za-z0-9]{1,40}$/;
const PAYMENT_ID_RE = /^pay_[A-Za-z0-9]{1,40}$/;
const SIGNATURE_RE = /^[0-9a-f]{64}$/;
const HISTORY_PAGE = 50;
export const ORDERS_PER_HOUR = 10;
export const ORDERS_PER_DAY = 30;
const FIRST_RECONCILE_MS = 10 * 60_000;
/**
 * Order-status polls ask Razorpay at most this often per order and per user, and only within
 * ORDER_POLL_WINDOW_MS of the order being made or of a verified payment of it reaching checkout/verify.
 */
export const ORDER_POLL_INTERVAL_MS = 10_000;
export const ORDER_POLL_WINDOW_MS = 15 * 60_000;
/** A new checkout of the same product this soon after an unpaid one offers that order again. */
export const OPEN_ORDER_REUSE_MS = 15 * 60_000;
/** Networks share the per-IP checkout cap times this: IPv4 /24 and IPv6 /48 four times, IPv6 /56 twice. */
const NET_CAP_FACTOR_V4 = 4;
const NET_CAP_FACTOR_V6 = 2;
const WIDE_CAP_FACTOR = 4;

function userOf(ctx: Ctx): string {
  if (!ctx.userId) throw new Error("route needs a signed-in user");
  return ctx.userId;
}

function planJson(a: AccountRow | null, now: number) {
  if (!a || a.plan_expires_at === null || a.plan_expires_at <= now) return null;
  const product = findProduct(a.plan_id);
  return { id: a.plan_id, name: product?.name ?? null, expiresAt: a.plan_expires_at };
}

/** Whether this user can start a checkout right now (mode, admin-only test mode, keys of the right kind). */
export function checkoutAvailable(env: Env, cfg: Config, userId: string, account: AccountRow | null): boolean {
  if (account?.status === "frozen") return false;
  const keys = razorpayKeys(env);
  if (!keys || keys.mode !== cfg.paymentsMode) return false;
  return cfg.paymentsMode === "live" || (cfg.paymentsMode === "test" && cfg.adminUserIds.has(userId));
}

export async function getMe(ctx: Ctx): Promise<Response> {
  const userId = userOf(ctx);
  const account = await loadAccountForMe({ ledger: ctx.ledger, env: ctx.env, cfg: ctx.cfg, deps: ctx.deps, userId, ip: ctx.ip, now: ctx.now });
  const isAdmin = ctx.cfg.adminUserIds.has(userId);
  return json(200, {
    userId,
    status: account.status,
    balance: effectiveBalance(account, ctx.now),
    daily: {
      eligible: account.eligibility === "eligible",
      status: account.eligibility,
      perDay: DAILY_FREE_CREDITS,
      resetAt: nextDailyResetAt(ctx.now),
    },
    plan: planJson(account, ctx.now),
    paymentsMode: ctx.cfg.paymentsMode,
    checkoutAvailable: checkoutAvailable(ctx.env, ctx.cfg, userId, account),
    catalogVersion: CATALOG_VERSION,
    priceVersion: PRICE_VERSION,
    ...(isAdmin ? { admin: true } : {}),
  });
}

const CURSOR_PURPOSE = "history-cursor-v1";
/** Used only when the Worker has neither IDENTITY_PEPPER nor an HMAC secret: cursors then work within one isolate. */
let isolateCursorSecret: string | null = null;

/** The secret history cursors are sealed with (they hold a journal row id, which must not be readable). */
function cursorSecret(env: Env): string {
  return strongSecret(env.IDENTITY_PEPPER) ?? hmacSecrets(env)[0] ?? (isolateCursorSecret ??= randomHex(32));
}

/**
 * An opaque "load more" cursor: the last row's journal id, sealed (AES-GCM) for this user, so it tells nobody
 * how many entries the whole site makes and only opens for the user it was made for.
 */
async function encodeCursor(env: Env, userId: string, id: number): Promise<string> {
  return sealText(cursorSecret(env), CURSOR_PURPOSE, `h${id}`, userId);
}

async function decodeCursor(env: Env, userId: string, cursor: string | null): Promise<number> {
  if (cursor === null || cursor === "") return Number.MAX_SAFE_INTEGER;
  const text = cursor.length <= 120 ? await openText(cursorSecret(env), CURSOR_PURPOSE, cursor, userId) : null;
  const m = text ? /^h(\d{1,15})$/.exec(text) : null;
  if (!m) throw badRequest("Bad cursor.", "BAD_CURSOR");
  return Number(m[1]);
}

function parseMeta(meta: string | null): Record<string, unknown> {
  if (!meta) return {};
  try {
    const v: unknown = JSON.parse(meta);
    return isRecord(v) ? v : {};
  } catch {
    return {};
  }
}

/** One history row as the site shows it: no entry ids, hold ids, payment ids or admin ids. */
function historyItem(e: EntryRow): Record<string, unknown> {
  const meta = parseMeta(e.meta);
  const item: Record<string, unknown> = {
    at: e.created_at,
    kind: e.kind,
    change: e.d_daily + e.d_plan + e.d_topup,
    buckets: { daily: e.d_daily, plan: e.d_plan, topup: e.d_topup },
    held: e.d_held,
    expired: e.forfeited,
  };
  if (e.tool) item.tool = e.tool;
  if (e.kind === "capture" && typeof meta.cost === "number") item.cost = meta.cost;
  if (e.kind === "daily" && typeof meta.granted === "number") item.granted = meta.granted;
  if ((e.kind === "topup" || e.kind === "plan") && e.ref) {
    item.product = e.ref;
    item.productName = findProduct(e.ref)?.name ?? null;
  }
  if (e.kind === "reversal" && typeof meta.reason === "string") item.reason = meta.reason;
  if (e.kind === "expire" && meta.reason === "plan_ended") item.reason = "plan_ended";
  if (e.kind === "adjust") item.reason = "support";
  return item;
}

export async function getHistory(ctx: Ctx): Promise<Response> {
  const userId = userOf(ctx);
  const before = await decodeCursor(ctx.env, userId, ctx.url.searchParams.get("cursor"));
  const rows = await ctx.ledger.history(userId, before, HISTORY_PAGE + 1);
  const page = rows.slice(0, HISTORY_PAGE);
  const last = page[page.length - 1];
  return json(200, {
    items: page.map(historyItem),
    nextCursor: rows.length > HISTORY_PAGE && last ? await encodeCursor(ctx.env, userId, last.id) : null,
  });
}

export function catalogBody(cfg: Config) {
  return {
    catalogVersion: CATALOG_VERSION,
    priceVersion: PRICE_VERSION,
    currency: CURRENCY,
    dailyFreeCredits: DAILY_FREE_CREDITS,
    dailyReset: "00:00 Asia/Kolkata (UTC+05:30)",
    topups: TOPUP_PACKS.map((p) => ({ id: p.id, name: p.name, credits: p.credits, pricePaise: p.pricePaise, price: formatInr(p.pricePaise), currency: p.currency })),
    plans: MONTHLY_PLANS.map((p) => ({
      id: p.id,
      name: p.name,
      credits: p.credits,
      days: p.days,
      pricePaise: p.pricePaise,
      price: formatInr(p.pricePaise),
      currency: p.currency,
    })),
    prices: PRICE_TABLE,
    paymentsMode: cfg.paymentsMode,
  };
}

export async function getCatalog(ctx: Ctx): Promise<Response> {
  return json(200, catalogBody(ctx.cfg), { "Cache-Control": "public, max-age=300" });
}

export async function postCheckout(ctx: Ctx): Promise<Response> {
  const userId = userOf(ctx);
  const { cfg, env, ledger, now, deps } = ctx;
  const body = parseJsonObject(await readBody(ctx.req, JSON_LIMIT));
  if (cfg.paymentsMode === "off") throw unavailable("Payments are not open yet.", "PAYMENTS_OFF");
  if (cfg.paymentsMode === "test" && !cfg.adminUserIds.has(userId)) throw unavailable("Payments are not open yet.", "PAYMENTS_OFF");
  const keys = razorpayKeys(env);
  if (!keys || keys.mode !== cfg.paymentsMode) {
    deps.log({ level: "error", event: "payments_misconfigured", mode: cfg.paymentsMode, keyMode: keys?.mode ?? null });
    throw unavailable("Payments are not available right now.", "PAYMENTS_MISCONFIGURED");
  }
  const product = findProduct(body.productId);
  if (!product) throw badRequest("Unknown product.", "UNKNOWN_PRODUCT");

  const account = await ledger.getAccount(userId);
  if (account?.status === "frozen") throw forbidden("This account is on hold. Contact support.", "ACCOUNT_FROZEN");

  // The same product asked for again soon after (a payment window closed, a second click): the unpaid order is
  // offered again, so it neither counts against the caps again nor makes another Razorpay order.
  const open = await ledger.openOrder(userId, product, keys.mode, CATALOG_VERSION, now - OPEN_ORDER_REUSE_MS);
  if (open?.order_id) return checkoutAnswer(open.order_id, keys, product);

  // Per-client checkout caps: the IP (IPv4 address or IPv6 /64), its network and its IPv6 /48. Addresses are stored
  // only as keyed hashes; without a pepper there is no address cap.
  const pepper = strongSecret(env.IDENTITY_PEPPER);
  const ip = ipKeys(ctx.ip);
  const ipHash = pepper && ctx.ip ? await hmacHex(pepper, `checkout:${ip.host}`) : null;
  const knownNet = Boolean(pepper && ctx.ip && ip.host !== "unknown");
  const netHash = knownNet ? await hmacHex(pepper!, `checkout-net:${ip.net}`) : null;
  const wideHash = knownNet && ip.wide ? await hmacHex(pepper!, `checkout-wide:${ip.wide}`) : null;
  const caps = {
    ipHash,
    netHash,
    wideHash,
    perUserHour: ORDERS_PER_HOUR,
    perUserDay: ORDERS_PER_DAY,
    perIpDay: cfg.checkoutsPerIpPerDay,
    perNetDay: cfg.checkoutsPerIpPerDay * (ip.v6 ? NET_CAP_FACTOR_V6 : NET_CAP_FACTOR_V4),
    perWideDay: cfg.checkoutsPerIpPerDay * WIDE_CAP_FACTOR,
    perDay: cfg.checkoutsPerDay,
  };

  const id = `ord_${randomHex(12)}`;
  const { created, checkoutsToday } = await ledger.createOrder(
    {
      id,
      user_id: userId,
      product_id: product.id,
      kind: product.kind,
      amount_paise: product.pricePaise,
      currency: product.currency,
      credits: product.credits,
      days: product.kind === "plan" ? product.days : null,
      mode: keys.mode,
      catalog_version: CATALOG_VERSION,
      created_at: now,
    },
    now + FIRST_RECONCILE_MS,
    caps,
  );
  if (!created) {
    const c = await ledger.checkoutCounts(userId, caps, now);
    if (c.allDay >= cfg.checkoutsPerDay && !c.paidBefore) {
      deps.log({ level: "error", event: "checkout_day_cap_reached", checkoutsToday: c.allDay });
      throw unavailable("Checkout is busy right now. Try again later.", "CHECKOUT_BUSY");
    }
    deps.log({ level: "info", event: "checkout_capped", userId, ...c });
    throw tooMany(c.userHour >= ORDERS_PER_HOUR ? 600 : 3600);
  }
  // Warns well before the site-wide cap starts turning new buyers away (once each, at half and at 80 %).
  if (checkoutsToday === Math.ceil(cfg.checkoutsPerDay * 0.5) || checkoutsToday === Math.ceil(cfg.checkoutsPerDay * 0.8)) {
    const near = checkoutsToday >= cfg.checkoutsPerDay * 0.8;
    deps.log({ level: near ? "error" : "warn", event: "checkout_day_cap_near", checkoutsToday, cap: cfg.checkoutsPerDay });
  }
  let razorpayOrderId: string;
  try {
    razorpayOrderId = await createRazorpayOrder(keys, deps.fetch, {
      amountPaise: product.pricePaise,
      currency: product.currency,
      receipt: id,
      notes: { user_id: userId, product_id: product.id },
    });
  } catch (err) {
    await ledger.failOrder(id);
    if (err instanceof RazorpayError) {
      deps.log({ level: "error", event: "razorpay_order_failed", order: id, status: err.status, message: err.message });
      throw new ApiError(502, "PAYMENT_PROVIDER_ERROR", "Could not start the payment. Try again.");
    }
    throw err;
  }
  await ledger.setOrderProviderId(id, razorpayOrderId);
  return checkoutAnswer(razorpayOrderId, keys, product);
}

/** The checkout answer the site opens Razorpay Checkout with (a new order, or a recent unpaid one again). */
function checkoutAnswer(razorpayOrderId: string, keys: { keyId: string; mode: "test" | "live" }, product: Product): Response {
  return json(200, {
    orderId: razorpayOrderId,
    keyId: keys.keyId,
    amount: product.pricePaise,
    currency: product.currency,
    productId: product.id,
    productName: product.kind === "plan" ? `${product.name} pass (${product.days} days)` : product.name,
    credits: product.credits,
    mode: keys.mode,
  });
}

async function paidResponse(ctx: Ctx, orderId: string, productId: string, credits: number): Promise<Response> {
  const account = await ctx.ledger.getAccount(userOf(ctx));
  return json(200, {
    status: "paid",
    orderId,
    productId,
    credits,
    balance: effectiveBalance(account, ctx.now),
    plan: planJson(account, ctx.now),
  });
}

export async function postCheckoutVerify(ctx: Ctx): Promise<Response> {
  const userId = userOf(ctx);
  const { env, ledger, now, deps } = ctx;
  const body = parseJsonObject(await readBody(ctx.req, JSON_LIMIT));
  const orderId = body.razorpay_order_id;
  const paymentId = body.razorpay_payment_id;
  const signature = typeof body.razorpay_signature === "string" ? body.razorpay_signature.trim().toLowerCase() : "";
  if (typeof orderId !== "string" || !ORDER_ID_RE.test(orderId)) throw badRequest("razorpay_order_id is malformed.", "BAD_FIELD", { field: "razorpay_order_id" });
  if (typeof paymentId !== "string" || !PAYMENT_ID_RE.test(paymentId)) throw badRequest("razorpay_payment_id is malformed.", "BAD_FIELD", { field: "razorpay_payment_id" });
  if (!SIGNATURE_RE.test(signature)) throw badRequest("razorpay_signature is malformed.", "BAD_FIELD", { field: "razorpay_signature" });

  const order = await ledger.orderByProviderId(orderId);
  if (!order || order.user_id !== userId) throw notFound("Order not found.", "ORDER_NOT_FOUND");
  const keys = razorpayKeys(env);
  if (!keys) throw unavailable("Payments are not available right now.", "PAYMENTS_MISCONFIGURED");
  if (!(await verifyPaymentSignature(keys.keySecret, orderId, paymentId, signature))) {
    deps.log({ level: "warn", event: "checkout_bad_signature", userId, order: order.id });
    throw badRequest("The payment could not be verified.", "BAD_SIGNATURE");
  }
  // A real payment of this order exists (Razorpay signed it): the order-status poll may ask Razorpay again for a while.
  if (order.status === "created") await ledger.markOrderVerify(order.id, now);

  let payment = await ledger.payment(paymentId);
  if (!payment) {
    let p;
    try {
      p = await fetchRazorpayPayment(keys, deps.fetch, paymentId);
    } catch (err) {
      if (err instanceof RazorpayError && (err.status === 400 || err.status === 404)) {
        throw badRequest("Razorpay does not know this payment.", "PAYMENT_NOT_FOUND");
      }
      deps.log({ level: "warn", event: "razorpay_unavailable", op: "verify", message: err instanceof Error ? err.message : "unknown" });
      return json(202, { status: "pending", orderId, message: "Payment received. Credits will appear shortly." });
    }
    if (p.orderId !== orderId) {
      deps.log({ level: "warn", event: "checkout_payment_other_order", userId, order: order.id });
      throw badRequest("The payment does not belong to this order.", "PAYMENT_MISMATCH");
    }
    if (p.status === "created" || p.status === "authorized") {
      return json(202, { status: "pending", orderId, message: "Payment received. Credits will appear shortly." });
    }
    if (p.status !== "captured") throw conflict(`The payment is ${p.status.slice(0, 20)}.`, "PAYMENT_NOT_CAPTURED", { paymentStatus: p.status.slice(0, 20) });
    payment = (await grantCaptured(ledger, order, p, now, deps.log)).payment;
  }
  if (!payment || payment.order_row !== order.id) throw badRequest("The payment does not belong to this order.", "PAYMENT_MISMATCH");
  if (!payment.grants) {
    throw conflict("This payment does not match the order. It will be refunded.", "PAYMENT_NOT_GRANTED", { flag: payment.flag });
  }
  return paidResponse(ctx, orderId, order.product_id, order.credits);
}

export async function getOrder(ctx: Ctx): Promise<Response> {
  const userId = userOf(ctx);
  const orderId = ctx.params[0] ?? "";
  if (!ORDER_ID_RE.test(orderId)) throw badRequest("Bad order id.", "BAD_ORDER_ID");
  let order = await ctx.ledger.orderByProviderId(orderId);
  if (!order || order.user_id !== userId) throw notFound("Order not found.", "ORDER_NOT_FOUND");
  let pending = false;
  const keys = razorpayKeys(ctx.env);
  // Razorpay is asked only for an unpaid order made, or verified, in the last ORDER_POLL_WINDOW_MS, and at most
  // every ORDER_POLL_INTERVAL_MS per order and per user (across isolates: claimOrderPoll changes a row for one
  // request only). The webhook and the cron cover the rest.
  if (
    order.status === "created" &&
    keys &&
    (await ctx.ledger.claimOrderPoll(order.id, ctx.now, ORDER_POLL_INTERVAL_MS, ORDER_POLL_WINDOW_MS))
  ) {
    try {
      pending = (await reconcileOrder(ctx.ledger, keys, ctx.deps.fetch, order, ctx.now, ctx.deps.log)).pending;
      order = (await ctx.ledger.orderById(order.id)) ?? order;
    } catch (err) {
      if (!(err instanceof RazorpayError)) throw err;
      ctx.deps.log({ level: "warn", event: "razorpay_unavailable", op: "order_status", message: err.message });
      pending = true;
    }
  }
  if (order.status === "paid") return paidResponse(ctx, orderId, order.product_id, order.credits);
  return json(200, {
    status: pending || order.status === "created" ? "pending" : order.status,
    orderId,
    productId: order.product_id,
    credits: order.credits,
  });
}
