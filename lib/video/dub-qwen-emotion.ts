import { buildWav, parseWav, type ParsedWav } from "@/lib/audio/wav-utils";
import { studioAuthHeaders } from "@/lib/gpu/studio-auth";
import {
  buildGpuStudioAuthHeaders,
  getGpuStudioBaseUrl,
  withGpuStudioLock,
} from "@/lib/gpu/upscaler-vocal-studio";
import {
  isDubCancelled,
  sleepUnlessCancelled,
  throwIfCancelled,
  timeoutSignal,
  type DubSegment,
} from "@/lib/video/dub-types";

const MAX_WINDOW_SEC = 28;
const MAX_SEGMENTS_PER_WINDOW = 14;
const WINDOW_PAD_SEC = 0.25;
const HEALTH_TIMEOUT_MS = 6_000;
const CHUNK_TIMEOUT_MS = 75_000;

type QwenHealthState = {
  status?: string;
  step?: string;
  loaded?: boolean;
  weights_ready?: boolean;
  error?: string | null;
};

type QwenSegmentDirection = {
  id: string;
  emotion?: string;
  arousal?: "low" | "medium" | "high";
  direction?: string;
  events?: string[];
  loudness_db?: number;
  rel_db?: number;
  pitch_hz?: number;
};

type ChunkWindow = {
  startSec: number;
  endSec: number;
  indices: number[];
};

/** Headers for the GPU studio: its ModelScope token and our own studio key. */
function studioHeaders(): Record<string, string> {
  return { ...buildGpuStudioAuthHeaders(), ...studioAuthHeaders() };
}

/** A GET of the studio's /health that gives up after HEALTH_TIMEOUT_MS, or when the dub is stopped. */
async function fetchHealth(
  baseUrl: string,
  cancel?: AbortSignal | null,
): Promise<{ ok: boolean; status: number; data: { status?: string; qwen_omni?: QwenHealthState } }> {
  const { signal, done } = timeoutSignal(HEALTH_TIMEOUT_MS, cancel);
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: "GET",
      headers: studioHeaders(),
      signal,
      cache: "no-store",
    });
    // The body is read before the timer stops, so a stalled body cannot hang the dub.
    const data = res.ok ? ((await res.json()) as { status?: string; qwen_omni?: QwenHealthState }) : {};
    return { ok: res.ok, status: res.status, data: data && typeof data === "object" ? data : {} };
  } catch (err) {
    throwIfCancelled(cancel);
    throw err;
  } finally {
    done();
  }
}

/** Check whether the Qwen2.5-Omni-7B endpoint on the GPU studio is ready or quickly wakeable. */
async function probeQwenOmniStatus(
  cancel?: AbortSignal | null,
): Promise<{ available: boolean; reason?: string }> {
  const baseUrl = getGpuStudioBaseUrl();
  try {
    const res = await fetchHealth(baseUrl, cancel);
    if (!res.ok) return { available: false, reason: `HTTP ${res.status}` };
    const q = res.data.qwen_omni;
    if (!q) return { available: false, reason: "qwen_omni endpoint not yet deployed" };
    if (q.loaded || q.status === "ready" || q.status === "unloaded") {
      return { available: true };
    }
    if (q.status === "loading" && q.weights_ready) {
      // Finish waiting briefly when model shards are already on disk and moving onto GPU
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        await sleepUnlessCancelled(3_000, cancel);
        const poll = await fetchHealth(baseUrl, cancel).catch((err) => {
          if (isDubCancelled(err)) throw err;
          return null;
        });
        if (!poll?.ok) break;
        const pj = poll.data;
        if (pj.qwen_omni?.loaded || pj.qwen_omni?.status === "ready") {
          return { available: true };
        }
        if (pj.qwen_omni?.status === "error") {
          return { available: false, reason: pj.qwen_omni.error || "qwen load error" };
        }
      }
      return { available: false, reason: "qwen_omni still warming into VRAM" };
    }
    return { available: false, reason: `status=${String(q.status || "pending").slice(0, 40)}` };
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    return { available: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Partition chronological segments into <=28s contiguous listening windows for Qwen2.5-Omni. */
function buildListeningWindows(segments: DubSegment[], totalDurationSec: number): ChunkWindow[] {
  const windows: ChunkWindow[] = [];
  let curIndices: number[] = [];
  let rawStart = 0;
  let rawEnd = 0;

  const flush = () => {
    if (curIndices.length === 0) return;
    const startSec = Math.max(0, rawStart - WINDOW_PAD_SEC);
    const endSec = Math.min(totalDurationSec, Math.max(startSec + 0.5, rawEnd + WINDOW_PAD_SEC));
    windows.push({ startSec, endSec, indices: curIndices });
    curIndices = [];
  };

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (curIndices.length === 0) {
      curIndices = [i];
      rawStart = seg.startSec;
      rawEnd = seg.endSec;
      continue;
    }

    const projectedSpan = Math.max(rawEnd, seg.endSec) - Math.min(rawStart, seg.startSec);
    if (projectedSpan > MAX_WINDOW_SEC || curIndices.length >= MAX_SEGMENTS_PER_WINDOW) {
      flush();
      curIndices = [i];
      rawStart = seg.startSec;
      rawEnd = seg.endSec;
    } else {
      curIndices.push(i);
      rawStart = Math.min(rawStart, seg.startSec);
      rawEnd = Math.max(rawEnd, seg.endSec);
    }
  }
  flush();
  return windows;
}

/** Extract a slice of a parsed PCM WAV as an independent RIFF WAV buffer. */
function sliceParsedWav(parsed: ParsedWav, startSec: number, endSec: number): Buffer {
  const blockAlign = Math.max(1, (parsed.numChannels * parsed.bitsPerSample) / 8);
  const totalFrames = Math.floor(parsed.pcmData.length / blockAlign);
  const startFrame = Math.max(0, Math.min(totalFrames, Math.floor(startSec * parsed.sampleRate)));
  const endFrame = Math.max(
    startFrame,
    Math.min(totalFrames, Math.ceil(endSec * parsed.sampleRate)),
  );
  const pcmSlice = parsed.pcmData.subarray(startFrame * blockAlign, endFrame * blockAlign);
  return buildWav(pcmSlice, parsed.sampleRate, parsed.numChannels, parsed.bitsPerSample, parsed.audioFormat);
}

/**
 * Listen directly to the original speaker's clean vocal track via self-hosted Qwen2.5-Omni-7B
 * Thinker + acoustic DSP and attach real heard emotion, arousal, events, and stage direction per line.
 * Gracefully non-fatal: if Qwen is cold or unavailable, segments are returned unmodified.
 */
export async function annotateSegmentsWithQwenEmotion(params: {
  cleanVocalWavBuffer: Buffer;
  segments: DubSegment[];
  languageHint?: string;
  onProgress?: (detail: string) => void;
  /** Aborts when the owner stops the dub: the window in flight ends and no other is sent. */
  signal?: AbortSignal | null;
}): Promise<{ segments: DubSegment[]; usedQwen: boolean; chunksProcessed: number }> {
  const { cleanVocalWavBuffer, segments, languageHint = "auto", onProgress } = params;
  const cancel = params.signal ?? null;
  if (!cleanVocalWavBuffer || cleanVocalWavBuffer.length < 1024 || segments.length === 0) {
    return { segments, usedQwen: false, chunksProcessed: 0 };
  }

  let parsed: ParsedWav;
  try {
    parsed = parseWav(cleanVocalWavBuffer);
  } catch {
    return { segments, usedQwen: false, chunksProcessed: 0 };
  }

  const blockAlign = Math.max(1, (parsed.numChannels * parsed.bitsPerSample) / 8);
  const totalDurationSec = parsed.pcmData.length / blockAlign / Math.max(1, parsed.sampleRate);
  if (totalDurationSec < 0.25) {
    return { segments, usedQwen: false, chunksProcessed: 0 };
  }

  const probe = await probeQwenOmniStatus(cancel);
  if (!probe.available) {
    console.warn(`[DubQwen] Skipping audio emotion direction (${probe.reason || "unavailable"})`);
    return { segments, usedQwen: false, chunksProcessed: 0 };
  }

  const windows = buildListeningWindows(segments, totalDurationSec);
  const next = segments.map((s) => ({ ...s }));
  const baseUrl = getGpuStudioBaseUrl();
  const authHeaders = studioHeaders();
  let chunksProcessed = 0;

  for (let w = 0; w < windows.length; w += 1) {
    throwIfCancelled(cancel);
    const win = windows[w];
    onProgress?.(`Listening to vocal emotion (${w + 1}/${windows.length}) via Qwen2.5-Omni-7B...`);
    const chunkWav = sliceParsedWav(parsed, win.startSec, win.endSec);
    if (chunkWav.length <= 44) continue;

    const localSegments = win.indices.map((idx) => {
      const seg = next[idx];
      return {
        id: seg.id,
        startSec: Number(Math.max(0, seg.startSec - win.startSec).toFixed(3)),
        endSec: Number(Math.max(0.08, seg.endSec - win.startSec).toFixed(3)),
        speaker: seg.speaker,
        sourceText: seg.sourceText,
      };
    });

    try {
      const result = await withGpuStudioLock(async () => {
        // A stopped dub that waited for the GPU gives its turn up at once.
        throwIfCancelled(cancel);
        const form = new FormData();
        form.append(
          "file",
          new Blob([new Uint8Array(chunkWav)], { type: "audio/wav" }),
          `chunk_${w + 1}.wav`,
        );
        form.append("segments_json", JSON.stringify(localSegments));
        form.append("language", languageHint || "auto");

        const { signal, done } = timeoutSignal(CHUNK_TIMEOUT_MS, cancel);
        try {
          const res = await fetch(`${baseUrl}/v1/qwen/emotion-direct/upload`, {
            method: "POST",
            headers: authHeaders,
            body: form,
            signal,
            cache: "no-store",
          });
          if (!res.ok) {
            const detail = await res.text().catch(() => "");
            throw new Error(`Qwen HTTP ${res.status}: ${detail.slice(0, 160)}`);
          }
          return (await res.json()) as { segments?: QwenSegmentDirection[] };
        } catch (err) {
          throwIfCancelled(cancel);
          throw err;
        } finally {
          done();
        }
      });

      const returned = Array.isArray(result.segments) ? result.segments : [];
      const byId = new Map(returned.map((item) => [item.id, item]));
      for (let j = 0; j < win.indices.length; j += 1) {
        const idx = win.indices[j];
        const seg = next[idx];
        const dir = byId.get(seg.id) || returned[j];
        if (!dir) continue;

        // What the model heard goes into later prompts, so each field is kept short.
        if (typeof dir.emotion === "string" && dir.emotion.trim()) {
          seg.emotion = dir.emotion.trim().slice(0, 40);
        }
        if (
          typeof dir.direction === "string" &&
          dir.direction.trim() &&
          !/^(none|null|n\/a|na|nil|unknown|default|normal|-|\.+)$/i.test(dir.direction.trim())
        ) {
          seg.audioDirection = dir.direction.trim().slice(0, 160);
        }
        if (Array.isArray(dir.events) && dir.events.length > 0) {
          seg.audioEvents = dir.events
            .slice(0, 8)
            .map((e) => String(e || "").trim().toLowerCase().slice(0, 40))
            .filter(Boolean);
        }
        if (dir.arousal === "low" || dir.arousal === "medium" || dir.arousal === "high") {
          seg.arousal = dir.arousal;
        }
        if (typeof dir.loudness_db === "number" && Number.isFinite(dir.loudness_db)) {
          seg.loudnessDb = dir.loudness_db;
        }
      }
      chunksProcessed += 1;
    } catch (err) {
      if (isDubCancelled(err)) throw err;
      console.warn(
        `[DubQwen] Window ${w + 1}/${windows.length} fallback:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return {
    segments: next,
    usedQwen: chunksProcessed > 0,
    chunksProcessed,
  };
}
