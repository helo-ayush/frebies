"use client";

/**
 * The browser talks to the media worker (Hugging Face Space) directly; the site itself is plain files.
 *
 * `apiFetch("/api/...")` sends the call to the worker with the worker's own short-lived token. The
 * token comes from `POST /api/session`: a signed-in user trades their Clerk session for it, a visitor
 * who is not signed in gets a guest token for a guest id kept in this browser.
 */

export const WORKER_URL = (process.env.NEXT_PUBLIC_WORKER_URL || "https://helo-ayush-compiler3.hf.space").replace(
  /\/+$/,
  "",
);

const GUEST_KEY = "frebies_guest_id";
/** A sleeping Space answers with an error page (or no CORS) until it is up; these waits ride that out. */
const WAKE_WAITS_MS = [2000, 4000, 8000, 12000];

type WorkerSession = { token: string; expiresAt: number; ownerId: string; key: string };

type ClerkLike = {
  loaded?: boolean;
  user?: { id: string } | null;
  session?: { getToken: () => Promise<string | null> } | null;
};

let cached: WorkerSession | null = null;
let pending: Promise<WorkerSession | null> | null = null;

function clerk(): ClerkLike | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { Clerk?: ClerkLike }).Clerk ?? null;
}

async function clerkReady(): Promise<ClerkLike | null> {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) return null;
  for (let i = 0; i < 50; i += 1) {
    const c = clerk();
    if (c?.loaded) return c;
    await new Promise((r) => setTimeout(r, 100));
  }
  return clerk();
}

function guestId(): string {
  try {
    const existing = window.localStorage.getItem(GUEST_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const fresh = crypto.randomUUID().replace(/-/g, "");
    window.localStorage.setItem(GUEST_KEY, fresh);
    return fresh;
  } catch {
    return "";
  }
}

function serverBusy(message = "The media server is starting up. Try again in a minute."): Response {
  return new Response(JSON.stringify({ error: message, code: "WORKER_UNAVAILABLE" }), {
    status: 503,
    headers: { "content-type": "application/json" },
  });
}

/** fetch() that waits for a sleeping or restarting Space instead of failing at once. */
async function fetchWorker(url: string, init: RequestInit): Promise<Response> {
  const replayable = !(init.body instanceof ReadableStream);
  for (let attempt = 0; ; attempt += 1) {
    let res: Response | null = null;
    try {
      res = await fetch(url, init);
    } catch {
      res = null;
    }
    const retry = !res || res.status === 502 || res.status === 503 || res.status === 504;
    if (!retry) return res!;
    if (!replayable || attempt >= WAKE_WAITS_MS.length) {
      if (res && (res.headers.get("content-type") || "").includes("application/json")) return res;
      return serverBusy();
    }
    await new Promise((r) => setTimeout(r, WAKE_WAITS_MS[attempt]));
  }
}

/** The worker token for whoever is using the page now (a signed-in user, or this browser's guest id). */
export async function getWorkerSession(force = false): Promise<WorkerSession | null> {
  const c = await clerkReady();
  const userId = c?.user?.id ?? null;
  const key = userId ? `user:${userId}` : "guest";
  if (!force && cached && cached.key === key && cached.expiresAt - Date.now() > 5 * 60_000) return cached;
  if (pending) return pending;
  pending = (async () => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (userId && c?.session) {
      const clerkToken = await c.session.getToken().catch(() => null);
      if (clerkToken) headers.Authorization = `Bearer ${clerkToken}`;
    }
    const res = await fetchWorker(`${WORKER_URL}/api/session`, {
      method: "POST",
      headers,
      body: JSON.stringify({ guestId: guestId() }),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { token?: string; expiresAt?: number; ownerId?: string } | null;
    if (!data?.token || !data.expiresAt) return null;
    cached = { token: data.token, expiresAt: data.expiresAt, ownerId: data.ownerId || key, key };
    return cached;
  })().finally(() => {
    pending = null;
  });
  return pending;
}

/** Calls a worker route (`/api/...`) as the current user. Other URLs go to plain fetch(). */
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  if (!input.startsWith("/api/")) return fetch(input, init);
  const url = `${WORKER_URL}${input}`;
  const session = await getWorkerSession();
  const headers = new Headers(init.headers);
  if (session) headers.set("x-worker-token", session.token);
  let res = await fetchWorker(url, { ...init, headers });
  if (res.status === 401 && session) {
    const fresh = await getWorkerSession(true);
    if (fresh) {
      headers.set("x-worker-token", fresh.token);
      res = await fetchWorker(url, { ...init, headers });
    }
  }
  return res;
}

/** A preset voice's sample, served as a plain file with the site. */
export function voiceSampleUrl(voiceId: string): string {
  return `/voices/${encodeURIComponent(voiceId)}.wav`;
}
