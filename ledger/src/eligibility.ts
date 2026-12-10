/**
 * Daily free credits go to accounts whose person has a verified, non-disposable email that no other account
 * uses. New eligible accounts are capped per India day: per client IP (IPv4 address or IPv6 /64), per network
 * (IPv4 /24, IPv6 /56 and /48), per email domain outside the big webmail providers, and for the whole site. Paid
 * credits never depend on this.
 *
 * The check runs on GET /v1/me: once for a new account, then only while the answer can still change
 * (pending: Clerk unreachable, retried after 10 min; unverified: retried hourly; ip_limit: retried once on a
 * later India day). eligible, disposable, identity_reused and blocked are final (an admin can ask for a recheck).
 * Only one request at a time runs it for an account (claimEligibilityCheck), so a burst of /v1/me calls asks
 * Clerk once.
 */
import { indiaDayOf } from "../../lib/billing/catalog";
import { ClerkUnavailable, ClerkUserNotFound, fetchClerkUser } from "./clerk";
import { hmacHex } from "./crypto";
import { strongSecret, type Config, type Deps, type Env } from "./env";
import { domainCapKey, ipKeys, isClerkTestEmail, isDisposableDomain, normaliseEmail } from "./identity";
import type { AccountRow, Eligibility, EligibilitySlot, Ledger } from "./ledger";

export const PENDING_RETRY_MS = 10 * 60_000;
export const UNVERIFIED_RETRY_MS = 60 * 60_000;
/** Extra wait before asking Clerk again after it answered 429. */
export const CLERK_RATE_LIMITED_BACKOFF_MS = 20 * 60_000;

export function needsEligibilityCheck(a: AccountRow | null, now: number): boolean {
  if (!a) return true;
  switch (a.eligibility) {
    case "pending":
      return a.checked_at === null || now - a.checked_at >= PENDING_RETRY_MS;
    case "unverified":
      return a.checked_at === null || now - a.checked_at >= UNVERIFIED_RETRY_MS;
    case "ip_limit":
      return a.checked_at === null || indiaDayOf(a.checked_at) < indiaDayOf(now);
    default:
      return false;
  }
}

/** True when the lazy daily reset would write something for this account today. */
export function dailyDue(a: AccountRow, now: number): boolean {
  const today = indiaDayOf(now);
  return (a.daily_day === null || a.daily_day < today) && (a.eligibility === "eligible" || a.daily_remaining > 0);
}

export interface EligibilityInput {
  ledger: Ledger;
  env: Env;
  cfg: Config;
  deps: Deps;
  userId: string;
  ip: string | null;
  now: number;
}

/** The account for GET /v1/me: created on first sight, eligibility checked when due, today's daily granted. */
export async function loadAccountForMe(input: EligibilityInput): Promise<AccountRow> {
  const { ledger, userId, now } = input;
  const account = await ledger.getAccount(userId);
  if (account && !needsEligibilityCheck(account, now)) {
    if (!dailyDue(account, now)) return account;
    return (await ledger.normaliseDaily(userId, now)) ?? account;
  }
  const claim = await ledger.claimEligibilityCheck(userId, account, now);
  if (!claim.mine) {
    // Another request is checking (or just checked) this account: answer with what is stored.
    if (!dailyDue(claim.account, now)) return claim.account;
    return (await ledger.normaliseDaily(userId, now)) ?? claim.account;
  }
  return checkEligibility(input);
}

/** The per-day caps for a new eligible account from this client and email domain. */
async function slotFor(pepper: string, cfg: Config, ip: string | null, domain: string): Promise<EligibilitySlot> {
  const keys = ipKeys(ip);
  const n = cfg.newEligiblePerIpPerDay;
  const domainKey = domainCapKey(domain);
  return {
    ipHash: await hmacHex(pepper, `ip:${keys.host}`),
    ipCap: n,
    netHash: await hmacHex(pepper, `net:${keys.net}`),
    netCap: keys.v6 ? 2 * n : 4 * n,
    wideHash: keys.wide ? await hmacHex(pepper, `wide:${keys.wide}`) : null,
    wideCap: 4 * n,
    domainHash: domainKey ? await hmacHex(pepper, `domain:${domainKey}`) : null,
    domainCap: cfg.newEligiblePerDomainPerDay,
    dayCap: cfg.newEligiblePerDay,
  };
}

/** True when Clerk says the user does not exist (deleted, or an account of another Clerk instance). */
async function clerkUserGone(userId: string, clerkKey: string, deps: Deps): Promise<boolean> {
  try {
    await fetchClerkUser(userId, clerkKey, deps.fetch);
    return false;
  } catch (err) {
    return err instanceof ClerkUserNotFound;
  }
}

async function checkEligibility(input: EligibilityInput): Promise<AccountRow> {
  const { ledger, env, cfg, deps, userId, ip, now } = input;
  const record = (eligibility: Eligibility, emailVerified: 0 | 1 | null, checkedAt = now) =>
    ledger.recordEligibility(userId, eligibility, emailVerified, checkedAt, now);
  const pepper = strongSecret(env.IDENTITY_PEPPER);
  const clerkKey = (env.CLERK_SECRET_KEY ?? "").trim();
  if (!pepper || !clerkKey) {
    deps.log({ level: "warn", event: "eligibility_not_configured", missing: !pepper ? "IDENTITY_PEPPER" : "CLERK_SECRET_KEY" });
    return record("pending", null);
  }

  let facts;
  try {
    facts = await fetchClerkUser(userId, clerkKey, deps.fetch);
  } catch (err) {
    if (err instanceof ClerkUserNotFound) {
      // A valid session for a user the Backend API does not know: CLERK_SECRET_KEY is for another instance.
      deps.log({ level: "error", event: "clerk_user_unknown", userId });
      return record("pending", null);
    }
    const reason = err instanceof ClerkUnavailable ? err.message : "unknown";
    deps.log({ level: "warn", event: "clerk_unavailable", userId, reason });
    return record("pending", null, reason === "clerk_status_429" ? now + CLERK_RATE_LIMITED_BACKOFF_MS : now);
  }
  if (facts.blocked) return record("blocked", null);
  if (!facts.email) return record("unverified", 0);
  // Clerk test mode verifies any "+clerk_test" address with a fixed code, so it proves no inbox.
  if (isClerkTestEmail(facts.email)) {
    deps.log({ level: "warn", event: "clerk_test_email", userId });
    return record("disposable", 1);
  }
  const email = normaliseEmail(facts.email);
  if (!email) return record("unverified", 0);
  if (isDisposableDomain(email.domain)) return record("disposable", 1);

  const identityHash = await hmacHex(pepper, `email:${email.address}`);
  let releaseFrom: string | null = null;
  const owner = await ledger.accountByIdentity(identityHash);
  if (owner && owner !== userId) {
    // The identity belongs to another account, unless that account's Clerk user is gone.
    if (!(await clerkUserGone(owner, clerkKey, deps))) return record("identity_reused", 1);
    releaseFrom = owner;
  }
  const slot = await slotFor(pepper, cfg, ip, email.domain);
  let out;
  try {
    out = await ledger.claimEligibility(userId, identityHash, slot, now, releaseFrom);
  } catch (err) {
    // Another account claimed the same identity a moment ago (the UNIQUE index decides the race).
    if (/UNIQUE constraint failed: accounts\.identity_hash/i.test(String((err as Error)?.message ?? err))) {
      return record("identity_reused", 1);
    }
    throw err;
  }
  const { account, claimsToday } = out;
  if (account.eligibility === "ip_limit") {
    const dayFull = claimsToday >= slot.dayCap;
    deps.log({ level: dayFull ? "error" : "info", event: dayFull ? "eligibility_day_cap_reached" : "eligibility_capped", userId, claimsToday });
  } else if (releaseFrom && account.eligibility === "eligible") {
    deps.log({ level: "info", event: "identity_rebound", userId, from: releaseFrom });
  }
  return account;
}
