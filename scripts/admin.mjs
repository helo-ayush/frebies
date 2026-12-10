#!/usr/bin/env node
/**
 * frebies admin command line: find an account, see its credits, give credits back, freeze someone who abuses the
 * site. Runs on the owner's computer and talks to the credit ledger (ledger/) directly; no Clerk sign-in needed.
 * How to use it for the usual jobs: docs/admin.md. Run it without arguments for the list of commands.
 *
 * Every ledger request is signed with LEDGER_ADMIN_SECRET from .env.local (the ledger has the same value as a
 * secret, see ledger/README.md):
 *   x-admin-ts  = Date.now() in ms
 *   x-admin-sig = hex HMAC-SHA256(secret, "frebies-admin-v1\n" + ts + "\n" + METHOD + "\n" + path?query + "\n"
 *                                          + hex sha256(body))
 * The ledger accepts it within 60 seconds of its own clock. Every change asks first (--yes skips that) and carries
 * an idempotency key, so a retry never applies it twice. Email lookups use Clerk's Backend API with CLERK_SECRET_KEY
 * from .env.local. Nothing here prints a secret.
 *
 * Test-only options: --ledger http://127.0.0.1:PORT (a local ledger), --clerk-api http://127.0.0.1:PORT (a fake
 * Clerk), --env-file PATH (throwaway values instead of .env.local).
 * Node 20+, no packages.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_LEDGER = "https://ledger.frebies.in";
const CLERK_API = "https://api.clerk.com";
const SIG_CONTEXT = "frebies-admin-v1";
const USER_ID_RE = /^user_[A-Za-z0-9]{1,60}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY_RE = /^[A-Za-z0-9_.:-]{8,80}$/;
/** The ledger's limits: one adjustment moves at most this many credits; reasons are 3 to 200 characters. */
const MAX_ADJUST = 10_000;
const TIMEOUT_MS = 15_000;
const MAX_HISTORY = 200;

const USAGE = `frebies admin: look after one account's credits.

  node scripts/admin.mjs find <email or user id>             who is this, and what credits do they have
  node scripts/admin.mjs show <user>                         balance, pass, running jobs, payments, recent history
  node scripts/admin.mjs history <user> [count]              the last changes to their credits (20; at most ${MAX_HISTORY})
  node scripts/admin.mjs add <user> <credits> "<reason>"     give top-up credits (they never expire)
  node scripts/admin.mjs remove <user> <credits> "<reason>"  take top-up credits away
  node scripts/admin.mjs freeze <user> "<reason>"            stop their paid runs and purchases
  node scripts/admin.mjs unfreeze <user> [--clear-disputes]  lift your freeze (and, with the flag, a chargeback freeze)
  node scripts/admin.mjs release-identity <user>             free their email address for free daily credits
  node scripts/admin.mjs recheck <user>                      check their free daily credits again on their next visit

<user> is a user id (user_...) or the email address of the account.

Options:
  --yes            don't ask before making a change
  --key KEY        the change's idempotency key: a change with a key that was used before is not made again
                   (a new random key is used if you leave it out)
  --ledger URL     the ledger (default: LEDGER_URL in .env.local, else ${DEFAULT_LEDGER})
  --env-file PATH  read the secrets from this file instead of .env.local

More in docs/admin.md.`;

// ------------------------------------------------------------------------------------------------ small helpers

class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

const fail = (message, exitCode = 1) => {
  throw new CliError(message, exitCode);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (n) => Number(n ?? 0).toLocaleString("en-IN");
const plural = (n, one, many = `${one}s`) => `${num(n)} ${Math.abs(n) === 1 ? one : many}`;
const signed = (n) => (n > 0 ? `+${num(n)}` : n < 0 ? `-${num(-n)}` : "0");
const rupees = (paise) => `Rs ${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DAY = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const when = (ms) => (typeof ms === "number" && ms > 0 ? WHEN.format(new Date(ms)) : "-");
const day = (ms) => (typeof ms === "number" && ms > 0 ? DAY.format(new Date(ms)) : "-");

function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** Two columns: a label and its text, the labels padded to one width. */
function rows(pairs, indent = "  ") {
  const width = Math.max(...pairs.map(([k]) => k.length));
  return pairs.map(([k, v]) => `${indent}${k.padEnd(width)}  ${v}`).join("\n");
}

/** A table: the given columns padded to their widest cell, the last column left ragged. */
function table(header, lines, indent = "  ") {
  const all = [header, ...lines];
  const widths = header.map((_, i) => Math.max(...all.map((r) => String(r[i] ?? "").length)));
  return all.map((r) => indent + r.map((c, i) => (i === r.length - 1 ? String(c ?? "") : String(c ?? "").padEnd(widths[i]))).join("  ").trimEnd()).join("\n");
}

// ------------------------------------------------------------------------------------------------ arguments

function parseArgs(argv) {
  const out = { _: [], yes: false, clearDisputes: false, help: false };
  const takesValue = new Set(["key", "ledger", "env-file", "clerk-api"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a === "-y" || a === "--yes") out.yes = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else if (a === "--clear-disputes") out.clearDisputes = true;
    else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = a.slice(2, eq === -1 ? undefined : eq);
      if (!takesValue.has(name)) fail(`Unknown option ${a}. Run "node scripts/admin.mjs" for help.`, 2);
      let value = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (value === undefined || value === "") fail(`--${name} needs a value.`, 2);
      out[name] = value;
    } else out._.push(a);
  }
  return out;
}

/** KEY=VALUE lines (quotes and comments allowed). Null when the file can't be read. */
function readEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2];
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    out[m[1]] = value.trim();
  }
  return out;
}

const isLocalHost = (host) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/**
 * Where requests go. A signed request is good at the real ledger for 60 seconds wherever it was sent, so the
 * command line only signs for the ledger named in LEDGER_URL, ledger.frebies.in, or a ledger on this computer.
 */
function ledgerOrigin(raw, envUrl) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`"${raw}" is not a web address.`, 2);
  }
  if (isLocalHost(url.hostname) && (url.protocol === "http:" || url.protocol === "https:")) return url.origin;
  const known = new Set([new URL(DEFAULT_LEDGER).host]);
  try {
    if (envUrl) known.add(new URL(envUrl).host);
  } catch {
    // ignore a malformed LEDGER_URL here; it is reported when it is the one in use
  }
  if (url.protocol !== "https:" || !known.has(url.host)) {
    fail(`Use the ledger in LEDGER_URL, ${DEFAULT_LEDGER} or one on this computer (http://127.0.0.1:PORT); not ${url.origin}.`, 2);
  }
  return url.origin;
}

function clerkOrigin(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`"${raw}" is not a web address.`, 2);
  }
  // CLERK_SECRET_KEY only ever goes to Clerk itself, or to a fake Clerk on this computer (tests).
  if (url.origin === CLERK_API || (isLocalHost(url.hostname) && url.protocol === "http:")) return url.origin;
  fail(`--clerk-api must be ${CLERK_API} or a local test address.`, 2);
}

function loadConfig(args) {
  const envFile = path.resolve(args["env-file"] ?? path.join(REPO, ".env.local"));
  const fileEnv = readEnvFile(envFile);
  if (!fileEnv && args["env-file"]) fail(`Can't read ${envFile}.`, 2);
  const env = (name) => (fileEnv?.[name] ?? process.env[name] ?? "").trim();
  const secret = env("LEDGER_ADMIN_SECRET");
  if (secret.length < 32) {
    fail(
      `LEDGER_ADMIN_SECRET is missing from ${fileEnv ? envFile : ".env.local"} (or shorter than 32 characters).\n` +
        "Make one (32 random bytes, hex), put it there as LEDGER_ADMIN_SECRET=..., and give the ledger the same value:\n" +
        "  cd ledger && npx wrangler secret put LEDGER_ADMIN_SECRET",
    );
  }
  const envLedger = env("LEDGER_URL");
  const ledger = ledgerOrigin(args.ledger ?? (envLedger || DEFAULT_LEDGER), envLedger);
  return {
    secret,
    ledger,
    isDefaultLedger: ledger === DEFAULT_LEDGER,
    clerkKey: env("CLERK_SECRET_KEY"),
    clerkApi: clerkOrigin(args["clerk-api"] ?? CLERK_API),
    envFile,
    yes: args.yes,
    key: args.key ?? null,
  };
}

// ------------------------------------------------------------------------------------------------ the ledger

function signature(secret, ts, method, target, body) {
  const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
  return crypto.createHmac("sha256", secret).update(`${SIG_CONTEXT}\n${ts}\n${method}\n${target}\n${bodyHash}`).digest("hex");
}

/**
 * One signed request, retried on network errors, timeouts, 429 and 5xx (a fresh signature each time, the same body
 * and so the same idempotency key). Returns { status, data } of the last answer; `unsure` is set when no answer
 * arrived, so a change may or may not have been made.
 */
async function ledgerRequest(cfg, method, pathAndQuery, payload) {
  const url = new URL(pathAndQuery, cfg.ledger);
  const target = url.pathname + url.search;
  const body = payload === undefined ? "" : JSON.stringify(payload);
  let last = null;
  /** An earlier try got no answer (or a 5xx): it may have made the change, so a "replayed" answer is ours. */
  let unanswered = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(last?.waitMs ?? 1000 * 2 ** (attempt - 1));
    const ts = String(Date.now());
    const headers = { accept: "application/json", "x-admin-ts": ts, "x-admin-sig": signature(cfg.secret, ts, method, target, body) };
    if (method === "POST") headers["content-type"] = "application/json";
    let res;
    try {
      res = await fetch(url, { method, headers, body: method === "POST" ? body : undefined, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
      last = { status: 0, data: null, unsure: true, problem: timedOut ? "no answer within 15 seconds" : "could not connect" };
      unanswered = true;
      continue;
    }
    const data = parseJson(await res.text().catch(() => ""));
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get("retry-after"));
      last = { status: res.status, data, unsure: res.status >= 500, waitMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined };
      if (res.status >= 500) unanswered = true;
      // A long wait (an IP refused after bad signatures, or a busy ledger) is reported rather than waited out.
      if (res.status === 429 && (!Number.isFinite(retryAfter) || retryAfter > 10)) break;
      continue;
    }
    return { status: res.status, data, unanswered };
  }
  return { ...last, unsure: last.unsure || unanswered };
}

/** What went wrong, in plain words. */
function ledgerProblem(answer) {
  const { status, data } = answer;
  if (status === 0) return `Can't reach the ledger (${answer.problem}). Check the internet connection and try again.`;
  const code = data?.code;
  const ref = data?.errorId ? ` (error id ${data.errorId} in the ledger's logs)` : "";
  switch (code) {
    case "ADMIN_SIG_OFF":
      return "The ledger has no admin secret yet. Inside ledger/, run: npx wrangler secret put LEDGER_ADMIN_SECRET\nand paste the LEDGER_ADMIN_SECRET value from .env.local.";
    case "BAD_SIGNATURE":
      return "The ledger did not accept the signature: LEDGER_ADMIN_SECRET in .env.local is not the value the ledger has.\nPut the same value on both sides (see docs/admin.md).";
    case "STALE_REQUEST":
      return "This computer's clock is more than a minute off. Correct the time (Windows: Settings > Time & language > Sync now) and try again.";
    case "RATE_LIMITED":
      return `Too many requests just now. Wait ${data?.retryAfterSec ?? 60} seconds and try again.`;
    case "LEDGER_UNAVAILABLE":
      return `The ledger is busy right now${ref}. Try again in a minute.`;
    case "INSUFFICIENT_TOPUP":
      return "They don't have that many top-up credits. Nothing changed.";
    case "ADJUST_DAILY_CAP":
      return `${data.error} Nothing changed. Try again tomorrow, or raise ADMIN_ADJUST_PER_DAY in ledger/wrangler.jsonc.`;
    case "ADJUST_CONFLICT":
    case "KEY_CONFLICT":
      return "That key was already used for a different change. Nothing changed. Leave --key out, or use a new one.";
    case "ACCOUNT_NOT_FOUND":
      return "They have no credits account yet (they have never opened the site while signed in). Nothing changed.";
    default:
      if (status >= 500) return `The ledger had a problem${ref}. Try again in a minute.`;
      return data?.error ? `The ledger said: ${data.error}` : `The ledger answered ${status}.`;
  }
}

async function ledger(cfg, method, pathAndQuery, payload) {
  const answer = await ledgerRequest(cfg, method, pathAndQuery, payload);
  if (answer.status >= 200 && answer.status < 300) {
    const data = answer.data ?? {};
    // The ledger saw this key before, but only from an earlier try of this same command: it was made now.
    if (answer.unanswered && data.replayed) data.replayed = false;
    return data;
  }
  const err = new CliError(ledgerProblem(answer));
  err.unsure = Boolean(answer.unsure);
  err.code = answer.data?.code ?? null;
  throw err;
}

/** The public catalog (plan and pack names). Optional: null when it can't be read. */
async function catalog(cfg) {
  try {
    const res = await fetch(new URL("/v1/catalog", cfg.ledger), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

const accountView = (cfg, userId, entries) => ledger(cfg, "GET", `/v1/admin/account/${encodeURIComponent(userId)}?entries=${entries}`);

// ------------------------------------------------------------------------------------------------ Clerk

function needClerk(cfg) {
  if (!cfg.clerkKey) fail("Looking people up by email needs CLERK_SECRET_KEY in .env.local (Clerk dashboard > API keys). Use the user id instead.");
}

async function clerk(cfg, pathAndQuery) {
  let res;
  try {
    res = await fetch(new URL(`/v1${pathAndQuery}`, cfg.clerkApi), {
      headers: { Authorization: `Bearer ${cfg.clerkKey}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    fail("Can't reach Clerk right now. Try again, or use the user id.");
  }
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) fail("Clerk did not accept CLERK_SECRET_KEY from .env.local. Copy it again from the Clerk dashboard (API keys).");
  if (!res.ok) fail(`Clerk answered ${res.status}. Try again in a minute, or use the user id.`);
  return parseJson(await res.text());
}

const clerkUser = (cfg, userId) => clerk(cfg, `/users/${encodeURIComponent(userId)}`);

async function clerkUsersByEmail(cfg, email) {
  const exact = await clerk(cfg, `/users?email_address=${encodeURIComponent(email)}&limit=10`);
  return Array.isArray(exact) ? exact : [];
}

async function clerkSearch(cfg, text) {
  const found = await clerk(cfg, `/users?query=${encodeURIComponent(text)}&limit=10&order_by=-created_at`);
  return Array.isArray(found) ? found : [];
}

function primaryEmail(u) {
  const list = Array.isArray(u?.email_addresses) ? u.email_addresses : [];
  const primary = list.find((e) => e.id === u.primary_email_address_id) ?? list[0];
  return primary?.email_address ?? null;
}

function clerkLine(u) {
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ");
  const flags = [u.banned ? "BANNED in Clerk" : null, u.locked ? "LOCKED in Clerk" : null].filter(Boolean);
  return [
    `${primaryEmail(u) ?? "(no email)"}${name ? ` (${name})` : ""}`,
    `signed up ${day(u.created_at)}`,
    u.last_sign_in_at ? `last sign-in ${day(u.last_sign_in_at)}` : "never signed in",
    ...flags,
  ]
    .filter(Boolean)
    .join(", ");
}

/** A user id, or an email address looked up in Clerk (it must match exactly one account). */
async function resolveUser(cfg, arg) {
  if (!arg) fail("Say whose account: a user id (user_...) or their email address.", 2);
  if (USER_ID_RE.test(arg)) return { userId: arg, email: null };
  if (!EMAIL_RE.test(arg)) fail(`"${arg}" is not a user id (user_...) or an email address.`, 2);
  needClerk(cfg);
  const users = await clerkUsersByEmail(cfg, arg);
  if (users.length === 0) fail(`No account uses ${arg}. Try: node scripts/admin.mjs find ${arg}`);
  if (users.length > 1) {
    fail(`More than one account uses ${arg}:\n${users.map((u) => `  ${u.id}  ${clerkLine(u)}`).join("\n")}\nRun the command again with the user id.`);
  }
  return { userId: users[0].id, email: primaryEmail(users[0]) };
}

/** The account's email from Clerk when a key is set, else null (never fatal). */
async function emailOf(cfg, who) {
  if (who.email || !cfg.clerkKey) return who.email;
  try {
    const u = await clerkUser(cfg, who.userId);
    return u ? primaryEmail(u) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------ describing an account

const ELIGIBILITY = {
  pending: "not checked yet (checked on their next visit)",
  eligible: "yes",
  unverified: "no: their email address isn't verified",
  disposable: "no: a throwaway or relay email address",
  identity_reused: "no: another account already uses this email address",
  ip_limit: "no: too many new accounts from their network that day",
  blocked: "no: blocked (identity released, or banned in Clerk)",
};

/** "Starter pass" (the catalog's name), or the plan id when the catalog can't be read. */
function planName(cat, id) {
  const name = cat?.plans?.find((p) => p.id === id)?.name;
  return name ? `${name} pass` : (id ?? "pass");
}

/** "Starter pass" or "275 credits". */
function productName(cat, id) {
  if (cat?.plans?.some((p) => p.id === id)) return planName(cat, id);
  return cat?.topups?.find((p) => p.id === id)?.name ?? id ?? "?";
}

function detailOf(row) {
  return parseJson(row?.detail) ?? {};
}

/** Short status: "active" or why it is frozen. */
function statusText(account, view) {
  if (account.status !== "frozen") return "active";
  const parts = [];
  if (account.adminFrozen) {
    const freeze = (view?.log ?? []).find((r) => r.action === "freeze");
    const reason = freeze ? detailOf(freeze).reason : null;
    parts.push(`FROZEN by an admin${freeze ? ` on ${when(freeze.created_at)}` : ""}${reason ? `: "${reason}"` : ""}`);
  }
  const openDisputes = (view?.disputes ?? []).filter((d) => (d.status === "open" || d.status === "lost") && !d.cleared);
  if (openDisputes.length > 0 || account.frozenReason === "dispute") {
    parts.push(`FROZEN by a chargeback (${openDisputes.map((d) => d.status).join(", ") || "open"})`);
  }
  return parts.join("; ") || "FROZEN";
}

function balanceSummary(account) {
  return `${plural(account.balance.total, "credit")} to spend${account.balance.held ? `, ${num(account.balance.held)} held by running jobs` : ""}`;
}

/** One journal row in words: [what, details]. */
function entryWords(e, cat) {
  const meta = parseJson(e.meta) ?? {};
  const tool = e.tool ? ` (${e.tool})` : "";
  switch (e.kind) {
    case "daily":
      return ["Free daily credits", [meta.granted !== undefined ? `${num(meta.granted)} for the day` : null, e.forfeited ? `${num(e.forfeited)} unused expired` : null].filter(Boolean).join(", ")];
    case "topup":
      return [`Bought ${productName(cat, e.ref)}`, meta.paymentId ? `payment ${meta.paymentId}` : ""];
    case "plan":
      return [`Bought the ${planName(cat, e.ref)}`, [e.set_plan_until ? `pass until ${when(e.set_plan_until)}` : null, meta.paymentId ? `payment ${meta.paymentId}` : null].filter(Boolean).join(", ")];
    case "hold":
      return [`Run started${tool}`, `${num(e.d_held)} credits held`];
    case "capture":
      return [`Run finished${tool}`, `cost ${num(meta.cost ?? 0)}`];
    case "release":
      return [`Run stopped${tool}`, "credits given back"];
    case "expire":
      if (meta.reason === "plan_ended") return [`${planName(cat, e.ref)} ended`, `${num(e.forfeited)} unused pass credits expired`];
      return [`Run timed out${tool}`, "credits given back"];
    case "reversal": {
      const why = meta.reason === "dispute_lost" ? "Chargeback lost" : meta.reason === "refund" ? "Refund" : "Refund or chargeback";
      const short = meta.short ? `, ${num(meta.short)} already spent` : "";
      return [`${why}: credits taken back`, `${e.ref ? `payment ${e.ref}` : ""}${short}`];
    }
    case "adjust":
      return [`${e.d_topup >= 0 ? "Added" : "Removed"} by ${e.ref === "cli" ? "you (command line)" : e.ref ? `admin ${e.ref}` : "an admin"}`, meta.reason ? `"${meta.reason}"` : ""];
    default:
      return [e.kind, ""];
  }
}

function historyTable(entries, cat) {
  if (!entries?.length) return "  (nothing yet)";
  const lines = entries.map((e) => {
    const [what, details] = entryWords(e, cat);
    const parts = [
      e.d_daily ? `daily ${signed(e.d_daily)}` : null,
      e.d_plan ? `pass ${signed(e.d_plan)}` : null,
      e.d_topup ? `top-up ${signed(e.d_topup)}` : null,
    ].filter(Boolean);
    return [when(e.created_at), what, signed(e.d_daily + e.d_plan + e.d_topup), e.d_held ? signed(e.d_held) : "", [parts.length > 1 ? parts.join(", ") : null, details || null].filter(Boolean).join("; ")];
  });
  return table(["When (IST)", "What", "Change", "Held", "Details"], lines);
}

function paymentsTable(view, cat) {
  const payments = view.payments ?? [];
  if (payments.length === 0) return "  (none)";
  const orders = new Map((view.orders ?? []).map((o) => [o.id, o]));
  const lines = payments.slice(0, 5).map((p) => {
    const order = orders.get(p.order_row);
    const notes = [
      p.refund_status ? `refunded (${p.refund_status})` : null,
      p.dispute_status ? `chargeback ${p.dispute_status}` : null,
      p.flag ? `needs a manual refund (${p.flag.replace("_", " ")})` : null,
    ].filter(Boolean);
    return [when(p.created_at), rupees(p.amount_paise), order ? productName(cat, order.product_id) : "?", p.grants ? plural(p.credits, "credit") : "no credits", p.payment_id, notes.join(", ")];
  });
  return table(["When (IST)", "Paid", "For", "Gave", "Payment", "Notes"], lines);
}

function adminLogTable(view) {
  const log = view.log ?? [];
  if (log.length === 0) return "  (none)";
  const words = { freeze: "froze", unfreeze: "unfroze", unfreeze_override: "unfroze (chargeback freeze too)", identity_release: "released the email identity", eligibility_recheck: "asked for a recheck", adjust: "changed credits" };
  return table(
    ["When (IST)", "Who", "What"],
    log.slice(0, 5).map((r) => {
      const d = detailOf(r);
      const what = words[r.action] ?? r.action.replace(/_/g, " ");
      const extra = r.action === "adjust" ? ` ${signed(d.amount ?? 0)}` : "";
      return [when(r.created_at), r.actor === "cli" ? "you (command line)" : r.actor, `${what}${extra}${d.reason ? `: "${d.reason}"` : ""}`];
    }),
  );
}

function accountBlock(account, view, cat) {
  const now = Date.now();
  const b = account.balance;
  const s = account.stored;
  const daily = account.eligibility === "eligible" ? `${num(b.daily)} of ${num(cat?.dailyFreeCredits ?? 10)} left today (refilled at midnight, India time)` : `not given: ${ELIGIBILITY[account.eligibility]?.replace(/^no: /, "") ?? account.eligibility}`;
  const pass = s.planExpiresAt && s.planExpiresAt > now ? `${planName(cat, s.planId)}: ${plural(b.plan, "credit")} left, ends ${when(s.planExpiresAt)}` : "none";
  const holds = view?.activeHolds ?? [];
  return rows([
    ["Status", statusText(account, view)],
    ["Can spend", `${plural(b.total, "credit")}`],
    ["  daily", daily],
    ["  pass", pass],
    ["  top-up", `${plural(b.topup, "credit")} (never expire)`],
    ["Held", b.held ? `${plural(b.held, "credit")} by ${plural(holds.length, "running job")}` : "nothing"],
    ["Free daily credits", ELIGIBILITY[account.eligibility] ?? account.eligibility],
    ["Opened", when(account.createdAt)],
  ]);
}

function header(cfg, who, email) {
  const target = cfg.isDefaultLedger ? "" : `   [ledger ${cfg.ledger}]`;
  return `${who.userId}${email ? `  ${email}` : ""}${target}`;
}

const NO_ACCOUNT = "  No credits account yet: they have never opened the site while signed in.";

// ------------------------------------------------------------------------------------------------ commands

async function cmdFind(cfg, args) {
  const arg = args[0];
  if (!arg) fail("Usage: node scripts/admin.mjs find <email or user id>", 2);
  let users = [];
  let note = null;
  if (USER_ID_RE.test(arg)) {
    if (cfg.clerkKey) {
      const u = await clerkUser(cfg, arg);
      if (u) users = [u];
      else note = "Clerk has no user with this id (deleted, or from another Clerk instance).";
    } else note = "Add CLERK_SECRET_KEY to .env.local to see their email address too.";
    if (users.length === 0) users = [{ id: arg, missing: true }];
  } else if (EMAIL_RE.test(arg)) {
    needClerk(cfg);
    users = await clerkUsersByEmail(cfg, arg);
    if (users.length === 0) {
      users = await clerkSearch(cfg, arg);
      if (users.length === 0) fail(`No account uses ${arg}, and nothing close to it.`);
      note = `No account uses exactly ${arg}. Close matches:`;
    }
  } else {
    fail(`"${arg}" is not a user id (user_...) or an email address.`, 2);
  }
  if (!cfg.isDefaultLedger) console.log(`[ledger ${cfg.ledger}]`);
  if (note) console.log(note);
  for (const u of users) {
    const view = await accountView(cfg, u.id, 1);
    console.log(`\n${u.id}${u.missing ? "" : `  ${clerkLine(u)}`}`);
    if (!view.account) console.log(NO_ACCOUNT);
    else console.log(`  ${statusText(view.account, view)}; ${balanceSummary(view.account)}; free daily credits: ${ELIGIBILITY[view.account.eligibility] ?? view.account.eligibility}`);
  }
  if (users.length > 0) console.log(`\nMore: node scripts/admin.mjs show ${users.length === 1 ? users[0].id : "<user id>"}`);
}

async function cmdShow(cfg, args) {
  const who = await resolveUser(cfg, args[0]);
  const [view, cat, email] = await Promise.all([accountView(cfg, who.userId, 10), catalog(cfg), emailOf(cfg, who)]);
  console.log(header(cfg, who, email));
  if (!view.account) {
    console.log(NO_ACCOUNT);
    return;
  }
  console.log(accountBlock(view.account, view, cat));
  const holds = view.activeHolds ?? [];
  if (holds.length > 0) {
    console.log("\nRunning jobs");
    console.log(table(["Started (IST)", "Tool", "Held", "Lease ends"], holds.map((h) => [when(h.createdAt), h.tool, num(h.amount), when(h.expiresAt)])));
  }
  console.log("\nPayments (newest 5)");
  console.log(paymentsTable(view, cat));
  console.log("\nRecent changes (newest 10; more with: history)");
  console.log(historyTable(view.entries, cat));
  console.log("\nAdmin actions (newest 5)");
  console.log(adminLogTable(view));
}

async function cmdHistory(cfg, args) {
  const who = await resolveUser(cfg, args[0]);
  let count = 20;
  if (args[1] !== undefined) {
    count = Number(args[1]);
    if (!Number.isInteger(count) || count < 1 || count > MAX_HISTORY) fail(`count must be a whole number from 1 to ${MAX_HISTORY}.`, 2);
  }
  const [view, cat, email] = await Promise.all([accountView(cfg, who.userId, count), catalog(cfg), emailOf(cfg, who)]);
  console.log(header(cfg, who, email));
  if (!view.account) {
    console.log(NO_ACCOUNT);
    return;
  }
  console.log(`  ${statusText(view.account, view)}; ${balanceSummary(view.account)}\n`);
  console.log(historyTable(view.entries, cat));
  if ((view.entries ?? []).length === count && count < MAX_HISTORY) console.log(`\n  Older changes: node scripts/admin.mjs history ${who.userId} ${Math.min(MAX_HISTORY, count * 2)}`);
}

/** Asks "y/N" on the terminal (or reads one line from a pipe). --yes answers for you. */
async function confirm(cfg, question) {
  if (cfg.yes) return true;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  const answer = await new Promise((resolve) => {
    let answered = false;
    rl.question(`${question} [y/N] `, (a) => {
      answered = true;
      resolve(a);
    });
    rl.on("close", () => {
      if (!answered) {
        process.stdout.write("\n");
        resolve("");
      }
    });
  });
  rl.close();
  return /^\s*y(es)?\s*$/i.test(answer);
}

function changeKey(cfg) {
  if (cfg.key !== null) {
    if (!KEY_RE.test(cfg.key)) fail("--key must be 8 to 80 letters, digits or . _ : - characters.", 2);
    return cfg.key;
  }
  return `cli-${Date.now().toString(36)}-${crypto.randomBytes(5).toString("hex")}`;
}

/** Sends one change. When no answer came back, says how to retry it safely. */
async function change(cfg, pathName, payload) {
  try {
    return await ledger(cfg, "POST", pathName, payload);
  } catch (err) {
    if (err instanceof CliError && err.unsure) {
      err.message += `\nIt may or may not have been made. To finish it safely, run the same command again with --key ${payload.key}\n(a change with a key that was already used is not made twice).`;
    }
    throw err;
  }
}

function reasonArg(raw, usage) {
  const reason = String(raw ?? "").trim();
  if (!reason) fail(usage, 2);
  if (reason.length < 3 || reason.length > 200) fail("The reason must be 3 to 200 characters.", 2);
  return reason;
}

async function cmdAdjust(cfg, args, sign) {
  const usage = `Usage: node scripts/admin.mjs ${sign > 0 ? "add" : "remove"} <user> <credits> "<reason>"`;
  if (args.length < 3) fail(usage, 2);
  if (args.length > 3) fail(`Put the reason in quotes. ${usage}`, 2);
  const credits = Number(args[1]);
  if (!Number.isInteger(credits) || credits < 1 || credits > MAX_ADJUST) fail(`credits must be a whole number from 1 to ${num(MAX_ADJUST)}.`, 2);
  const reason = reasonArg(args[2], usage);
  const key = changeKey(cfg);
  const who = await resolveUser(cfg, args[0]);
  const [view, email] = await Promise.all([accountView(cfg, who.userId, 1), emailOf(cfg, who)]);
  console.log(header(cfg, who, email));
  if (view.account) console.log(`  Now: ${balanceSummary(view.account)} (top-up ${num(view.account.balance.topup)})`);
  else console.log(`${NO_ACCOUNT}${sign > 0 ? " Adding credits opens one." : ""}`);
  if (sign < 0) {
    const topup = view.account?.balance.topup ?? 0;
    if (credits > topup) {
      fail(`They have ${plural(topup, "top-up credit")}, so at most ${num(topup)} can be removed. Daily and pass credits can't be removed here. Nothing changed.`);
    }
  }
  const verb = sign > 0 ? `Add ${plural(credits, "top-up credit")} to` : `Remove ${plural(credits, "top-up credit")} from`;
  if (!(await confirm(cfg, `${verb} ${email ?? who.userId}? Reason: "${reason}".`))) {
    console.log("Nothing changed.");
    return;
  }
  const res = await change(cfg, "/v1/admin/adjust", { userId: who.userId, amount: sign * credits, reason, key });
  if (res.replayed) console.log("Already done earlier with this key; nothing changed now.");
  else console.log(`Done: ${sign > 0 ? "added" : "removed"} ${plural(credits, "credit")}.`);
  console.log(`  Now: ${balanceSummary(res.account)} (top-up ${num(res.account.balance.topup)})`);
}

async function cmdFreeze(cfg, args) {
  const usage = 'Usage: node scripts/admin.mjs freeze <user> "<reason>"';
  if (args.length < 2) fail(usage, 2);
  if (args.length > 2) fail(`Put the reason in quotes. ${usage}`, 2);
  const reason = reasonArg(args[1], usage);
  const key = changeKey(cfg);
  const who = await resolveUser(cfg, args[0]);
  const [view, email] = await Promise.all([accountView(cfg, who.userId, 1), emailOf(cfg, who)]);
  console.log(header(cfg, who, email));
  if (view.account) console.log(`  Now: ${statusText(view.account, view)}; ${balanceSummary(view.account)}`);
  else console.log(`${NO_ACCOUNT} Freezing opens one, frozen.`);
  if (view.account?.adminFrozen) {
    console.log("Already frozen by an admin. Nothing changed.");
    return;
  }
  console.log("  While frozen they can't start paid runs or buy credits. Free tools keep working (they run in the browser).");
  if (!(await confirm(cfg, `Freeze ${email ?? who.userId}? Reason: "${reason}".`))) {
    console.log("Nothing changed.");
    return;
  }
  const res = await change(cfg, "/v1/admin/freeze", { userId: who.userId, reason, key });
  console.log(res.replayed ? "Already done earlier with this key; nothing changed now." : "Done: frozen.");
  console.log(`  Now: ${statusText(res.account, null)}`);
}

async function cmdUnfreeze(cfg, args, clearDisputes) {
  if (args.length !== 1) fail("Usage: node scripts/admin.mjs unfreeze <user> [--clear-disputes]", 2);
  const key = changeKey(cfg);
  const who = await resolveUser(cfg, args[0]);
  const [view, email] = await Promise.all([accountView(cfg, who.userId, 1), emailOf(cfg, who)]);
  console.log(header(cfg, who, email));
  if (!view.account) {
    console.log(NO_ACCOUNT);
    return;
  }
  console.log(`  Now: ${statusText(view.account, view)}`);
  const disputeFrozen = (view.disputes ?? []).some((d) => (d.status === "open" || d.status === "lost") && !d.cleared);
  if (!view.account.adminFrozen && !(clearDisputes && disputeFrozen)) {
    console.log(
      disputeFrozen
        ? "Frozen by a chargeback, not by an admin. Check it in the Razorpay dashboard first; to lift it, run this again with --clear-disputes."
        : "Not frozen by an admin. Nothing to do.",
    );
    return;
  }
  const what = clearDisputes && disputeFrozen ? "Unfreeze (your freeze and the chargeback freeze)" : "Unfreeze";
  if (!(await confirm(cfg, `${what} ${email ?? who.userId}?`))) {
    console.log("Nothing changed.");
    return;
  }
  const res = await change(cfg, "/v1/admin/unfreeze", { userId: who.userId, key, ...(clearDisputes ? { clearDisputes: true } : {}) });
  console.log(res.replayed ? "Already done earlier with this key; nothing changed now." : "Done: unfrozen.");
  console.log(`  Now: ${statusText(res.account, null)}`);
  if (res.account.status === "frozen" && res.account.frozenReason === "dispute") {
    console.log("  Still frozen by a chargeback. Once you've checked it, run this again with --clear-disputes.");
  }
}

async function cmdReleaseIdentity(cfg, args) {
  if (args.length !== 1) fail("Usage: node scripts/admin.mjs release-identity <user>", 2);
  const key = changeKey(cfg);
  const who = await resolveUser(cfg, args[0]);
  const [view, email] = await Promise.all([accountView(cfg, who.userId, 1), emailOf(cfg, who)]);
  console.log(header(cfg, who, email));
  if (!view.account) {
    console.log(NO_ACCOUNT);
    return;
  }
  console.log(`  Free daily credits now: ${ELIGIBILITY[view.account.eligibility] ?? view.account.eligibility}`);
  console.log("  Their email address is freed for free daily credits on another account; this account never gets them again.");
  console.log("  Credits, passes and purchase records stay as they are.");
  if (!(await confirm(cfg, `Release the email identity of ${email ?? who.userId}?`))) {
    console.log("Nothing changed.");
    return;
  }
  const res = await change(cfg, "/v1/admin/identity/release", { userId: who.userId, key });
  console.log(res.replayed ? "Already done earlier with this key; nothing changed now." : "Done: released.");
  console.log(`  Free daily credits now: ${ELIGIBILITY[res.account.eligibility] ?? res.account.eligibility}`);
}

async function cmdRecheck(cfg, args) {
  if (args.length !== 1) fail("Usage: node scripts/admin.mjs recheck <user>", 2);
  const key = changeKey(cfg);
  const who = await resolveUser(cfg, args[0]);
  const [view, email] = await Promise.all([accountView(cfg, who.userId, 1), emailOf(cfg, who)]);
  console.log(header(cfg, who, email));
  if (!view.account) {
    console.log(NO_ACCOUNT);
    return;
  }
  console.log(`  Free daily credits now: ${ELIGIBILITY[view.account.eligibility] ?? view.account.eligibility}`);
  if (view.account.eligibility === "eligible") {
    console.log("They already get free daily credits. Nothing to recheck.");
    return;
  }
  if (!(await confirm(cfg, `Check the free daily credits of ${email ?? who.userId} again on their next visit?`))) {
    console.log("Nothing changed.");
    return;
  }
  const res = await change(cfg, "/v1/admin/recheck", { userId: who.userId, key });
  console.log(res.replayed ? "Already done earlier with this key; nothing changed now." : "Done: they are checked again the next time they open the site.");
  console.log(`  Free daily credits now: ${ELIGIBILITY[res.account.eligibility] ?? res.account.eligibility}`);
}

// ------------------------------------------------------------------------------------------------ main

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command, ...rest] = args._;
  if (args.help || !command || command === "help") {
    console.log(USAGE);
    return;
  }
  const commands = {
    find: (cfg) => cmdFind(cfg, rest),
    show: (cfg) => cmdShow(cfg, rest),
    history: (cfg) => cmdHistory(cfg, rest),
    add: (cfg) => cmdAdjust(cfg, rest, 1),
    remove: (cfg) => cmdAdjust(cfg, rest, -1),
    freeze: (cfg) => cmdFreeze(cfg, rest),
    unfreeze: (cfg) => cmdUnfreeze(cfg, rest, args.clearDisputes),
    "release-identity": (cfg) => cmdReleaseIdentity(cfg, rest),
    recheck: (cfg) => cmdRecheck(cfg, rest),
  };
  const run = commands[command];
  if (!run) fail(`Unknown command "${command}". Run "node scripts/admin.mjs" for the list.`, 2);
  if (args.clearDisputes && command !== "unfreeze") fail("--clear-disputes only goes with unfreeze.", 2);
  await run(loadConfig(args));
}

main().catch((err) => {
  if (err instanceof CliError) {
    console.error(err.message);
    process.exitCode = err.exitCode;
  } else {
    // Unexpected: the message only (no stack with values in it).
    console.error(`Something went wrong: ${err?.message ?? err}`);
    process.exitCode = 1;
  }
});
