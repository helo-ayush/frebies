import { ensureWavBuffer } from "@/lib/audio/wav-utils";
import { studioAuthHeaders } from "@/lib/gpu/studio-auth";
import { isClientError, unavailable } from "@/lib/security/errors";
import {
  DubCancelledError,
  sleepUnlessCancelled,
  throwIfCancelled,
  timeoutSignal,
  type DubTargetLanguageCode,
} from "./dub-types";

const DEFAULT_INDEXTTS_STUDIO = "helo-ayush/AudioEngine";
/** Most audio tokens one take may ask for (the same ceiling estimateMaxNewTokens uses). */
const MAX_NEW_TOKENS_CAP = 1500;
const MIN_NEW_TOKENS = 64;
/** Longest one take may decode to: far past what MAX_NEW_TOKENS_CAP can make, so only junk is refused. */
const MAX_TAKE_SEC = 300;

function getIndexTtsBaseUrl(): string {
  return (
    process.env.MODELSCOPE_INDEXTTS_URL ||
    "https://studio-helo-ayush-audioengine.api-inference.modelscope.ai"
  ).replace(/\/+$/, "");
}

function getModelScopeToken(): string {
  return (process.env.MODELSCOPE_API_TOKEN || process.env.MODELSCOPE_API_KEY || "").trim();
}

function getOpenApiEndpoint(): string {
  return (process.env.MODELSCOPE_OPENAPI_ENDPOINT || "https://www.modelscope.ai").replace(/\/+$/, "");
}

/** Headers for requests to the AudioEngine studio itself. */
function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getModelScopeToken();
  const shared = (process.env.AUDIO_ENGINE_TOKEN || "").trim();
  const headers: Record<string, string> = { ...(extra || {}), ...studioAuthHeaders() };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (shared) headers["x-worker-token"] = shared;
  return headers;
}

/** Headers for ModelScope's own API (studio status and wake): the studio's secrets stay off it. */
function buildOpenApiHeaders(): Record<string, string> {
  const token = getModelScopeToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function clampNewTokens(value: number | undefined, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.max(MIN_NEW_TOKENS, Math.min(MAX_NEW_TOKENS_CAP, n));
}

export type IndexTtsHealth = {
  ready: boolean;
  phase: string;
  workersLoaded: number;
  workersBusy: number;
  perWorkerVramGb: number;
};

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  cancel?: AbortSignal | null,
): Promise<{ ok: boolean; status: number; data: T | null; text: string }> {
  const { signal, done } = timeoutSignal(timeoutMs, cancel);
  try {
    const res = await fetch(url, { ...init, signal, cache: "no-store" });
    const text = await res.text().catch(() => "");
    let data: T | null = null;
    try {
      data = text ? (JSON.parse(text) as T) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, text };
  } catch (err) {
    throwIfCancelled(cancel);
    throw err;
  } finally {
    done();
  }
}

export async function ensureIndexTtsReady(
  timeoutMs = 300_000,
  onWaiting?: (studioLabel: string | null, phase: string | null) => void,
  signal?: AbortSignal | null,
): Promise<IndexTtsHealth> {
  const baseUrl = getIndexTtsBaseUrl();
  const studioSlug = (process.env.MODELSCOPE_INDEXTTS_STUDIO || DEFAULT_INDEXTTS_STUDIO).trim();
  const studioLabel = "AudioEngine (Fish Audio Drama 3 FP8)";
  const headers = buildAuthHeaders();
  const deadline = Date.now() + timeoutMs;

  const parseHealth = (d: Record<string, unknown> | null): IndexTtsHealth | null => {
    if (!d) return null;
    const warmup = (d.warmup as Record<string, unknown> | undefined) || {};
    const ready = Boolean(d.ready) && Number(d.workers_loaded || 0) > 0;
    const phase = String(warmup.phase || d.status || "booting").slice(0, 80);
    return {
      ready,
      phase,
      workersLoaded: Math.max(0, Number(d.workers_loaded || 0)),
      workersBusy: Math.max(0, Number(d.workers_busy || 0)),
      perWorkerVramGb: Number(d.per_worker_vram_gb || 0),
    };
  };

  let healthResponded = false;
  try {
    const quick = await fetchJsonWithTimeout<Record<string, unknown>>(
      `${baseUrl}/health`,
      { method: "GET", headers },
      15_000,
      signal,
    );
    const parsed = parseHealth(quick.data);
    if (quick.ok && parsed) {
      healthResponded = true;
      if (parsed.ready) {
        return parsed;
      }
      onWaiting?.(studioLabel, parsed.phase);
    }
  } catch (err) {
    if (err instanceof DubCancelledError) throw err;
    // Sleeping or booting
  }

  // Wake via ModelScope OpenAPI /deploy ONLY if studio is genuinely stopped/offline
  const [owner, repo] = studioSlug.split("/");
  if (!healthResponded && owner && repo && getModelScopeToken()) {
    const openApiHeaders = buildOpenApiHeaders();
    const studioMeta = await fetchJsonWithTimeout<{
      data?: { status?: string; runtime?: { status?: string } };
    }>(
      `${getOpenApiEndpoint()}/openapi/v1/studios/${owner}/${repo}`,
      { method: "GET", headers: openApiHeaders },
      12_000,
      signal,
    ).catch((err) => {
      if (err instanceof DubCancelledError) throw err;
      return null;
    });
    const s1 = String(studioMeta?.data?.data?.status || "").toLowerCase();
    const s2 = String(studioMeta?.data?.data?.runtime?.status || "").toLowerCase();
    const activeStates = new Set(["running", "deploying", "building", "starting", "pending"]);
    if (!activeStates.has(s1) && !activeStates.has(s2)) {
      onWaiting?.(studioLabel, "Waking ModelScope GPU container");
      await fetchJsonWithTimeout(
        `${getOpenApiEndpoint()}/openapi/v1/studios/${owner}/${repo}/deploy`,
        { method: "POST", headers: openApiHeaders },
        15_000,
        signal,
      ).catch((err) => {
        if (err instanceof DubCancelledError) throw err;
        return null;
      });
    } else {
      onWaiting?.(studioLabel, `Studio ${(s2 || s1 || "starting").slice(0, 40)} — waiting for ready`);
    }
  }

  while (Date.now() < deadline) {
    try {
      const check = await fetchJsonWithTimeout<Record<string, unknown>>(
        `${baseUrl}/health`,
        { method: "GET", headers },
        10_000,
        signal,
      );
      const parsed = parseHealth(check.data);
      if (check.ok && parsed?.ready) {
        return parsed;
      }
      if (parsed) {
        onWaiting?.(studioLabel, parsed.phase);
      } else {
        onWaiting?.(studioLabel, `HTTP ${check.status} warming up`);
      }
    } catch (err) {
      if (err instanceof DubCancelledError) throw err;
      onWaiting?.(studioLabel, "Booting PyTorch + IndexTTS 2.5 workers");
    }
    await sleepUnlessCancelled(4_000, signal);
  }

  console.warn(`[dub-tts] AudioEngine was not ready after ${Math.round(timeoutMs / 1000)} s`);
  throw unavailable("The voice server did not start in time. Try again in a few minutes.", "VOICE_SERVER_DOWN");
}

export type IndexTtsSpeakerToRegister = {
  speakerId: string;
  audioBase64: string;
  referenceText?: string;
  /** Nice to have: when it cannot be registered, its lines use `fallbackSpeakerId` instead of failing. */
  optional?: boolean;
  fallbackSpeakerId?: string;
};

/** Voices this worker registered recently, so a second pass (re-voicing a few lines) does not redo them. */
const recentlyRegistered = new Map<string, number>();
const REGISTERED_FRESH_MS = 30 * 60_000;

/** Forgets voices registered long ago, so the list does not grow for as long as the worker runs. */
function forgetStaleRegistrations(): void {
  if (recentlyRegistered.size < 2_000) return;
  const now = Date.now();
  for (const [id, at] of recentlyRegistered) {
    if (now - at >= REGISTERED_FRESH_MS) recentlyRegistered.delete(id);
  }
}

/**
 * Registers voices one at a time. The voice server answers 429 when two registrations overlap (even
 * two at once), so they are never sent together, and a 429 is waited out and sent again.
 * Returns the ids that are ready; an optional voice that could not be registered is left out.
 */
export async function registerIndexTtsSpeakers(
  speakers: IndexTtsSpeakerToRegister[],
  onEach?: (done: number, total: number) => void,
  signal?: AbortSignal | null,
): Promise<Map<string, string>> {
  const baseUrl = getIndexTtsBaseUrl();
  const headers = buildAuthHeaders({ "Content-Type": "application/json" });
  const registered = new Map<string, string>();
  forgetStaleRegistrations();

  let done = 0;
  for (const item of speakers) {
    throwIfCancelled(signal);
    const seen = recentlyRegistered.get(item.speakerId);
    if (seen && Date.now() - seen < REGISTERED_FRESH_MS) {
      registered.set(item.speakerId, item.speakerId);
      onEach?.(++done, speakers.length);
      continue;
    }
    let lastError = "";
    for (let attempt = 0; attempt < 6; attempt += 1) {
      type Registered = { speaker_id?: string; detail?: string };
      const res: { ok: boolean; status: number; data: Registered | null } = await fetchJsonWithTimeout<Registered>(
        `${baseUrl}/v1/speakers/register`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            speaker_id: item.speakerId,
            audio_base64: item.audioBase64,
            reference_text: item.referenceText || "",
          }),
        },
        45_000,
        signal,
      ).catch((err) => {
        if (err instanceof DubCancelledError) throw err;
        return { ok: false, status: 0, data: { detail: err instanceof Error ? err.message : "" } };
      });
      if (res.ok && res.data?.speaker_id) {
        registered.set(item.speakerId, res.data.speaker_id);
        recentlyRegistered.set(item.speakerId, Date.now());
        lastError = "";
        break;
      }
      lastError = `Failed registering speaker ${item.speakerId} (HTTP ${res.status}): ${String(res.data?.detail || "").slice(0, 160)}`;
      // Busy (429), a gateway hiccup or a dropped connection: wait a little and send it again.
      if (res.status !== 429 && res.status !== 0 && res.status < 500) break;
      await sleepUnlessCancelled(1_200 * (attempt + 1), signal);
    }
    if (lastError && !item.optional) throw new Error(lastError);
    if (lastError) console.warn(`[dub-tts] ${lastError} (optional voice, skipped)`);
    onEach?.(++done, speakers.length);
  }

  return registered;
}

/** Longest the dub waits for the voice server to come back when it drops out mid-dub. */
const VOICE_SERVER_WAKE_MS = 5 * 60_000;

/**
 * ModelScope answers 400 "Subdomain ... is invalid" when the studio's container is not running
 * (stopped, restarting or being moved). It is not a bad request: the server is away for a moment.
 */
function isVoiceServerAway(status: number, detail: string): boolean {
  return status === 400 && /InvalidArgument|Subdomain/i.test(detail);
}

/** One outage of the voice server: when the dub stops waiting for it. Cleared by the next answer. */
type VoiceServerOutage = { until: number | null };

/**
 * Waits for the voice server to come back (waking it if it stopped), for at most five minutes per
 * outage in all, then gives up with a plain message.
 */
async function waitForVoiceServer(outage: VoiceServerOutage, signal?: AbortSignal | null): Promise<void> {
  outage.until ??= Date.now() + VOICE_SERVER_WAKE_MS;
  const left = outage.until - Date.now();
  if (left <= 0) {
    throw unavailable(
      "The voice server was unreachable for 5 minutes, so this language stopped. Try it again.",
      "VOICE_SERVER_DOWN",
    );
  }
  await ensureIndexTtsReady(left, undefined, signal).catch((err) => {
    if (err instanceof DubCancelledError) throw err;
    return undefined;
  });
  await sleepUnlessCancelled(2_000, signal);
}

/** Errors that must end the take at once instead of being retried: a stopped dub, or a server gone for good. */
function isFinal(err: unknown): boolean {
  return err instanceof DubCancelledError || (isClientError(err) && err.code === "VOICE_SERVER_DOWN");
}

/** A take the voice server sent back, as WAV. One that cannot be read is the server's fault, so it is retried. */
async function decodeTake(raw: Buffer): Promise<Buffer> {
  try {
    return await ensureWavBuffer(raw, { maxDurationSec: MAX_TAKE_SEC });
  } catch (err) {
    throw new Error(`AudioEngine sent audio that could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export type IndexTtsSegmentTask = {
  text: string;
  speakerId: string;
  fallbackSpeakerAudioBase64?: string;
  referenceText?: string;
  temperature?: number;
  topP?: number;
  repetitionPenalty?: number;
  maxNewTokens?: number;
  emoAudioBase64?: string | null;
  emoAlpha?: number;
  emoVector?: number[];
  targetDurationSec?: number;
};

async function callIndexTtsSynthesize(
  task: IndexTtsSegmentTask,
  lang: DubTargetLanguageCode,
  outage: VoiceServerOutage = { until: null },
  cancel?: AbortSignal | null,
): Promise<Buffer> {
  const baseUrl = getIndexTtsBaseUrl();
  const headers = buildAuthHeaders({ "Content-Type": "application/json" });

  const body = JSON.stringify({
    text: task.text,
    lang,
    speaker_id: task.speakerId,
    ...(task.fallbackSpeakerAudioBase64 ? { speaker_audio_base64: task.fallbackSpeakerAudioBase64 } : {}),
    ...(task.referenceText ? { reference_text: task.referenceText } : {}),
    ...(typeof task.temperature === "number" ? { temperature: task.temperature } : {}),
    ...(typeof task.topP === "number" ? { top_p: task.topP } : {}),
    ...(typeof task.repetitionPenalty === "number" ? { repetition_penalty: task.repetitionPenalty } : {}),
    max_new_tokens: clampNewTokens(task.maxNewTokens, 1024),
    ...(typeof task.targetDurationSec === "number" ? { target_duration_sec: task.targetDurationSec } : {}),
    response_format: "flac",
  });

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    throwIfCancelled(cancel);
    const { signal, done } = timeoutSignal(120_000, cancel);
    try {
      const res = await fetch(`${baseUrl}/v1/drama3/synthesize`, {
        method: "POST",
        headers,
        body,
        signal,
        cache: "no-store",
      });

      if (res.ok) {
        outage.until = null;
        const arr = await res.arrayBuffer();
        const raw = Buffer.from(arr);
        if (raw.length > 44) return await decodeTake(raw);
        throw new Error("AudioEngine returned empty audio output.");
      }

      const detail = await res.text().catch(() => "");
      if (isVoiceServerAway(res.status, detail)) {
        // Not this line's fault: wait for the server (5 minutes at most), then ask again.
        done();
        await waitForVoiceServer(outage, cancel);
        attempt -= 1;
        continue;
      }
      lastErr = new Error(`AudioEngine HTTP ${res.status}: ${detail.slice(0, 180)}`);
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        throw lastErr;
      }
    } catch (err) {
      throwIfCancelled(cancel);
      if (isFinal(err)) throw err;
      lastErr = err instanceof Error ? err : new Error("AudioEngine request failed");
    } finally {
      done();
    }
    await sleepUnlessCancelled(1_500 * (attempt + 1), cancel);
  }

  throw lastErr ?? new Error("AudioEngine synthesis failed after retries.");
}

export async function synthesizeWithIndexTtsPool(options: {
  tasks: IndexTtsSegmentTask[];
  lang: DubTargetLanguageCode;
  speakersToRegister: IndexTtsSpeakerToRegister[];
  onWaiting?: (studioLabel: string | null, phase: string | null) => void;
  onProgress?: (done: number, total: number, studioLabel: string | null) => void;
  onStageLabel?: (label: string) => void;
  /** Aborts when the owner stops the dub: requests in flight end and no new one starts. */
  signal?: AbortSignal | null;
}): Promise<{ wavs: Buffer[]; studioLabel: string; workersUsed: number }> {
  const cancel = options.signal ?? null;
  throwIfCancelled(cancel);
  const health = await ensureIndexTtsReady(300_000, options.onWaiting, cancel);
  const workers = Math.max(1, Math.min(8, health.workersLoaded || 1));
  const studioLabel =
    workers > 1 ? `Fish Audio Drama 3 FP8 (${workers}× L20)` : "Fish Audio Drama 3 FP8 (L20)";

  // Only the voices these lines use: a second pass over a few lines registers just theirs.
  const used = new Set(options.tasks.map((t) => t.speakerId));
  for (const s of options.speakersToRegister) {
    if (s.optional && s.fallbackSpeakerId && used.has(s.speakerId)) used.add(s.fallbackSpeakerId);
  }
  // Every voice first, then the lines' own deliveries, so a voice a fallback needs is always ready.
  const toRegister = options.speakersToRegister
    .filter((s) => used.has(s.speakerId))
    .sort((a, b) => Number(Boolean(a.optional)) - Number(Boolean(b.optional)));
  const speakers = toRegister.filter((s) => !s.optional).length;
  const ownDelivery = toRegister.length - speakers;
  options.onStageLabel?.(
    ownDelivery > 0
      ? `Preparing ${speakers} voice(s) and ${ownDelivery} lines' own delivery...`
      : `Registering ${speakers} cloned speaker profile(s)...`,
  );
  const ready = await registerIndexTtsSpeakers(
    toRegister,
    (done, total) => {
      if (ownDelivery > 0 && done % 5 === 0) {
        options.onStageLabel?.(`Preparing each line's own delivery (${done}/${total})...`);
      }
    },
    cancel,
  );
  // A line whose own-delivery voice could not be registered is voiced with its speaker's usual voice.
  const fallbackOf = new Map(toRegister.filter((s) => s.optional).map((s) => [s.speakerId, s.fallbackSpeakerId]));
  options = {
    ...options,
    tasks: options.tasks.map((t) =>
      fallbackOf.has(t.speakerId) && !ready.has(t.speakerId)
        ? { ...t, speakerId: fallbackOf.get(t.speakerId) || t.speakerId }
        : t,
    ),
  };

  const wavs: (Buffer | null)[] = new Array(options.tasks.length).fill(null);
  let done = 0;

  // Fast batched path: send up to 6 segments per HTTP request to /v1/drama3/synthesize-batch
  // returning lossless FLAC (~2.5x smaller wire transfer & 6x fewer cross-continent round-trips)
  const BATCH_SIZE = 6;
  const baseUrl = getIndexTtsBaseUrl();
  const headers = buildAuthHeaders({ "Content-Type": "application/json" });

  let batchEndpointAvailable = options.tasks.length > 1;
  let cursor = 0;
  /** Shared by every request of this language, so one outage is waited out once, not per line. */
  const outage: VoiceServerOutage = { until: null };

  while (cursor < options.tasks.length) {
    throwIfCancelled(cancel);
    if (batchEndpointAvailable && options.tasks.length - cursor >= 2) {
      const slice = options.tasks.slice(cursor, cursor + BATCH_SIZE);
      const batch = timeoutSignal(240_000, cancel);
      try {
        const res = await fetch(`${baseUrl}/v1/drama3/synthesize-batch`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            output_format: "flac",
            items: slice.map((t, offset) => ({
              id: String(cursor + offset),
              text: t.text,
              speaker_id: t.speakerId,
              temperature: t.temperature ?? 0.72,
              top_p: t.topP ?? 0.75,
              repetition_penalty: t.repetitionPenalty ?? 1.2,
              max_new_tokens: clampNewTokens(t.maxNewTokens, 1024),
              single_chunk: true,
            })),
          }),
          signal: batch.signal,
          cache: "no-store",
        });

        if (!res.ok && res.status === 400) {
          const detail = await res.text().catch(() => "");
          if (isVoiceServerAway(res.status, detail)) {
            // The server dropped out: wait for it (5 minutes at most), then send this batch again.
            batch.done();
            await waitForVoiceServer(outage, cancel);
            continue;
          }
        }
        if (res.ok) {
          outage.until = null;
          const data = (await res.json()) as {
            results?: Array<{ id: string; ok: boolean; audio_base64?: string; error?: string }>;
          };
          if (Array.isArray(data.results) && data.results.length === slice.length) {
            const decoded = await Promise.all(
              data.results.map(async (entry, offset) => {
                if (entry.ok && entry.audio_base64) {
                  return await decodeTake(Buffer.from(entry.audio_base64, "base64"));
                }
                // Retry single failed item individually
                return await callIndexTtsSynthesize(slice[offset], options.lang, outage, cancel);
              }),
            );
            for (let i = 0; i < decoded.length; i += 1) {
              wavs[cursor + i] = decoded[i];
            }
            done += decoded.length;
            cursor += slice.length;
            options.onProgress?.(done, options.tasks.length, studioLabel);
            options.onStageLabel?.(
              `Synthesizing on ${studioLabel} (${done}/${options.tasks.length} segments ready)...`,
            );
            continue;
          }
        } else if (res.status === 404 || res.status === 405) {
          batchEndpointAvailable = false;
        }
      } catch (err) {
        throwIfCancelled(cancel);
        if (isFinal(err)) throw err;
        // Fall back to single-segment requests below for this slice
      } finally {
        batch.done();
      }
    }

    const idx = cursor;
    cursor += 1;
    const wav = await callIndexTtsSynthesize(options.tasks[idx], options.lang, outage, cancel);
    wavs[idx] = wav;
    done += 1;
    options.onProgress?.(done, options.tasks.length, studioLabel);
    options.onStageLabel?.(
      `Synthesizing on ${studioLabel} (${done}/${options.tasks.length} segments ready)...`,
    );
  }

  return {
    wavs: wavs.map((w, i) => {
      if (!w) throw new Error(`Missing synthesized IndexTTS segment ${i + 1}`);
      return w;
    }),
    studioLabel,
    workersUsed: workers,
  };
}
