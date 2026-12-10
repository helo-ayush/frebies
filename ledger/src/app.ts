/**
 * The router and the three ways in:
 *   browser routes  - Clerk session token (Authorization: Bearer), CORS for ALLOWED_ORIGINS only;
 *   worker routes   - HMAC signature (x-ledger-ts, x-ledger-sig), never CORS, never a Clerk token; plus the
 *                     x-ledger-gate header when LEDGER_GATE_TOKEN is set;
 *   the webhook     - Razorpay signature over the raw body.
 * Admin routes take either a Clerk session whose second factor was verified recently, or a request signed by the
 * owner's admin command line (x-admin-ts, x-admin-sig) with LEDGER_ADMIN_SECRET: the worker's scheme with its own
 * secret, its own headers and its own context line, so neither secret opens the other's routes.
 * Every route is rate limited per client IP (preflights included); see ratelimit.ts.
 * createApp(deps) lets tests inject the clock, outbound fetch (Clerk, Razorpay), the log and D1 metrics.
 */
import { hasFreshSecondFactor, importClerkKey, verifySessionToken, type SessionClaims } from "./clerk";
import type { Ctx, Handler } from "./context";
import { hmacVerifyHex, sha256Hex } from "./crypto";
import { adminSecrets, getConfig, hmacSecrets, type Config, type Deps, type Env } from "./env";
import { ApiError, JSON_LIMIT, errorResponse, forbidden, json, readBody, requireJsonContentType, secure, unauthorized, unavailable } from "./http";
import { ipKeys } from "./identity";
import { Ledger } from "./ledger";
import { Limiters, type LimitSettings } from "./ratelimit";
import { runCron } from "./cron";
import { getAdminAccount, postAdjust, postFreeze, postRecheck, postReleaseIdentity, postUnfreeze } from "./routes/admin";
import { getCatalog, getHistory, getMe, getOrder, postCheckout, postCheckoutVerify } from "./routes/browser";
import { getBalance, postCapture, postExtend, postHold, postRelease } from "./routes/holds";
import { postRazorpayWebhook } from "./routes/webhook";

type Auth = "public" | "clerk" | "admin" | "hmac" | "webhook";

interface Route {
  method: "GET" | "POST";
  re: RegExp;
  auth: Auth;
  handler: Handler;
}

const ROUTES: readonly Route[] = [
  { method: "GET", re: /^\/v1\/catalog$/, auth: "public", handler: getCatalog },
  { method: "GET", re: /^\/v1\/me$/, auth: "clerk", handler: getMe },
  { method: "GET", re: /^\/v1\/history$/, auth: "clerk", handler: getHistory },
  { method: "POST", re: /^\/v1\/checkout$/, auth: "clerk", handler: postCheckout },
  { method: "POST", re: /^\/v1\/checkout\/verify$/, auth: "clerk", handler: postCheckoutVerify },
  { method: "GET", re: /^\/v1\/orders\/([^/]+)$/, auth: "clerk", handler: getOrder },
  { method: "POST", re: /^\/v1\/admin\/adjust$/, auth: "admin", handler: postAdjust },
  { method: "POST", re: /^\/v1\/admin\/freeze$/, auth: "admin", handler: postFreeze },
  { method: "POST", re: /^\/v1\/admin\/unfreeze$/, auth: "admin", handler: postUnfreeze },
  { method: "POST", re: /^\/v1\/admin\/identity\/release$/, auth: "admin", handler: postReleaseIdentity },
  { method: "POST", re: /^\/v1\/admin\/recheck$/, auth: "admin", handler: postRecheck },
  { method: "GET", re: /^\/v1\/admin\/account\/([^/]+)$/, auth: "admin", handler: getAdminAccount },
  { method: "POST", re: /^\/v1\/holds$/, auth: "hmac", handler: postHold },
  { method: "POST", re: /^\/v1\/holds\/extend$/, auth: "hmac", handler: postExtend },
  { method: "POST", re: /^\/v1\/holds\/([^/]+)\/capture$/, auth: "hmac", handler: postCapture },
  { method: "POST", re: /^\/v1\/holds\/([^/]+)\/release$/, auth: "hmac", handler: postRelease },
  { method: "GET", re: /^\/v1\/balance\/([^/]+)$/, auth: "hmac", handler: getBalance },
  { method: "POST", re: /^\/v1\/webhooks\/razorpay$/, auth: "webhook", handler: postRazorpayWebhook },
];

const isBrowser = (auth: Auth) => auth === "public" || auth === "clerk" || auth === "admin";

/** Worker-to-worker requests (and admin-signed ones) must be signed within this many ms of the ledger's clock. */
export const HMAC_MAX_SKEW_MS = 60_000;
export const PREFLIGHT_MAX_AGE_SEC = 7200;

/** Who an admin-signed request acts as, in admin_log and in the journal (`entries.ref` of an adjustment). */
export const CLI_ACTOR = "cli";
/**
 * First line of the string an admin signature covers:
 *   hex HMAC-SHA256(LEDGER_ADMIN_SECRET, "frebies-admin-v1\n" + ts + "\n" + METHOD + "\n" + path?query + "\n" + hex sha256(body))
 * The worker's signatures have no such line, so a signature made for one family never verifies for the other.
 */
export const ADMIN_SIG_CONTEXT = "frebies-admin-v1";
const hasAdminSignature = (req: Request) => req.headers.has("x-admin-sig") || req.headers.has("x-admin-ts");

export interface App {
  fetch(req: Request, env: Env, exec?: ExecutionContext): Promise<Response>;
  scheduled(controller: ScheduledController | null, env: Env, exec?: ExecutionContext): Promise<void>;
}

const defaultDeps: Deps = {
  now: () => Date.now(),
  fetch: (input, init) => fetch(input, init),
  log: (entry) => console.log(JSON.stringify(entry)),
};

/**
 * The client address. With Cloudflare's "Pseudo IPv4" set to overwrite headers, CF-Connecting-IP holds a
 * made-up address from 240.0.0.0/4 and the real IPv6 address is in CF-Connecting-IPv6.
 */
export function clientIp(req: Request): string | null {
  const ip = req.headers.get("CF-Connecting-IP");
  const v6 = req.headers.get("CF-Connecting-IPv6");
  if (ip && v6 && /^(24\d|25[0-5])\./.test(ip)) return v6;
  return ip;
}

/** Compares two secrets through their digests, so the time taken does not depend on where they differ. */
async function sameSecret(expected: string, got: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Hex(expected), sha256Hex(got)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function withCors(res: Response, origin: string | null): Response {
  const out = new Response(res.body, res);
  if (origin) out.headers.set("Access-Control-Allow-Origin", origin);
  out.headers.append("Vary", "Origin");
  return out;
}

async function authenticateClerk(req: Request, env: Env, cfg: Config, deps: Deps, now: number): Promise<SessionClaims> {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get("Authorization") ?? "");
  if (!match) throw unauthorized("Sign in to continue.", "MISSING_TOKEN");
  if (!env.CLERK_JWT_KEY) {
    deps.log({ level: "error", event: "auth_not_configured", missing: "CLERK_JWT_KEY" });
    throw unavailable("Sign-in is not available right now.", "AUTH_NOT_CONFIGURED");
  }
  let key: CryptoKey;
  try {
    key = await importClerkKey(env.CLERK_JWT_KEY);
  } catch {
    deps.log({ level: "error", event: "auth_not_configured", problem: "CLERK_JWT_KEY is not a PEM public key" });
    throw unavailable("Sign-in is not available right now.", "AUTH_NOT_CONFIGURED");
  }
  try {
    return await verifySessionToken(match[1]!, { key, authorizedParties: cfg.allowedOrigins, issuer: cfg.clerkIssuer, now });
  } catch (err) {
    if (err instanceof ApiError) deps.log({ level: "info", event: "token_rejected", reason: (err as { reason?: string }).reason ?? "unknown" });
    throw err;
  }
}

async function authenticateHmac(req: Request, url: URL, env: Env, deps: Deps, now: number): Promise<Uint8Array> {
  if (req.headers.has("Authorization")) throw unauthorized("Session tokens are not accepted here.", "WRONG_AUTH");
  if (hasAdminSignature(req)) throw unauthorized("Admin signatures are not accepted here.", "WRONG_AUTH");
  const gate = (env.LEDGER_GATE_TOKEN ?? "").trim();
  if (gate && !(await sameSecret(gate, req.headers.get("x-ledger-gate") ?? ""))) throw unauthorized("Missing or wrong gate token.", "BAD_GATE");
  const ts = req.headers.get("x-ledger-ts") ?? "";
  const sig = req.headers.get("x-ledger-sig") ?? "";
  if (!/^\d{1,16}$/.test(ts) || !/^[0-9a-fA-F]{64}$/.test(sig)) throw unauthorized("Missing or malformed signature.", "BAD_SIGNATURE");
  if (Math.abs(now - Number(ts)) > HMAC_MAX_SKEW_MS) throw unauthorized("The request timestamp is outside the allowed window.", "STALE_REQUEST");
  const body = await readBody(req, JSON_LIMIT);
  const secrets = hmacSecrets(env);
  if (secrets.length === 0) {
    deps.log({ level: "error", event: "hmac_not_configured" });
    throw unauthorized("Bad signature.", "BAD_SIGNATURE");
  }
  const signed = `${ts}\n${req.method.toUpperCase()}\n${url.pathname}${url.search}\n${await sha256Hex(body)}`;
  for (const secret of secrets) {
    if (await hmacVerifyHex(secret, signed, sig)) return body;
  }
  deps.log({ level: "warn", event: "hmac_rejected", path: url.pathname });
  throw unauthorized("Bad signature.", "BAD_SIGNATURE");
}

/**
 * An admin route signed by the owner's admin command line (scripts/admin.mjs) with LEDGER_ADMIN_SECRET or
 * LEDGER_ADMIN_SECRET_NEXT. Off (401 ADMIN_SIG_OFF) while neither is set. Returns the body it checked.
 */
async function authenticateAdminSignature(req: Request, url: URL, env: Env, deps: Deps, now: number): Promise<Uint8Array> {
  if (req.headers.has("Authorization")) throw unauthorized("Send a session token or an admin signature, not both.", "WRONG_AUTH");
  const secrets = adminSecrets(env);
  if (secrets.length === 0) {
    const problem = env.LEDGER_ADMIN_SECRET?.trim() ? "LEDGER_ADMIN_SECRET is too short or the same as a worker secret" : "LEDGER_ADMIN_SECRET is not set";
    deps.log({ level: "warn", event: "admin_sig_off", problem });
    throw unauthorized("Admin signatures are not set up on this ledger.", "ADMIN_SIG_OFF");
  }
  const ts = req.headers.get("x-admin-ts") ?? "";
  const sig = req.headers.get("x-admin-sig") ?? "";
  if (!/^\d{1,16}$/.test(ts) || !/^[0-9a-fA-F]{64}$/.test(sig)) throw unauthorized("Missing or malformed admin signature.", "BAD_SIGNATURE");
  if (Math.abs(now - Number(ts)) > HMAC_MAX_SKEW_MS) throw unauthorized("The request timestamp is outside the allowed window.", "STALE_REQUEST");
  const body = await readBody(req, JSON_LIMIT);
  const signed = `${ADMIN_SIG_CONTEXT}\n${ts}\n${req.method.toUpperCase()}\n${url.pathname}${url.search}\n${await sha256Hex(body)}`;
  for (const secret of secrets) {
    if (await hmacVerifyHex(secret, signed, sig)) return body;
  }
  deps.log({ level: "warn", event: "admin_sig_rejected", path: url.pathname });
  throw unauthorized("Bad admin signature.", "BAD_SIGNATURE");
}

export function createApp(overrides: Partial<Deps> = {}, options: { limits?: Partial<LimitSettings> } = {}): App {
  const deps: Deps = { ...defaultDeps, ...overrides };
  const limiters = new Limiters(options.limits);

  async function handle(req: Request, env: Env): Promise<Response> {
    const now = deps.now();
    const url = new URL(req.url);
    const matched = ROUTES.filter((r) => r.re.test(url.pathname));
    if (matched.length === 0) return secure(json(404, { error: "Not found.", code: "NOT_FOUND" }));

    const cfg = getConfig(env);
    const browser = matched.some((r) => isBrowser(r.auth));
    const origin = req.headers.get("Origin");
    const corsOrigin = browser && origin !== null && cfg.allowedOrigins.has(origin) ? origin : null;
    const finish = (res: Response) => secure(browser ? withCors(res, corsOrigin) : res);
    const methods = [...new Set(matched.map((r) => r.method))];
    const ip = clientIp(req);
    const keys = ipKeys(ip);

    if (req.method === "OPTIONS") {
      try {
        if (browser) await limiters.checkIp(keys, now, env.RATE_LIMIT_IP);
        else limiters.checkSigned(keys, now);
      } catch (err) {
        return finish(errorResponse(err, deps.log, { path: url.pathname, method: req.method }));
      }
      if (!browser) return secure(json(405, { error: "Method not allowed.", code: "METHOD_NOT_ALLOWED" }, { Allow: methods.join(", ") }));
      if (!corsOrigin) return finish(json(403, { error: "Origin not allowed.", code: "ORIGIN_NOT_ALLOWED" }));
      return finish(
        new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Methods": methods.join(", "),
            "Access-Control-Allow-Headers": "authorization, content-type",
            "Access-Control-Max-Age": String(PREFLIGHT_MAX_AGE_SEC),
          },
        }),
      );
    }

    const route = matched.find((r) => r.method === req.method);
    if (!route) return finish(json(405, { error: "Method not allowed.", code: "METHOD_NOT_ALLOWED" }, { Allow: methods.join(", ") }));

    const ctx: Ctx = {
      req,
      url,
      env,
      cfg,
      deps,
      ledger: new Ledger(env.DB, deps),
      now,
      ip,
      userId: null,
      sessionId: null,
      params: [],
      body: null,
    };
    const adminSigned = route.auth === "admin" && hasAdminSignature(req);
    try {
      const m = route.re.exec(url.pathname);
      ctx.params = (m ? m.slice(1) : []).map((p) => {
        try {
          return decodeURIComponent(p);
        } catch {
          return "";
        }
      });
      if (isBrowser(route.auth)) {
        if (origin !== null && !corsOrigin) throw forbidden("Origin not allowed.", "ORIGIN_NOT_ALLOWED");
        if (req.headers.has("x-ledger-sig") || req.headers.has("x-ledger-ts")) throw unauthorized("Signed worker requests are not accepted here.", "WRONG_AUTH");
        if (route.auth !== "admin" && hasAdminSignature(req)) throw unauthorized("Admin signatures are not accepted here.", "WRONG_AUTH");
        await limiters.checkIp(keys, now, env.RATE_LIMIT_IP);
        if (adminSigned) {
          // The owner's admin command line: no Clerk session, the request itself is signed.
          limiters.checkAdminSigner(keys, now);
          ctx.body = await authenticateAdminSignature(req, url, env, deps, now);
          ctx.userId = CLI_ACTOR;
          await limiters.checkUser(CLI_ACTOR, now, env.RATE_LIMIT_USER);
        } else if (route.auth !== "public") {
          const claims = await authenticateClerk(req, env, cfg, deps, now);
          ctx.userId = claims.userId;
          ctx.sessionId = claims.sessionId;
          if (route.auth === "admin") {
            if (!cfg.adminUserIds.has(claims.userId)) throw forbidden("Admins only.", "NOT_ADMIN");
            if (!hasFreshSecondFactor(claims, cfg.adminMax2faAgeMin)) {
              deps.log({ level: "warn", event: "admin_2fa_required", userId: claims.userId, fva: claims.fva });
              throw forbidden("Confirm your second factor to use admin tools.", "ADMIN_2FA_REQUIRED");
            }
          }
          await limiters.checkUser(claims.userId, now, env.RATE_LIMIT_USER);
        }
        if (req.method === "POST") requireJsonContentType(req);
      } else {
        limiters.checkSigned(keys, now);
        if (route.auth === "hmac") ctx.body = await authenticateHmac(req, url, env, deps, now);
      }
      return finish(await route.handler(ctx));
    } catch (err) {
      // A signed route that failed authentication: enough of these from one IP and it is refused outright.
      if (!isBrowser(route.auth) && err instanceof ApiError && (err.status === 401 || err.code === "BAD_SIGNATURE")) {
        limiters.noteAuthFailure(keys, now);
      }
      // The same for admin signatures, with a stricter limit of their own.
      if (adminSigned && err instanceof ApiError && err.status === 401) limiters.noteAdminAuthFailure(keys, now);
      return finish(errorResponse(err, deps.log, { path: url.pathname, method: req.method }));
    }
  }

  return {
    fetch: (req, env) => handle(req, env),
    async scheduled(_controller, env) {
      const now = deps.now();
      try {
        const report = await runCron(env, new Ledger(env.DB, deps), deps, now);
        if (report.expired > 0 || report.reconciled > 0 || report.audit !== "skipped") deps.log({ level: "info", event: "cron", ...report });
      } catch (err) {
        deps.log({ level: "error", event: "cron_failed", message: err instanceof Error ? err.message.slice(0, 300) : String(err) });
        throw err;
      }
    },
  };
}
