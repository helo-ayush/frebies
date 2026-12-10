#!/usr/bin/env node
/**
 * Smoke test for a deployed ledger. Read-mostly: the only write is one 1-credit hold that is released again
 * (skipped when the test user has no credits). Never prints secrets or tokens.
 *
 *   LEDGER_URL=https://ledger.frebies.in \
 *   LEDGER_HMAC_SECRET=... \
 *   SMOKE_USER_ID=user_...            # a Clerk test user that has opened the site once
 *   SMOKE_CLERK_TOKEN=...             # optional: a fresh session token of that user (browser checks)
 *   SMOKE_ORIGIN=https://frebies.in   # optional: an origin listed in ALLOWED_ORIGINS
 *   node scripts/smoke.mjs
 */
import crypto from "node:crypto";

const url = (process.env.LEDGER_URL ?? "").replace(/\/+$/, "");
const secret = process.env.LEDGER_HMAC_SECRET ?? "";
const userId = process.env.SMOKE_USER_ID ?? "";
const token = process.env.SMOKE_CLERK_TOKEN ?? "";
const origin = process.env.SMOKE_ORIGIN ?? "https://frebies.in";

if (!/^https?:\/\/[^/\s]+$/.test(url) || secret.length < 32 || !/^user_[A-Za-z0-9]{1,60}$/.test(userId)) {
  console.error("Set LEDGER_URL (origin), LEDGER_HMAC_SECRET (32+ chars) and SMOKE_USER_ID (user_...).");
  process.exit(2);
}

let failures = 0;
const results = [];
function check(name, ok, detail = "") {
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

function sign(ts, method, path, body) {
  const hash = crypto.createHash("sha256").update(body).digest("hex");
  return crypto.createHmac("sha256", secret).update(`${ts}\n${method}\n${path}\n${hash}`).digest("hex");
}

async function signed(method, path, payload, { tsOffset = 0, badSig = false } = {}) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const ts = String(Date.now() + tsOffset);
  const headers = { "x-ledger-ts": ts, "x-ledger-sig": badSig ? "0".repeat(64) : sign(ts, method, path, body) };
  if (method === "POST") headers["content-type"] = "application/json";
  const res = await fetch(`${url}${path}`, { method, headers, body: method === "POST" ? body : undefined, redirect: "manual" });
  let json = {};
  try {
    json = await res.json();
  } catch {
    json = {};
  }
  return { res, json };
}

async function main() {
  // Public catalog, security headers, CORS.
  const cat = await fetch(`${url}/v1/catalog`, { headers: { Origin: origin } });
  const catalog = await cat.json().catch(() => ({}));
  check("GET /v1/catalog answers 200", cat.status === 200, `status ${cat.status}`);
  check("catalog lists packs and plans", Array.isArray(catalog.topups) && catalog.topups.length > 0 && Array.isArray(catalog.plans));
  check("catalog CORS allows the site origin", cat.headers.get("access-control-allow-origin") === origin);
  check("security headers present", cat.headers.get("x-content-type-options") === "nosniff" && !!cat.headers.get("content-security-policy"));
  console.log(`info  paymentsMode=${catalog.paymentsMode ?? "?"} catalogVersion=${catalog.catalogVersion ?? "?"}`);

  const pre = await fetch(`${url}/v1/me`, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "GET" } });
  check("preflight from the site origin is 204", pre.status === 204, `status ${pre.status}`);
  const evil = await fetch(`${url}/v1/me`, { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
  check("preflight from another origin is refused", evil.status === 403 && !evil.headers.get("access-control-allow-origin"), `status ${evil.status}`);

  // Worker-to-worker authentication.
  const bal = await signed("GET", `/v1/balance/${userId}`);
  check("signed GET /v1/balance answers 200", bal.res.status === 200, `status ${bal.res.status}`);
  const unsigned = await fetch(`${url}/v1/balance/${userId}`);
  check("unsigned balance request is refused", unsigned.status === 401, `status ${unsigned.status}`);
  const stale = await signed("GET", `/v1/balance/${userId}`, undefined, { tsOffset: -120_000 });
  check("stale signature is refused", stale.res.status === 401, `status ${stale.res.status}`);
  const bad = await signed("GET", `/v1/balance/${userId}`, undefined, { badSig: true });
  check("wrong signature is refused", bad.res.status === 401, `status ${bad.res.status}`);
  const hook = await fetch(`${url}/v1/webhooks/razorpay`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": "0".repeat(64), "x-razorpay-event-id": "evt_smoke" },
    body: "{}",
  });
  check("unsigned webhook is refused", hook.status === 400 || hook.status === 503, `status ${hook.status}`);

  // Browser authentication.
  const anon = await fetch(`${url}/v1/me`, { headers: { Origin: origin } });
  check("GET /v1/me without a token is 401", anon.status === 401, `status ${anon.status}`);
  if (token) {
    const me = await fetch(`${url}/v1/me`, { headers: { Origin: origin, Authorization: `Bearer ${token}` } });
    const body = await me.json().catch(() => ({}));
    check("GET /v1/me with the session token answers 200", me.status === 200, `status ${me.status}`);
    check("token belongs to SMOKE_USER_ID", body.userId === userId);
  } else {
    console.log("skip  browser token checks (SMOKE_CLERK_TOKEN not set)");
  }

  // One hold, released again.
  const total = bal.json?.balance?.total ?? 0;
  if (total >= 1) {
    const holdId = `smoke:${crypto.randomBytes(6).toString("hex")}`;
    const r = await signed("POST", "/v1/holds", { holdId, userId, amount: 1, tool: "smoke", priceVersion: 1, ttlSec: 60, meta: { smoke: true } });
    check("reserve 1 credit", r.res.status === 200, `status ${r.res.status}`);
    const again = await signed("POST", "/v1/holds", { holdId, userId, amount: 1, tool: "smoke", priceVersion: 1, ttlSec: 60, meta: { smoke: true } });
    check("repeat reserve is idempotent", again.res.status === 200 && again.json?.hold?.createdAt === r.json?.hold?.createdAt);
    const ext = await signed("POST", "/v1/holds/extend", { ids: [holdId], ttlSec: 120 });
    check("heartbeat extends the hold", ext.res.status === 200 && ext.json?.holds?.[0]?.state === "active");
    const rel = await signed("POST", `/v1/holds/${holdId}/release`, {});
    check("release returns the credit", rel.res.status === 200 && rel.json?.balance?.total === total, `total ${rel.json?.balance?.total}`);
  } else {
    const r = await signed("POST", "/v1/holds", { holdId: `smoke:${crypto.randomBytes(6).toString("hex")}`, userId, amount: 1, tool: "smoke", priceVersion: 1, ttlSec: 60 });
    check("reserve without credits answers 402", r.res.status === 402, `status ${r.res.status}`);
  }

  console.log(results.join("\n"));
  console.log(failures === 0 ? "\nAll smoke checks passed." : `\n${failures} smoke check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`smoke run failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
