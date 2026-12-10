/** POST /v1/webhooks/razorpay: signature over the raw body first, then dedupe by event id, then apply. */
import type { Ctx } from "../context";
import { WEBHOOK_LIMIT, badRequest, json, parseJsonObject, readBody, unavailable } from "../http";
import { applyWebhookEvent } from "../payments";
import { verifyWebhookSignature } from "../razorpay";

const EVENT_ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const MIN_WEBHOOK_SECRET_CHARS = 16;

export async function postRazorpayWebhook(ctx: Ctx): Promise<Response> {
  const raw = await readBody(ctx.req, WEBHOOK_LIMIT);
  const secret = ctx.env.RAZORPAY_WEBHOOK_SECRET ?? "";
  if (secret.length < MIN_WEBHOOK_SECRET_CHARS) {
    ctx.deps.log({ level: "error", event: "webhook_not_configured" });
    throw unavailable("Webhooks are not configured.", "WEBHOOK_NOT_CONFIGURED");
  }
  const signature = ctx.req.headers.get("x-razorpay-signature") ?? "";
  if (!(await verifyWebhookSignature(secret, raw, signature))) {
    ctx.deps.log({ level: "warn", event: "webhook_bad_signature", bytes: raw.byteLength });
    throw badRequest("Bad signature.", "BAD_SIGNATURE");
  }
  const eventId = ctx.req.headers.get("x-razorpay-event-id") ?? "";
  if (!EVENT_ID_RE.test(eventId)) throw badRequest("Missing event id.", "BAD_EVENT_ID");
  const body = parseJsonObject(raw);
  const event = typeof body.event === "string" ? body.event.slice(0, 80) : "unknown";

  if (await ctx.ledger.webhookSeen(eventId)) return json(200, { ok: true, duplicate: true });
  const result = await applyWebhookEvent(ctx.ledger, event, body.payload, ctx.now, ctx.deps.log);
  await ctx.ledger.recordWebhook(eventId, event, result.status, result.note, ctx.now);
  ctx.deps.log({ level: "info", event: "webhook", name: event, status: result.status, note: result.note });
  return json(200, { ok: true, status: result.status });
}
