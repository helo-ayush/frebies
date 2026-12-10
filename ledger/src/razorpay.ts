/** Razorpay Orders/Payments API calls and signature checks (fetch + WebCrypto, no SDK). */
import { hmacVerifyHex } from "./crypto";
import type { RazorpayKeys } from "./env";
import { isRecord } from "./http";

const API = "https://api.razorpay.com/v1";
const TIMEOUT_MS = 8_000;

export class RazorpayError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.name = "RazorpayError";
    this.status = status;
  }
}

export interface RazorpayPayment {
  id: string;
  orderId: string | null;
  amount: number;
  currency: string;
  status: string;
  /** Razorpay's `captured` flag: stays true after a refund (status "refunded"); null when the entity lacks it. */
  captured: boolean | null;
}

export function toPayment(value: unknown): RazorpayPayment | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id.startsWith("pay_")) return null;
  if (typeof value.amount !== "number" || typeof value.currency !== "string" || typeof value.status !== "string") return null;
  return {
    id: value.id,
    orderId: typeof value.order_id === "string" ? value.order_id : null,
    amount: value.amount,
    currency: value.currency,
    status: value.status,
    captured: typeof value.captured === "boolean" ? value.captured : null,
  };
}

async function call(keys: RazorpayKeys, fetchImpl: typeof fetch, method: "GET" | "POST", path: string, body?: unknown): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${btoa(`${keys.keyId}:${keys.keySecret}`)}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (res.status < 200 || res.status > 299 || !isRecord(parsed)) {
      const description =
        isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.description === "string"
          ? parsed.error.description.slice(0, 200)
          : "no description";
      throw new RazorpayError(`razorpay ${method} ${path.split("/")[1]} answered ${res.status}: ${description}`, res.status);
    }
    return parsed;
  } catch (err) {
    if (err instanceof RazorpayError) throw err;
    throw new RazorpayError(controller.signal.aborted ? "razorpay_timeout" : "razorpay_network", null);
  } finally {
    clearTimeout(timer);
  }
}

/** POST /v1/orders. `receipt` is our order row id. Returns Razorpay's order id. */
export async function createRazorpayOrder(
  keys: RazorpayKeys,
  fetchImpl: typeof fetch,
  order: { amountPaise: number; currency: string; receipt: string; notes: Record<string, string> },
): Promise<string> {
  const res = await call(keys, fetchImpl, "POST", "/orders", {
    amount: order.amountPaise,
    currency: order.currency,
    receipt: order.receipt,
    notes: order.notes,
  });
  if (typeof res.id !== "string" || !/^order_[A-Za-z0-9]{1,40}$/.test(res.id)) throw new RazorpayError("razorpay order id missing", 200);
  if (res.amount !== order.amountPaise || res.currency !== order.currency) throw new RazorpayError("razorpay order amount differs", 200);
  return res.id;
}

export async function fetchRazorpayPayment(keys: RazorpayKeys, fetchImpl: typeof fetch, paymentId: string): Promise<RazorpayPayment> {
  const res = await call(keys, fetchImpl, "GET", `/payments/${encodeURIComponent(paymentId)}`);
  const payment = toPayment(res);
  if (!payment || payment.id !== paymentId) throw new RazorpayError("razorpay payment malformed", 200);
  return payment;
}

export async function fetchRazorpayOrderPayments(keys: RazorpayKeys, fetchImpl: typeof fetch, orderId: string): Promise<RazorpayPayment[]> {
  const res = await call(keys, fetchImpl, "GET", `/orders/${encodeURIComponent(orderId)}/payments`);
  const items = Array.isArray(res.items) ? res.items : [];
  return items.map(toPayment).filter((p): p is RazorpayPayment => p !== null);
}

/** Checkout handler signature: hex HMAC-SHA256(key_secret, order_id + "|" + payment_id), constant time. */
export function verifyPaymentSignature(keySecret: string, orderId: string, paymentId: string, signature: string): Promise<boolean> {
  return hmacVerifyHex(keySecret, `${orderId}|${paymentId}`, signature);
}

/** Webhook signature: hex HMAC-SHA256(webhook_secret, raw body), constant time. */
export function verifyWebhookSignature(secret: string, rawBody: Uint8Array, signature: string): Promise<boolean> {
  return hmacVerifyHex(secret, rawBody, signature);
}

