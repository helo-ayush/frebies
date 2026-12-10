/** Bindings, variables and secrets of the ledger Worker, plus the parsed configuration. */

export interface Env {
  DB: D1Database;

  // Plain variables (wrangler.jsonc "vars").
  PAYMENTS_MODE?: string;
  ALLOWED_ORIGINS?: string;
  ADMIN_USER_IDS?: string;
  CLERK_ISSUER?: string;
  NEW_ELIGIBLE_PER_IP_PER_DAY?: string;
  NEW_ELIGIBLE_PER_DOMAIN_PER_DAY?: string;
  NEW_ELIGIBLE_PER_DAY?: string;
  CHECKOUTS_PER_IP_PER_DAY?: string;
  CHECKOUTS_PER_DAY?: string;
  ADMIN_MAX_2FA_AGE_MIN?: string;
  ADMIN_ADJUST_PER_DAY?: string;

  // Secrets (`wrangler secret put`).
  CLERK_JWT_KEY?: string;
  CLERK_SECRET_KEY?: string;
  IDENTITY_PEPPER?: string;
  LEDGER_HMAC_SECRET?: string;
  LEDGER_HMAC_SECRET_NEXT?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  /** Optional: when set, signed worker routes also need x-ledger-gate with this value (lets a WAF rule drop the rest). */
  LEDGER_GATE_TOKEN?: string;
  /**
   * Optional: the owner's admin command line (scripts/admin.mjs) signs admin requests with this. Unset, the signature
   * path is off and admin routes take only Clerk admin sessions. `_NEXT` only during a rotation.
   */
  LEDGER_ADMIN_SECRET?: string;
  LEDGER_ADMIN_SECRET_NEXT?: string;

  // Optional Workers Rate Limiting bindings (wrangler.jsonc "ratelimits").
  RATE_LIMIT_IP?: RateLimit;
  RATE_LIMIT_USER?: RateLimit;
}

export type PaymentsMode = "off" | "test" | "live";

export interface Config {
  paymentsMode: PaymentsMode;
  allowedOrigins: ReadonlySet<string>;
  adminUserIds: ReadonlySet<string>;
  clerkIssuer: string | null;
  /** New eligible accounts per India day: per IPv4 address / IPv6 /64 (networks get a multiple of it). */
  newEligiblePerIpPerDay: number;
  /** ... per email domain outside the big webmail providers. */
  newEligiblePerDomainPerDay: number;
  /** ... for the whole site. */
  newEligiblePerDay: number;
  checkoutsPerIpPerDay: number;
  checkoutsPerDay: number;
  /** Admin routes need a Clerk session whose second factor was verified within this many minutes. */
  adminMax2faAgeMin: number;
  /** Credits one admin may move (either way) with adjustments per 24 hours. */
  adminAdjustPerDay: number;
}

/** Things the tests replace: the clock, outbound fetch (Clerk, Razorpay), logging and D1 metrics. */
export interface Deps {
  now: () => number;
  fetch: typeof fetch;
  log: (entry: Record<string, unknown>) => void;
  onBatch?: (op: string, meta: { rowsRead: number; rowsWritten: number }) => void;
}

export const USER_ID_RE = /^user_[A-Za-z0-9]{1,60}$/;
export const HOLD_ID_RE = /^[A-Za-z0-9_.:-]{8,80}$/;
export const TOOL_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const MIN_SECRET_CHARS = 32;

const cache = new WeakMap<object, Config>();

function intVar(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function list(value: string | undefined): string[] {
  return String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getConfig(env: Env): Config {
  const hit = cache.get(env);
  if (hit) return hit;
  const mode = String(env.PAYMENTS_MODE ?? "off").trim().toLowerCase();
  const cfg: Config = {
    paymentsMode: mode === "test" || mode === "live" ? mode : "off",
    allowedOrigins: new Set(list(env.ALLOWED_ORIGINS).filter((o) => /^https?:\/\/[^/\s]+$/.test(o))),
    adminUserIds: new Set(
      list(env.ADMIN_USER_IDS)
        .map((id) => (id.startsWith("user:") ? id.slice(5) : id))
        .filter((id) => USER_ID_RE.test(id)),
    ),
    clerkIssuer: env.CLERK_ISSUER && env.CLERK_ISSUER.trim() ? env.CLERK_ISSUER.trim().replace(/\/+$/, "") : null,
    newEligiblePerIpPerDay: intVar(env.NEW_ELIGIBLE_PER_IP_PER_DAY, 5, 0, 1000),
    newEligiblePerDomainPerDay: intVar(env.NEW_ELIGIBLE_PER_DOMAIN_PER_DAY, 3, 0, 1000),
    // A claim reads the day's claims once, so this also bounds D1 reads (about cap^2 / 2 rows per day).
    newEligiblePerDay: intVar(env.NEW_ELIGIBLE_PER_DAY, 300, 0, 1000),
    checkoutsPerIpPerDay: intVar(env.CHECKOUTS_PER_IP_PER_DAY, 60, 1, 10_000),
    checkoutsPerDay: intVar(env.CHECKOUTS_PER_DAY, 2000, 1, 1_000_000),
    adminMax2faAgeMin: intVar(env.ADMIN_MAX_2FA_AGE_MIN, 10, 0, 1440),
    adminAdjustPerDay: intVar(env.ADMIN_ADJUST_PER_DAY, 100_000, 0, 10_000_000),
  };
  cache.set(env, cfg);
  return cfg;
}

/** A secret, or null when it is missing or too short to be safe. */
export function strongSecret(value: string | undefined): string | null {
  return typeof value === "string" && value.length >= MIN_SECRET_CHARS ? value : null;
}

/** The current and next HMAC secrets accepted on the worker-to-worker endpoints. */
export function hmacSecrets(env: Env): string[] {
  return [strongSecret(env.LEDGER_HMAC_SECRET), strongSecret(env.LEDGER_HMAC_SECRET_NEXT)].filter(
    (s): s is string => s !== null,
  );
}

/**
 * The current and next secrets of the admin command line (surrounding whitespace ignored). A value that is also a
 * worker secret is never used, so the HF worker's secret can't open an admin route even if the two were set alike.
 */
export function adminSecrets(env: Env): string[] {
  const worker = new Set(hmacSecrets(env).map((s) => s.trim()));
  return [strongSecret(env.LEDGER_ADMIN_SECRET?.trim()), strongSecret(env.LEDGER_ADMIN_SECRET_NEXT?.trim())].filter(
    (s): s is string => s !== null && !worker.has(s),
  );
}

export interface RazorpayKeys {
  keyId: string;
  keySecret: string;
  mode: "test" | "live";
}

/** Razorpay API keys, or null when absent. The key id prefix says which Razorpay mode they belong to. */
export function razorpayKeys(env: Env): RazorpayKeys | null {
  const keyId = (env.RAZORPAY_KEY_ID ?? "").trim();
  const keySecret = env.RAZORPAY_KEY_SECRET ?? "";
  if (!keyId || keySecret.length < 8) return null;
  if (keyId.startsWith("rzp_test_")) return { keyId, keySecret, mode: "test" };
  if (keyId.startsWith("rzp_live_")) return { keyId, keySecret, mode: "live" };
  return null;
}
