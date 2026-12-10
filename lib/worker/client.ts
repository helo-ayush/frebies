"use client";

import { hasClerkPublishableKey } from "@/lib/auth/clerk-config";

/**
 * The browser talks to the media worker (Hugging Face Space) directly; the site itself is plain files.
 *
 * `apiFetch("/api/...")` sends the call to the worker with the worker's own short-lived token. The token
 * comes from `POST /api/session`, where a signed-in user trades their Clerk session for it. Nobody else
 * gets one: with no signed-in user (or when the sign-in cannot be checked) `apiFetch` answers
 * 401 AUTH_REQUIRED itself and the worker is not called at all.
 */

export const WORKER_URL = (process.env.NEXT_PUBLIC_WORKER_URL || "https://helo-ayush-compiler3.hf.space").replace(
  /\/+$/,
  "",
);

/** Sent with every request that starts a job, so a request sent twice still starts it once. */
export const IDEMPOTENCY_HEADER = "Idempotency-Key";

/** A sleeping Space answers with an error page (or no CORS) until it is up; these waits ride that out. */
const WAKE_WAITS_MS = [2000, 4000, 8000, 12000];

type WorkerSession = { token: string; expiresAt: number; ownerId: string; key: string };

type ClerkLike = {
  loaded?: boolean;
  user?: { id: string } | null;
  session?: { getToken: () => Promise<string | null> } | null;
};

/** A worker token, or the reply to give instead (401 when nobody is signed in, the worker's own error otherwise). */
type SessionResult = { session: WorkerSession } | { failure: Response };

let cached: WorkerSession | null = null;
let pending: { key: string; promise: Promise<SessionResult> } | null = null;

function clerk(): ClerkLike | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { Clerk?: ClerkLike }).Clerk ?? null;
}

async function clerkReady(): Promise<ClerkLike | null> {
  if (!hasClerkPublishableKey()) return null;
  for (let i = 0; i < 50; i += 1) {
    const c = clerk();
    if (c?.loaded) return c;
    await new Promise((r) => setTimeout(r, 100));
  }
  return clerk();
}

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** What every worker call returns when nobody is signed in. Nothing is sent to the worker. */
export function authRequiredResponse(): Response {
  return jsonResponse(401, { error: "Sign in to use this tool.", code: "AUTH_REQUIRED" });
}

function serverBusy(message = "The media server is starting up. Try again in a minute."): Response {
  return jsonResponse(503, { error: message, code: "WORKER_UNAVAILABLE" });
}

function abortError(): DOMException {
  return new DOMException("The request was stopped.", "AbortError");
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The wait a reply asks for in its Retry-After header (at most 60 s), or 0. */
function retryAfterMs(res: Response | null): number {
  const seconds = Number(res?.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 60) * 1000 : 0;
}

/**
 * fetch() that waits for a sleeping or restarting Space instead of failing at once. Every retry sends the
 * same request again, headers included, so a job request keeps its Idempotency-Key.
 *
 * The worker's own JSON 503 is a final answer (a service it relies on is down, or a run timed out), and
 * sending the request again would only repeat that work. The exception is a 503 that says when to come
 * back (Retry-After, as with BUSY): that one is sent again after the wait it asks for.
 */
async function fetchWorker(url: string, init: RequestInit): Promise<Response> {
  const replayable = !(init.body instanceof ReadableStream);
  for (let attempt = 0; ; attempt += 1) {
    let res: Response | null = null;
    try {
      res = await fetch(url, init);
    } catch (err) {
      // A stopped request stays stopped: no retries.
      if (init.signal?.aborted) throw err;
      res = null;
    }
    const json = Boolean(res && (res.headers.get("content-type") || "").includes("application/json"));
    const askedWait = retryAfterMs(res);
    const retry =
      !res || res.status === 502 || res.status === 504 || (res.status === 503 && (!json || askedWait > 0));
    if (!retry) return res!;
    if (!replayable || attempt >= WAKE_WAITS_MS.length) {
      if (res && json) return res;
      return serverBusy();
    }
    await wait(Math.max(WAKE_WAITS_MS[attempt], askedWait), init.signal);
  }
}

/** The signed-in Clerk user, or null. Never a guest: guests have no business with the worker. */
async function signedInUser(): Promise<{ userId: string; key: string; getToken: () => Promise<string | null> } | null> {
  const c = await clerkReady();
  const userId = c?.user?.id ?? null;
  const session = c?.session ?? null;
  if (!userId || !session) return null;
  return { userId, key: `user:${userId}`, getToken: () => session.getToken() };
}

/**
 * The signed-in Clerk user's id and a current session token, or null when nobody is signed in or the token
 * cannot be had. The credit ledger (lib/billing/ledger-browser.ts) is called with this same token.
 */
export async function getClerkSessionToken(): Promise<{ userId: string; token: string } | null> {
  const who = await signedInUser();
  if (!who) return null;
  const token = await who.getToken().catch(() => null);
  return token ? { userId: who.userId, token } : null;
}

async function workerSession(force = false): Promise<SessionResult> {
  const who = await signedInUser();
  if (!who) {
    cached = null;
    return { failure: authRequiredResponse() };
  }
  if (!force && cached && cached.key === who.key && cached.expiresAt - Date.now() > 5 * 60_000) {
    return { session: cached };
  }
  if (pending && pending.key === who.key) return pending.promise;

  const promise: Promise<SessionResult> = (async () => {
    // A sign-in that cannot be proven is treated as no sign-in.
    const clerkToken = await who.getToken().catch(() => null);
    if (!clerkToken) return { failure: authRequiredResponse() };

    const res = await fetchWorker(`${WORKER_URL}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${clerkToken}` },
      body: "{}",
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) return { failure: authRequiredResponse() };
    if (!res.ok) return { failure: res };

    const data = (await res.json().catch(() => null)) as {
      token?: string;
      expiresAt?: number;
      ownerId?: string;
      isAuthenticated?: boolean;
    } | null;
    // The worker must agree that this is the signed-in user, and the same one the page shows.
    if (
      !data?.token ||
      !data.expiresAt ||
      data.isAuthenticated !== true ||
      (data.ownerId !== undefined && data.ownerId !== who.key)
    ) {
      return { failure: authRequiredResponse() };
    }
    cached = { token: data.token, expiresAt: data.expiresAt, ownerId: data.ownerId ?? who.key, key: who.key };
    return { session: cached };
  })().finally(() => {
    if (pending?.promise === promise) pending = null;
  });
  pending = { key: who.key, promise };
  return promise;
}

/** The worker token for the signed-in user, or null when nobody is signed in or the sign-in is not accepted. */
export async function getWorkerSession(force = false): Promise<WorkerSession | null> {
  const result = await workerSession(force);
  return "session" in result ? result.session : null;
}

/**
 * Calls a worker route (`/api/...`) as the signed-in user. Other URLs go to plain fetch().
 * With nobody signed in it returns 401 `{ code: "AUTH_REQUIRED" }` without calling the worker.
 */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  if (!input.startsWith("/api/")) return fetch(input, init);
  const url = `${WORKER_URL}${input}`;

  const first = await workerSession();
  if ("failure" in first) return first.failure;

  const headers = new Headers(init.headers);
  headers.set("x-worker-token", first.session.token);
  let res = await fetchWorker(url, { ...init, headers });
  if (res.status === 401) {
    // The token may have run out: get a new one once and send the same request again.
    const fresh = await workerSession(true);
    if ("failure" in fresh) return fresh.failure;
    headers.set("x-worker-token", fresh.session.token);
    res = await fetchWorker(url, { ...init, headers });
  }
  return res;
}

/**
 * A new Idempotency-Key. Make one per click on a run button and send it with that run's request: the
 * worker then starts the job once, however many times the request is sent.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `init` with the Idempotency-Key header added. */
export function withIdempotencyKey(init: RequestInit, key: string): RequestInit {
  const headers = new Headers(init.headers);
  headers.set(IDEMPOTENCY_HEADER, key);
  return { ...init, headers };
}

/**
 * The most credits the person agreed to for a run: the price the page showed. The worker never charges more:
 * when its own price is higher it answers 409 PRICE_CHANGED `{ required, maxCredits }` without holding
 * anything or starting the run, and the page shows the new price and asks again. It can only lower the
 * ceiling; the worker always sets the price itself.
 */
export const MAX_CREDITS_HEADER = "X-Max-Credits";

/** `init` with the run's price ceiling (whole credits, 0 for a run shown as free) added. */
export function withMaxCredits(init: RequestInit, credits: number): RequestInit {
  if (!Number.isInteger(credits) || credits < 0) return init;
  const headers = new Headers(init.headers);
  headers.set(MAX_CREDITS_HEADER, String(credits));
  return { ...init, headers };
}

/** A preset voice's sample, served as a plain file with the site. */
export function voiceSampleUrl(voiceId: string): string {
  return `/voices/${encodeURIComponent(voiceId)}.wav`;
}
