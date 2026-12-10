/** Turning Razorpay payments into credits: shared by checkout verify, the webhook, order status and the cron. */
import type { Deps, RazorpayKeys } from "./env";
import { isRecord } from "./http";
import type { DisputeStatus, GrantOutcome, Ledger, OrderRow, PaymentRow, ReversalResult } from "./ledger";
import { fetchRazorpayOrderPayments, toPayment, type RazorpayPayment } from "./razorpay";

/** Records a captured payment and grants its order once. Flags (amount mismatch, extra payment) are logged. */
export async function grantCaptured(ledger: Ledger, order: OrderRow, payment: RazorpayPayment, now: number, log: Deps["log"]): Promise<GrantOutcome> {
  const out = await ledger.grantPayment(order, { id: payment.id, amount: payment.amount, currency: payment.currency }, now);
  if (out.payment?.flag) {
    log({ level: "warn", event: "payment_needs_refund", flag: out.payment.flag, paymentId: payment.id, order: order.id, userId: order.user_id });
  }
  return out;
}

/** Asks Razorpay for an order's payments and grants a captured one. Returns the order's status afterwards. */
export async function reconcileOrder(
  ledger: Ledger,
  keys: RazorpayKeys,
  fetchImpl: typeof fetch,
  order: OrderRow,
  now: number,
  log: Deps["log"],
): Promise<{ status: OrderRow["status"]; pending: boolean }> {
  if (!order.order_id) return { status: order.status, pending: false };
  const payments = await fetchRazorpayOrderPayments(keys, fetchImpl, order.order_id);
  let status = order.status;
  for (const p of payments) {
    if (p.status !== "captured" || p.orderId !== order.order_id) continue;
    status = (await grantCaptured(ledger, order, p, now, log)).order.status;
  }
  const pending = payments.some((p) => p.status === "created" || p.status === "authorized");
  return { status, pending };
}

export type WebhookResult = { status: "processed" | "ignored"; note: string | null };

function entity(payload: unknown, name: string): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  const wrapper = payload[name];
  return isRecord(wrapper) && isRecord(wrapper.entity) ? wrapper.entity : null;
}

/**
 * The payment row for a refund or dispute. When the capture event has not been seen yet (Razorpay does not
 * promise order), a payment that Razorpay did capture is recorded and granted first, so the reversal that
 * follows has something to reverse. A payment that was never captured (e.g. an authorization Razorpay refunded
 * on its own) grants nothing: there is no row and the event is ignored.
 */
async function knownPayment(
  ledger: Ledger,
  paymentId: string,
  paymentEntity: Record<string, unknown> | null,
  now: number,
  log: Deps["log"],
): Promise<PaymentRow | "not_captured" | null> {
  const existing = await ledger.payment(paymentId);
  if (existing) return existing;
  const p = toPayment(paymentEntity);
  if (!p || p.id !== paymentId || !p.orderId) return null;
  if (p.captured !== true && p.status !== "captured") return "not_captured";
  const order = await ledger.orderByProviderId(p.orderId);
  if (!order) return null;
  await grantCaptured(ledger, order, p, now, log);
  return ledger.payment(paymentId);
}

const DISPUTE_ID_RE = /^[A-Za-z0-9_]{1,100}$/;

/**
 * The state a dispute event leaves the dispute in. `payment.dispute.closed` carries the result in
 * dispute.status (won or lost); a closed dispute without a result (e.g. a retrieval request) is resolved
 * without a loss. Events that only move a dispute along (under_review, action_required) open it when it is new.
 */
function disputeStatusOf(event: string, dispute: Record<string, unknown>): DisputeStatus | null {
  const s = typeof dispute.status === "string" ? dispute.status : "";
  switch (event) {
    case "payment.dispute.created":
    case "payment.dispute.under_review":
    case "payment.dispute.action_required":
      return "open";
    case "payment.dispute.won":
      return "won";
    case "payment.dispute.lost":
      return "lost";
    case "payment.dispute.closed":
      return s === "won" ? "won" : s === "lost" ? "lost" : "closed";
    default:
      return null;
  }
}

/** Applies one verified webhook event. Every path is idempotent, so a redelivery changes nothing. */
export async function applyWebhookEvent(ledger: Ledger, event: string, payload: unknown, now: number, log: Deps["log"]): Promise<WebhookResult> {
  switch (event) {
    case "payment.captured":
    case "order.paid": {
      const p = toPayment(entity(payload, "payment"));
      if (!p || !p.orderId) return { status: "ignored", note: "no_payment" };
      if (p.status !== "captured") return { status: "ignored", note: `payment_${p.status}` };
      const order = await ledger.orderByProviderId(p.orderId);
      if (!order) return { status: "ignored", note: "unknown_order" };
      const out = await grantCaptured(ledger, order, p, now, log);
      return { status: "processed", note: out.payment?.flag ?? (out.payment?.grants ? "granted" : "recorded") };
    }
    case "refund.processed": {
      const refund = entity(payload, "refund");
      if (!refund || typeof refund.id !== "string" || typeof refund.payment_id !== "string" || typeof refund.amount !== "number") {
        return { status: "ignored", note: "no_refund" };
      }
      if (!/^rfnd_[A-Za-z0-9]{1,40}$/.test(refund.id) || !Number.isInteger(refund.amount) || refund.amount <= 0) {
        return { status: "ignored", note: "bad_refund" };
      }
      const paymentEntity = entity(payload, "payment");
      const payment = await knownPayment(ledger, refund.payment_id, paymentEntity, now, log);
      if (payment === "not_captured") return { status: "ignored", note: "payment_not_captured" };
      if (!payment) return { status: "ignored", note: "unknown_payment" };
      const refundedSoFar = paymentEntity && typeof paymentEntity.amount_refunded === "number" ? paymentEntity.amount_refunded : refund.amount;
      const full = refundedSoFar >= payment.amount_paise;
      const reversal = await ledger.reverseForRefund(payment, refund.id, refund.amount, full, now);
      logShort(log, "refund", payment, reversal);
      return { status: "processed", note: full ? "refund_full" : "refund_partial" };
    }
    case "payment.dispute.created":
    case "payment.dispute.under_review":
    case "payment.dispute.action_required":
    case "payment.dispute.won":
    case "payment.dispute.lost":
    case "payment.dispute.closed": {
      const dispute = entity(payload, "dispute");
      if (!dispute || typeof dispute.id !== "string" || typeof dispute.payment_id !== "string") return { status: "ignored", note: "no_dispute" };
      if (!DISPUTE_ID_RE.test(dispute.id)) return { status: "ignored", note: "bad_dispute" };
      const status = disputeStatusOf(event, dispute);
      if (!status) return { status: "ignored", note: "event_not_used" };
      const payment = await knownPayment(ledger, dispute.payment_id, entity(payload, "payment"), now, log);
      if (payment === "not_captured") return { status: "ignored", note: "payment_not_captured" };
      if (!payment) return { status: "ignored", note: "unknown_payment" };
      const out = await ledger.disputeChanged(payment, dispute.id, status, now);
      const frozen = out.account?.status === "frozen";
      if (status === "open") log({ level: "warn", event: "dispute_opened", paymentId: payment.payment_id, userId: payment.user_id, frozen });
      if (status === "lost") {
        log({ level: "warn", event: "dispute_lost", paymentId: payment.payment_id, userId: payment.user_id, frozen });
        logShort(log, "dispute_lost", payment, out.reversal);
      }
      if (status === "closed") log({ level: "info", event: "dispute_closed", paymentId: payment.payment_id, userId: payment.user_id, frozen });
      return { status: "processed", note: status === "open" ? (frozen ? "frozen" : "open") : status };
    }
    default:
      return { status: "ignored", note: "event_not_used" };
  }
}

/** Credits a refund or lost dispute could not take back (already spent, or the plan ended): for manual review. */
function logShort(log: Deps["log"], reason: string, payment: PaymentRow, r: ReversalResult | null): void {
  if (r && r.short > 0) {
    log({ level: "warn", event: "reversal_short", reason, paymentId: payment.payment_id, userId: payment.user_id, ...r });
  }
}
