/** Plain words for credits, times and prices, shared by the badge, /pricing, /account and the studios. */
import { DAILY_FREE_CREDITS, nextDailyResetAt } from "@/lib/billing/catalog";
import type { HistoryItem } from "@/lib/billing/ledger-browser";

/** "1 credit", "12 credits" (never throws, unlike describeCredits). */
export function creditWord(n: number): string {
  const value = Number.isFinite(n) ? Math.trunc(n) : 0;
  return `${value.toLocaleString("en-IN")} ${Math.abs(value) === 1 ? "credit" : "credits"}`;
}

/** The daily credits refill at this time, every day. */
export const RESET_CLOCK = "12:00 am IST";

/** "5 h 12 m", "12 m", "less than a minute". */
export function untilText(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return "less than a minute";
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} m`;
  return m === 0 ? `${h} h` : `${h} h ${m} m`;
}

/** The next refill (ms), from the ledger when it said so, else worked out here (00:00 India time). */
export function refillAt(resetAt: number | null | undefined, now = Date.now()): number {
  return resetAt && resetAt > now ? resetAt : nextDailyResetAt(now);
}

/** "Daily credits refill at 12:00 am IST (in 5 h 12 m)". */
export function refillLine(resetAt: number | null | undefined, now = Date.now()): string {
  return `Daily credits refill at ${RESET_CLOCK} (in ${untilText(refillAt(resetAt, now) - now)})`;
}

/** Whether an account gets daily credits: true until the ledger says it doesn't. */
export function getsDaily(daily: { eligible: boolean } | null | undefined): boolean {
  return !daily || daily.eligible;
}

/**
 * The line under a daily balance: when the credits refill, or, for an account that gets none (an unverified
 * email, a forwarding address, a reused identity), that they are not on. Midnight brings that account nothing.
 */
export function dailyLine(daily: { eligible: boolean } | null | undefined, resetAt: number | null | undefined, now = Date.now()): string {
  return getsDaily(daily) ? refillLine(resetAt, now) : "Daily credits aren't on for this account";
}

/** Where "Contact support" goes. */
export const SUPPORT_HREF = "/contact";

/**
 * A length shown next to a per-started-minute price: "1:00" for a whole number of seconds, else with tenths
 * rounded up ("1:00.5", and "1:00.1" for 60.04 s), so a file just over a minute never reads as exactly one.
 */
export function durationText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const tenths = Math.ceil(Math.round(seconds * 1000) / 100);
  const whole = Math.floor(tenths / 10);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  const rest = tenths % 10;
  return `${m}:${String(s).padStart(2, "0")}${rest ? `.${rest}` : ""}`;
}

const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const SHORT_DATE_TIME = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** "9 Jan 2027" */
export function dayText(ms: number): string {
  return DATE.format(new Date(ms));
}

/** "9 Jan 2027, 4:05 pm" */
export function dateTimeText(ms: number): string {
  return DATE_TIME.format(new Date(ms));
}

/** "9 Jan, 4:05 pm" */
export function shortDateTimeText(ms: number): string {
  return SHORT_DATE_TIME.format(new Date(ms));
}

/** "₹0.75" a credit, rounded to the paisa. */
export function pricePerCredit(pricePaise: number, credits: number): string {
  if (!credits) return "";
  const paise = Math.round(pricePaise / credits);
  return `₹${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
}

/** Why an account gets no daily credits, in plain words. Null when it does. */
export function dailyNote(daily: { eligible: boolean; status: string } | null | undefined): string | null {
  if (!daily || daily.eligible) return null;
  switch (daily.status) {
    case "pending":
      return "We're still setting up your daily credits. Check again in a few minutes.";
    case "unverified":
      return "Verify your email address to get daily credits.";
    case "disposable":
      return "Daily credits need a regular email address, not a temporary or forwarding one.";
    case "identity_reused":
      return "This email address already gets daily credits on another account.";
    case "ip_limit":
      // The ledger says this for every cap on new accounts (per network, per email domain, site-wide).
      return "Daily credits for new accounts are full today. We'll check again tomorrow.";
    case "blocked":
      return "Daily credits aren't available for this account.";
    default:
      return `Daily credits aren't on for this account yet.`;
  }
}

const TOOL_NAMES: Record<string, string> = {
  upscale: "Upscale",
  vocal: "Vocal remover",
  tts: "Text to speech",
  stt: "Speech to text",
  "dub-script": "Dub script",
  dub: "Dubbing",
  "dub-revoice": "Dub line re-voice",
};

function toolName(tool: string | undefined): string {
  return (tool && TOOL_NAMES[tool]) || "AI";
}

/** A journal entry in plain words; null for bookkeeping that moves no spendable credit. */
export function historyWords(item: HistoryItem): { label: string; detail?: string } | null {
  const lost = item.expired > 0 ? `${creditWord(item.expired)} couldn't come back (the day or pass had ended)` : undefined;
  switch (item.kind) {
    case "daily":
      return {
        label: "Daily credits",
        detail: item.expired > 0 ? `${item.granted ?? DAILY_FREE_CREDITS} for the day; ${item.expired} left from before expired` : undefined,
      };
    case "hold":
      return { label: `${toolName(item.tool)} run` };
    case "capture":
      return item.change === 0 ? null : { label: `${toolName(item.tool)} run`, detail: "Unused credits back" };
    case "release":
      // A run that failed, was stopped, deleted while waiting, or whose page closed: the ledger doesn't say which.
      return { label: "Credits back", detail: [`${toolName(item.tool)} run didn't finish`, lost].filter(Boolean).join(" · ") };
    case "expire":
      if (item.reason === "plan_ended") return { label: "Pass ended", detail: "Unused pass credits expired" };
      return { label: "Credits back", detail: [`${toolName(item.tool)} run didn't finish`, lost].filter(Boolean).join(" · ") };
    case "topup":
      return { label: "Purchase", detail: item.productName ? `${item.productName} top-up` : "Top-up" };
    case "plan":
      return { label: "Purchase", detail: item.productName ? `${item.productName} pass` : "Monthly pass" };
    case "reversal":
      return item.reason === "dispute_lost"
        ? { label: "Payment reversed", detail: "Credits of a disputed payment removed" }
        : { label: "Refund", detail: "Credits of a refunded purchase removed" };
    case "refund":
      return { label: "Refund" };
    case "adjust":
      return { label: "Adjustment", detail: "Made by support" };
    case "bonus":
      return { label: "Bonus" };
    default:
      return item.change === 0 ? null : { label: "Credits" };
  }
}

export { DAILY_FREE_CREDITS };
