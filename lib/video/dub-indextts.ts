import { ensureWavBuffer } from "@/lib/audio/wav-utils";
import type { DubTargetLanguageCode } from "./dub-types";

const DEFAULT_INDEXTTS_STUDIO = "helo-ayush/AudioEngine";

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

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getModelScopeToken();
  const shared = (process.env.AUDIO_ENGINE_TOKEN || "").trim();
  const headers: Record<string, string> = { ...(extra || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (shared) headers["x-worker-token"] = shared;
  return headers;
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
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureIndexTtsReady(
  timeoutMs = 300_000,
  onWaiting?: (studioLabel: string | null, phase: string | null) => void,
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
    const phase = String(warmup.phase || d.status || "booting");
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
    );
    const parsed = parseHealth(quick.data);
    if (quick.ok && parsed) {
      healthResponded = true;
      if (parsed.ready) {
        return parsed;
      }
      onWaiting?.(studioLabel, parsed.phase);
    }
  } catch {
    // Sleeping or booting
  }

  // Wake via ModelScope OpenAPI /deploy ONLY if studio is genuinely stopped/offline
  const [owner, repo] = studioSlug.split("/");
  if (!healthResponded && owner && repo && getModelScopeToken()) {
    const studioMeta = await fetchJsonWithTimeout<{
      data?: { status?: string; runtime?: { status?: string } };
    }>(`${getOpenApiEndpoint()}/openapi/v1/studios/${owner}/${repo}`, { method: "GET", headers }, 12_000).catch(
      () => null,
    );
    const s1 = String(studioMeta?.data?.data?.status || "").toLowerCase();
    const s2 = String(studioMeta?.data?.data?.runtime?.status || "").toLowerCase();
    const activeStates = new Set(["running", "deploying", "building", "starting", "pending"]);
    if (!activeStates.has(s1) && !activeStates.has(s2)) {
      onWaiting?.(studioLabel, "Waking ModelScope GPU container");
      await fetchJsonWithTimeout(
        `${getOpenApiEndpoint()}/openapi/v1/studios/${owner}/${repo}/deploy`,
        { method: "POST", headers },
        15_000,
      ).catch(() => null);
    } else {
      onWaiting?.(studioLabel, `Studio ${s2 || s1 || "starting"} — waiting for ready`);
    }
  }

  while (Date.now() < deadline) {
    try {
      const check = await fetchJsonWithTimeout<Record<string, unknown>>(
        `${baseUrl}/health`,
        { method: "GET", headers },
        10_000,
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
    } catch {
      onWaiting?.(studioLabel, "Booting PyTorch + IndexTTS 2.5 workers");
    }
    await new Promise((r) => setTimeout(r, 4_000));
  }

  throw new Error("Timed out waiting for ModelScope AudioEngine (IndexTTS 2.5) to become ready.");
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

/**
 * Registers voices one at a time. The voice server answers 429 when two registrations overlap (even
 * two at once), so they are never sent together, and a 429 is waited out and sent again.
 * Returns the ids that are ready; an optional voice that could not be registered is left out.
 */
export async function registerIndexTtsSpeakers(
  speakers: IndexTtsSpeakerToRegister[],
  onEach?: (done: number, total: number) => void,
): Promise<Map<string, string>> {
  const baseUrl = getIndexTtsBaseUrl();
  const headers = buildAuthHeaders({ "Content-Type": "application/json" });
  const registered = new Map<string, string>();

  let done = 0;
  for (const item of speakers) {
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
      ).catch((err) => ({ ok: false, status: 0, data: { detail: err instanceof Error ? err.message : "" } }));
      if (res.ok && res.data?.speaker_id) {
        registered.set(item.speakerId, res.data.speaker_id);
        recentlyRegistered.set(item.speakerId, Date.now());
        lastError = "";
        break;
      }
      lastError = res.data?.detail || `Failed registering speaker ${item.speakerId} (HTTP ${res.status})`;
      // Busy (429), a gateway hiccup or a dropped connection: wait a little and send it again.
      if (res.status !== 429 && res.status !== 0 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 1_200 * (attempt + 1)));
    }
    if (lastError && !item.optional) throw new Error(lastError);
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
async function waitForVoiceServer(outage: VoiceServerOutage): Promise<void> {
  outage.until ??= Date.now() + VOICE_SERVER_WAKE_MS;
  const left = outage.until - Date.now();
  if (left <= 0) {
    throw new Error("The voice server was unreachable for 5 minutes, so this language stopped. Try it again.");
  }
  await ensureIndexTtsReady(left).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 2_000));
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
    ...(typeof task.maxNewTokens === "number" ? { max_new_tokens: task.maxNewTokens } : {}),
    ...(typeof task.targetDurationSec === "number" ? { target_duration_sec: task.targetDurationSec } : {}),
    response_format: "flac",
  });

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const res = await fetch(`${baseUrl}/v1/drama3/synthesize`, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
        cache: "no-store",
      });

      if (res.ok) {
        outage.until = null;
        const arr = await res.arrayBuffer();
        const raw = Buffer.from(arr);
        if (raw.length > 44) return await ensureWavBuffer(raw);
        throw new Error("AudioEngine returned empty audio output.");
      }

      const detail = await res.text().catch(() => "");
      if (isVoiceServerAway(res.status, detail)) {
        // Not this line's fault: wait for the server (5 minutes at most), then ask again.
        clearTimeout(timer);
        await waitForVoiceServer(outage);
        attempt -= 1;
        continue;
      }
      lastErr = new Error(`AudioEngine HTTP ${res.status}: ${detail.slice(0, 180)}`);
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        throw lastErr;
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("The voice server was unreachable")) throw err;
      lastErr = err instanceof Error ? err : new Error("AudioEngine request failed");
    } finally {
      clearTimeout(timer);
    }
    await new Promise((r) => setTimeout(r, 1_500 * (attempt + 1)));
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
}): Promise<{ wavs: Buffer[]; studioLabel: string; workersUsed: number }> {
  const health = await ensureIndexTtsReady(300_000, options.onWaiting);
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
  const ready = await registerIndexTtsSpeakers(toRegister, (done, total) => {
    if (ownDelivery > 0 && done % 5 === 0) {
      options.onStageLabel?.(`Preparing each line's own delivery (${done}/${total})...`);
    }
  });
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
  const headers = {
    "Content-Type": "application/json",
    ...buildAuthHeaders(),
  };

  let batchEndpointAvailable = options.tasks.length > 1;
  let cursor = 0;
  /** Shared by every request of this language, so one outage is waited out once, not per line. */
  const outage: VoiceServerOutage = { until: null };

  while (cursor < options.tasks.length) {
    if (batchEndpointAvailable && options.tasks.length - cursor >= 2) {
      const slice = options.tasks.slice(cursor, cursor + BATCH_SIZE);
      const batchController = new AbortController();
      const batchTimer = setTimeout(() => batchController.abort(), 240_000);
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
              max_new_tokens: t.maxNewTokens ?? 1024,
              single_chunk: true,
            })),
          }),
          signal: batchController.signal,
          cache: "no-store",
        });

        if (!res.ok && res.status === 400) {
          const detail = await res.text().catch(() => "");
          if (isVoiceServerAway(res.status, detail)) {
            // The server dropped out: wait for it (5 minutes at most), then send this batch again.
            clearTimeout(batchTimer);
            await waitForVoiceServer(outage);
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
                  return await ensureWavBuffer(Buffer.from(entry.audio_base64, "base64"));
                }
                // Retry single failed item individually
                return await callIndexTtsSynthesize(slice[offset], options.lang, outage);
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
        if (err instanceof Error && err.message.startsWith("The voice server was unreachable")) throw err;
        // Fall back to single-segment requests below for this slice
      } finally {
        clearTimeout(batchTimer);
      }
    }

    const idx = cursor;
    cursor += 1;
    const wav = await callIndexTtsSynthesize(options.tasks[idx], options.lang, outage);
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
