import { studioAuthHeaders } from "@/lib/gpu/studio-auth";

export type GpuStudioHardware = {
  device: string;
  total_gb: number;
  used_gb: number;
  free_gb: number;
};

export type GpuStudioStatusSnapshot = {
  state: "ready" | "booting" | "sleeping" | "error";
  warmupState: "ready" | "loading" | "error";
  proUpscalerReady: boolean;
  proUpscalerStep: string;
  modelsLoaded: string[];
  vocalModelsLoaded: string[];
  hardware: GpuStudioHardware | null;
  bootElapsedMs: number;
  checkedAt: number;
  lastError: string | null;
  /** Jobs waiting or running for this tool (filled in by the job managers). */
  queueLength?: number;
  /** Rough wait before a new job would start, in seconds (filled in by the job managers). */
  estimatedWaitSec?: number;
};

type RemoteHealthPayload = {
  status?: string;
  warmup?: { state?: string; error?: string | null };
  pro_upscaler?: {
    id?: string;
    status?: string;
    step?: string;
    loaded?: boolean;
    error?: string | null;
  };
  models_loaded?: Array<string | { id?: string; precision?: string }>;
  vocal_models_available?: string[];
  vocal_models_loaded?: string[];
  hardware?: {
    device?: string;
    total_gb?: number;
    used_gb?: number;
    free_gb?: number;
  };
};

type RemoteStudioPlatformPayload = {
  data?: {
    status?: string;
    runtime?: { status?: string };
  };
};

const DEFAULT_STUDIO_SLUG = "helo-ayush/Upscaler_VocalSeperator";
const DEFAULT_STUDIO_URL = "https://studio-helo-ayush-upscaler-vocalseperator.api-inference.modelscope.ai";
const CACHE_TTL_MS = 6_000;
/** Even a forced status check reuses a snapshot this fresh, so status polling cannot flood the studio. */
const FORCE_MIN_INTERVAL_MS = 2_000;
const WAKE_DEBOUNCE_MS = 120_000;

export function getGpuStudioBaseUrl(): string {
  return (
    process.env.MODELSCOPE_VOCAL_SEPARATOR_URL ||
    process.env.MODELSCOPE_UPSCALER_URL ||
    DEFAULT_STUDIO_URL
  ).replace(/\/+$/, "");
}

export function getModelScopeApiToken(): string {
  return (process.env.MODELSCOPE_API_TOKEN || process.env.MODELSCOPE_API_KEY || "").trim();
}

export function getModelScopeOpenApiEndpoint(): string {
  return (process.env.MODELSCOPE_OPENAPI_ENDPOINT || "https://www.modelscope.ai").replace(/\/+$/, "");
}

export function getGpuStudioSlug(): string {
  return (
    process.env.MODELSCOPE_VOCAL_SEPARATOR_STUDIO ||
    process.env.MODELSCOPE_UPSCALER_STUDIO ||
    DEFAULT_STUDIO_SLUG
  ).trim();
}

/**
 * Headers for every request to the GPU studio app itself (health, upscale, separate, uploads, Qwen):
 * the ModelScope token plus our shared studio key.
 */
export function buildGpuStudioAuthHeaders(): Record<string, string> {
  return { ...buildModelScopeOpenApiHeaders(), ...studioAuthHeaders() };
}

/**
 * Headers for ModelScope's own control-plane API (studio status and /deploy on www.modelscope.ai).
 * That API never reaches the studio app, so it gets the ModelScope token only, not the studio key.
 */
function buildModelScopeOpenApiHeaders(): Record<string, string> {
  const token = getModelScopeApiToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * The status view for non-admins: ready/booting/sleeping and timing only. Hardware, loaded models,
 * the studio's step text and any error text (which can name hosts) need the detailed view.
 */
export function toPublicGpuStudioStatus(snap: GpuStudioStatusSnapshot): GpuStudioStatusSnapshot {
  return {
    state: snap.state,
    warmupState: snap.warmupState,
    proUpscalerReady: snap.proUpscalerReady,
    proUpscalerStep: snap.proUpscalerReady ? "ready" : snap.state === "sleeping" ? "sleeping" : "loading",
    modelsLoaded: [],
    vocalModelsLoaded: [],
    hardware: null,
    bootElapsedMs: snap.bootElapsedMs,
    checkedAt: snap.checkedAt,
    lastError: null,
    ...(snap.queueLength !== undefined ? { queueLength: snap.queueLength } : {}),
    ...(snap.estimatedWaitSec !== undefined ? { estimatedWaitSec: snap.estimatedWaitSec } : {}),
  };
}

let cachedSnapshot: GpuStudioStatusSnapshot | null = null;
let lastCheckedAt = 0;
let lastWakeAt = 0;
let bootStartedAt: number | null = null;
let statusInFlight: Promise<GpuStudioStatusSnapshot> | null = null;
let statusInFlightWakes = false;

async function fetchJsonSafe<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data: T | null; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    const text = await res.text().catch(() => "");
    let data: T | null = null;
    try {
      data = text ? (JSON.parse(text) as T) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, text };
  } catch (err) {
    const reason = controller.signal.aborted ? `no answer in ${timeoutMs / 1000}s` : (err as Error)?.message || "request failed";
    return { ok: false, status: 0, data: null, text: reason };
  } finally {
    clearTimeout(timer);
  }
}

async function triggerStudioDeploy(): Promise<void> {
  const now = Date.now();
  if (now - lastWakeAt < WAKE_DEBOUNCE_MS) return;
  const token = getModelScopeApiToken();
  if (!token) return;
  const [owner, repo] = getGpuStudioSlug().split("/");
  if (!owner || !repo) return;

  lastWakeAt = now;
  if (!bootStartedAt) bootStartedAt = now;
  await fetchJsonSafe(
    `${getModelScopeOpenApiEndpoint()}/openapi/v1/studios/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/deploy`,
    { method: "POST", headers: buildModelScopeOpenApiHeaders() },
    15_000,
  );
}

async function pollOnce(wakeIfDown: boolean): Promise<GpuStudioStatusSnapshot> {
  const now = Date.now();
  const headers = buildGpuStudioAuthHeaders();
  const baseUrl = getGpuStudioBaseUrl();

  const health = await fetchJsonSafe<RemoteHealthPayload>(
    `${baseUrl}/health`,
    { method: "GET", headers },
    9_000,
  );

  if (health.ok && health.data && health.data.status === "online") {
    const warmupRaw = (health.data.warmup?.state || "ready").toLowerCase();
    const warmupState: GpuStudioStatusSnapshot["warmupState"] =
      warmupRaw === "error" ? "error" : warmupRaw === "loading" ? "loading" : "ready";

    const proLoaded = Boolean(
      health.data.pro_upscaler?.loaded === true || health.data.pro_upscaler?.status === "ready",
    );
    const proStep = health.data.pro_upscaler?.step || (proLoaded ? "ready" : "loading");
    const modelsLoaded = (health.data.models_loaded || [])
      .map((item) => (typeof item === "string" ? item : item?.id || ""))
      .filter(Boolean);
    const vocalModelsLoaded = (health.data.vocal_models_loaded || []).filter(Boolean);

    const isReady = warmupState === "ready";
    if (isReady) {
      bootStartedAt = null;
    } else if (!bootStartedAt) {
      bootStartedAt = now;
    }

    const hw = health.data.hardware;
    const hardware: GpuStudioHardware | null =
      hw && typeof hw.device === "string"
        ? {
            device: hw.device,
            total_gb: Number(hw.total_gb ?? 0),
            used_gb: Number(hw.used_gb ?? 0),
            free_gb: Number(hw.free_gb ?? 0),
          }
        : null;

    const snap: GpuStudioStatusSnapshot = {
      state: isReady ? "ready" : warmupState === "error" ? "error" : "booting",
      warmupState,
      proUpscalerReady: proLoaded,
      proUpscalerStep: proStep,
      modelsLoaded,
      vocalModelsLoaded,
      hardware,
      bootElapsedMs: bootStartedAt ? Math.max(0, now - bootStartedAt) : 0,
      checkedAt: now,
      lastError: health.data.warmup?.error || health.data.pro_upscaler?.error || null,
    };
    cachedSnapshot = snap;
    lastCheckedAt = now;
    return snap;
  }

  // Say why the studio's /health check failed (HTTP code or timeout), so a stuck "Starting the server" can be traced.
  // This text names the host: it goes to the logs and the admin-only detailed status, never to users.
  const healthFailure = `GPU studio health check (${new URL(baseUrl).host}): ${health.status ? `HTTP ${health.status}` : "no response"} ${health.text.slice(0, 160).replace(/\s+/g, " ")}`.trim();
  console.warn(`[gpu-studio] ${healthFailure}`);

  // Check ModelScope platform API to distinguish sleeping vs building/deploying
  let platformStatus = "";
  const token = getModelScopeApiToken();
  const [owner, repo] = getGpuStudioSlug().split("/");
  if (token && owner && repo) {
    const meta = await fetchJsonSafe<RemoteStudioPlatformPayload>(
      `${getModelScopeOpenApiEndpoint()}/openapi/v1/studios/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { method: "GET", headers: buildModelScopeOpenApiHeaders() },
      8_000,
    );
    platformStatus = (
      meta.data?.data?.runtime?.status ||
      meta.data?.data?.status ||
      ""
    ).toLowerCase();
  }

  const isActiveBoot =
    platformStatus === "building" ||
    platformStatus === "deploying" ||
    platformStatus === "running" ||
    platformStatus === "starting";

  if (wakeIfDown && !isActiveBoot) {
    await triggerStudioDeploy();
  } else if (wakeIfDown && !bootStartedAt) {
    bootStartedAt = now;
  }

  const state: GpuStudioStatusSnapshot["state"] = isActiveBoot
    ? "booting"
    : wakeIfDown
      ? "booting"
      : "sleeping";

  if (state === "booting" && !bootStartedAt) {
    bootStartedAt = now;
  }

  const snap: GpuStudioStatusSnapshot = {
    state,
    warmupState: "loading",
    proUpscalerReady: false,
    proUpscalerStep: state === "sleeping" ? "sleeping" : "booting",
    modelsLoaded: [],
    vocalModelsLoaded: [],
    hardware: null,
    bootElapsedMs: bootStartedAt ? Math.max(0, now - bootStartedAt) : 0,
    checkedAt: now,
    lastError: isActiveBoot || wakeIfDown ? `${healthFailure} (platform: ${platformStatus || "unknown"})` : null,
  };
  cachedSnapshot = snap;
  lastCheckedAt = now;
  return snap;
}

/**
 * Full studio status (internal; includes hardware and error text). Callers that answer users should pass
 * the result through toPublicGpuStudioStatus unless the caller is an admin.
 */
export async function getGpuStudioStatus(opts?: {
  wakeIfDown?: boolean;
  force?: boolean;
}): Promise<GpuStudioStatusSnapshot> {
  const now = Date.now();
  const freshFor = opts?.force ? FORCE_MIN_INTERVAL_MS : CACHE_TTL_MS;
  if (cachedSnapshot && now - lastCheckedAt < freshFor) {
    if (opts?.wakeIfDown && cachedSnapshot.state === "sleeping") {
      // Fall through to wake the sleeping studio
    } else {
      return {
        ...cachedSnapshot,
        bootElapsedMs: bootStartedAt ? Math.max(0, now - bootStartedAt) : 0,
      };
    }
  }

  // Join a check that is already running, even when forced. Only a wake request starts its own
  // check, and only if the running one would not wake the studio.
  const wake = Boolean(opts?.wakeIfDown);
  if (statusInFlight && (statusInFlightWakes || !wake)) {
    return statusInFlight;
  }

  const poll = pollOnce(wake).finally(() => {
    if (statusInFlight === poll) {
      statusInFlight = null;
      statusInFlightWakes = false;
    }
  });
  statusInFlight = poll;
  statusInFlightWakes = wake;
  return poll;
}

export async function ensureGpuStudioReady(
  timeoutMs = 240_000,
  options?: { requireProUpscaler?: boolean },
): Promise<GpuStudioStatusSnapshot> {
  // Use recent cached "ready" snapshot (<= 45s) to skip a redundant ~2.7s cross-continent /health hop
  if (
    cachedSnapshot &&
    cachedSnapshot.state === "ready" &&
    Date.now() - lastCheckedAt < 45_000 &&
    (!options?.requireProUpscaler || cachedSnapshot.proUpscalerReady)
  ) {
    return cachedSnapshot;
  }

  const deadline = Date.now() + timeoutMs;
  let first = true;

  while (Date.now() < deadline) {
    const snap = await getGpuStudioStatus({ wakeIfDown: first, force: true });
    first = false;
    if (snap.state === "ready") {
      if (!options?.requireProUpscaler || snap.proUpscalerReady) {
        return snap;
      }
    }
    await new Promise((r) => setTimeout(r, 4_000));
  }

  const finalSnap = await getGpuStudioStatus({ wakeIfDown: false, force: true });
  return finalSnap;
}

// Strict FIFO execution lock shared across Upscaler, Vocal Remover, and Dubbing stem separation
// so concurrent requests never stampede or OOM the single L20 Upscaler_VocalSeperator studio.
let gpuStudioLockTail: Promise<void> = Promise.resolve();
let gpuStudioWaitingCount = 0;

export function getGpuStudioQueueDepth(): number {
  return gpuStudioWaitingCount;
}

export async function withGpuStudioLock<T>(
  task: () => Promise<T>,
  onQueued?: (position: number) => void,
): Promise<T> {
  const prev = gpuStudioLockTail;
  let release!: () => void;
  gpuStudioLockTail = new Promise<void>((resolve) => {
    release = resolve;
  });

  gpuStudioWaitingCount += 1;
  const pos = gpuStudioWaitingCount;
  if (pos > 1) {
    onQueued?.(pos - 1);
  }

  try {
    await prev;
    return await task();
  } finally {
    gpuStudioWaitingCount = Math.max(0, gpuStudioWaitingCount - 1);
    release();
  }
}
