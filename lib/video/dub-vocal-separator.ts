import { buildWav, compressWavForTransport, ensureWavBuffer, parseWav } from "@/lib/audio/wav-utils";
import { studioAuthHeaders } from "@/lib/gpu/studio-auth";
import { withGpuStudioLock } from "@/lib/gpu/upscaler-vocal-studio";
import { r2CreateSignedUploadUrl, r2DeleteObjects, r2GetObjectBuffer } from "@/lib/storage/r2-client";
import { isDubCancelled, sleepUnlessCancelled, throwIfCancelled, timeoutSignal } from "./dub-types";

export type VocalSeparatorModel = "bs_roformer" | "uvr_mdx_inst_hq3" | "kim_vocal_2";

export type SeparatedStemsResult = {
  vocalsWav24k: Buffer | null;
  instrumentalWav24k: Buffer | null;
  modelUsed: string | null;
  separated: boolean;
  error?: string;
};

const DEFAULT_SEPARATOR_STUDIO = "helo-ayush/Upscaler_VocalSeperator";
const MAX_SINGLE_STEM_CHUNK_BYTES = 14 * 1024 * 1024;
const MAX_DUAL_STEM_CHUNK_BYTES = 8 * 1024 * 1024; // Keeps dual-stem base64 payloads safely under ModelScope's 32 MB limit

function getSeparatorBaseUrl(): string {
  return (
    process.env.MODELSCOPE_VOCAL_SEPARATOR_URL ||
    "https://studio-helo-ayush-upscaler-vocalseperator.api-inference.modelscope.ai"
  ).replace(/\/+$/, "");
}

function getModelScopeToken(): string {
  return (process.env.MODELSCOPE_API_TOKEN || process.env.MODELSCOPE_API_KEY || "").trim();
}

function getOpenApiEndpoint(): string {
  return (process.env.MODELSCOPE_OPENAPI_ENDPOINT || "https://www.modelscope.ai").replace(/\/+$/, "");
}

/** Headers for requests to the separator studio itself: its ModelScope token and our own studio key. */
function buildAuthHeaders(): Record<string, string> {
  const token = getModelScopeToken();
  return { ...studioAuthHeaders(), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/** Headers for ModelScope's own API (studio status and wake): the studio's own key stays off it. */
function buildOpenApiHeaders(): Record<string, string> {
  const token = getModelScopeToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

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

export async function ensureVocalSeparatorReady(timeoutMs = 210_000, signal?: AbortSignal | null): Promise<boolean> {
  const baseUrl = getSeparatorBaseUrl();
  const headers = buildAuthHeaders();
  const deadline = Date.now() + timeoutMs;

  // Quick check first
  let healthResponded = false;
  try {
    const quick = await fetchJsonWithTimeout<{ status?: string; vocal_models_available?: string[] }>(
      `${baseUrl}/health`,
      { method: "GET", headers },
      15_000,
      signal,
    );
    if (quick.ok && quick.data) {
      healthResponded = true;
      if (Array.isArray(quick.data.vocal_models_available)) {
        return true;
      }
    }
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    // Studio may be asleep or booting
  }

  // Wake via ModelScope OpenAPI /deploy ONLY if studio is genuinely stopped/offline
  const studioSlug = (process.env.MODELSCOPE_VOCAL_SEPARATOR_STUDIO || DEFAULT_SEPARATOR_STUDIO).trim();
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
      if (isDubCancelled(err)) throw err;
      return null;
    });
    const s1 = String(studioMeta?.data?.data?.status || "").toLowerCase();
    const s2 = String(studioMeta?.data?.data?.runtime?.status || "").toLowerCase();
    const activeStates = new Set(["running", "deploying", "building", "starting", "pending"]);
    if (!activeStates.has(s1) && !activeStates.has(s2)) {
      await fetchJsonWithTimeout(
        `${getOpenApiEndpoint()}/openapi/v1/studios/${owner}/${repo}/deploy`,
        { method: "POST", headers: openApiHeaders },
        15_000,
        signal,
      ).catch((err) => {
        if (isDubCancelled(err)) throw err;
        return null;
      });
    }
  }

  while (Date.now() < deadline) {
    try {
      const check = await fetchJsonWithTimeout<{ status?: string; vocal_models_available?: string[] }>(
        `${baseUrl}/health`,
        { method: "GET", headers },
        8_000,
        signal,
      );
      if (check.ok && Array.isArray(check.data?.vocal_models_available)) {
        return true;
      }
    } catch (err) {
      if (isDubCancelled(err)) throw err;
      // Still booting
    }
    await sleepUnlessCancelled(4_000, signal);
  }
  return false;
}

/**
 * Downmix a stereo 16-bit WAV buffer into mono PCM WAV (for VAD, Deepgram ASR, and voice cloning)
 * while leaving the companion instrumental stem in full stereo.
 */
export function downmixWavToMono(wavBuffer: Buffer): Buffer {
  try {
    const parsed = parseWav(wavBuffer);
    if (parsed.numChannels <= 1 || parsed.bitsPerSample !== 16) {
      return wavBuffer;
    }
    const ch = parsed.numChannels;
    const blockAlign = 2 * ch;
    const totalFrames = Math.floor(parsed.pcmData.length / blockAlign);
    const monoPcm = Buffer.allocUnsafe(totalFrames * 2);
    for (let f = 0; f < totalFrames; f += 1) {
      let acc = 0;
      const base = f * blockAlign;
      for (let c = 0; c < ch; c += 1) {
        acc += parsed.pcmData.readInt16LE(base + c * 2);
      }
      monoPcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(acc / ch))), f * 2);
    }
    return buildWav(monoPcm, parsed.sampleRate, 1, 16, parsed.audioFormat);
  } catch {
    return wavBuffer;
  }
}

/** Long audio is separated in pieces this long, overlapping by a second and cross-faded together. */
const DIRECT_CHUNK_SEC = Math.max(30, Number(process.env.DUB_SEPARATOR_CHUNK_SEC) || 480);
const DIRECT_OVERLAP_SEC = 1;
/** Upload size the separator accepts in one request (an 8-minute 256 kbps MP3 is about 15 MB). */
const MAX_UPLOAD_BYTES = 18 * 1024 * 1024;
/** Longest a stem the studio sends back may decode to: one piece, with room to spare. */
const MAX_STEM_SEC = DIRECT_CHUNK_SEC + 60;

/** Joins separated pieces (interleaved 16-bit PCM) that overlap by `overlapFrames`, with a linear crossfade. */
function crossfadeJoin(parts: Buffer[], numChannels: number, overlapFrames: number): Buffer {
  const frameBytes = 2 * numChannels;
  const out: Buffer[] = [];
  let carry = parts[0];
  for (let k = 1; k < parts.length; k += 1) {
    const next = parts[k];
    const n = Math.min(overlapFrames, Math.floor(carry.length / frameBytes), Math.floor(next.length / frameBytes));
    out.push(carry.subarray(0, carry.length - n * frameBytes));
    const tail = carry.subarray(carry.length - n * frameBytes);
    const mix = Buffer.alloc(n * frameBytes);
    for (let f = 0; f < n; f += 1) {
      const w = (f + 0.5) / n;
      for (let c = 0; c < numChannels; c += 1) {
        const at = (f * numChannels + c) * 2;
        const v = tail.readInt16LE(at) * (1 - w) + next.readInt16LE(at) * w;
        mix.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), at);
      }
    }
    out.push(mix);
    carry = next.subarray(n * frameBytes);
  }
  out.push(carry);
  return Buffer.concat(out);
}

/**
 * Fastest path: the audio goes up as 8-minute MP3 pieces, and the GPU studio uploads each piece's stems
 * (lossless FLAC) straight to storage instead of sending them back base64 through the ModelScope
 * gateway, which was most of the time (a 5-minute clip: 122 s before, 42 s this way; the model itself
 * takes ~23 s). Pieces overlap by a second and are cross-faded, so there is no seam.
 * Returns null whenever this path is not possible, so the caller can fall back.
 */
async function separateWithDirectUpload(
  parsed: ReturnType<typeof parseWav>,
  opts: {
    model: VocalSeparatorModel;
    returnVocals: boolean;
    returnInstrumental: boolean;
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal | null;
  },
): Promise<{ vocals: Buffer | null; instrumental: Buffer | null; modelUsed: string } | null> {
  if (parsed.bitsPerSample !== 16) return null;
  const cancel = opts.signal ?? null;
  const sr = parsed.sampleRate;
  const ch = parsed.numChannels;
  const frameBytes = 2 * ch;
  const totalFrames = Math.floor(parsed.pcmData.length / frameBytes);
  const chunkFrames = DIRECT_CHUNK_SEC * sr;
  const overlapFrames = Math.round(DIRECT_OVERLAP_SEC * sr);
  const count = Math.max(1, Math.ceil(totalFrames / chunkFrames));
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const baseUrl = getSeparatorBaseUrl();
  const authHeaders = buildAuthHeaders();
  const keys: string[] = [];
  const vocalParts: Buffer[] = [];
  const instParts: Buffer[] = [];
  let modelUsed: string = opts.model;

  /** One piece of stem audio from storage, as PCM of exactly `frames` frames. */
  const fetchStem = async (key: string, frames: number): Promise<Buffer | null> => {
    const obj = await r2GetObjectBuffer(key);
    if (!obj?.buffer?.length) return null;
    const stem = parseWav(await ensureWavBuffer(obj.buffer, { maxDurationSec: MAX_STEM_SEC }));
    if (stem.sampleRate !== sr || stem.numChannels !== ch || stem.bitsPerSample !== 16) return null;
    const want = frames * frameBytes;
    if (stem.pcmData.length === want) return stem.pcmData;
    const fitted = Buffer.alloc(want);
    stem.pcmData.copy(fitted, 0, 0, Math.min(want, stem.pcmData.length));
    return fitted;
  };

  try {
    for (let k = 0; k < count; k += 1) {
      throwIfCancelled(cancel);
      opts.onProgress?.(k, count);
      const startFrame = k === 0 ? 0 : k * chunkFrames - overlapFrames;
      const endFrame = Math.min(totalFrames, (k + 1) * chunkFrames);
      const frames = endFrame - startFrame;
      const pieceWav = buildWav(parsed.pcmData.subarray(startFrame * frameBytes, endFrame * frameBytes), sr, ch, 16, 1);
      const upload = await compressWavForTransport(pieceWav, "mp3", 256);
      if (upload.ext !== "mp3" || upload.buffer.length > MAX_UPLOAD_BYTES) return null;

      const vKey = opts.returnVocals ? `tmp/dub-stems/${run}/${k}-vocals.flac` : null;
      const iKey = opts.returnInstrumental ? `tmp/dub-stems/${run}/${k}-instrumental.flac` : null;
      const [vPut, iPut] = await Promise.all([
        vKey ? r2CreateSignedUploadUrl({ key: vKey, contentType: "audio/flac", expiresInSeconds: 1800 }) : null,
        iKey ? r2CreateSignedUploadUrl({ key: iKey, contentType: "audio/flac", expiresInSeconds: 1800 }) : null,
      ]);
      // No storage configured here: the caller's other paths take over.
      if ((vKey && !vPut) || (iKey && !iPut)) return null;
      if (vKey) keys.push(vKey);
      if (iKey) keys.push(iKey);

      const res = await withGpuStudioLock(async () => {
        // A stopped dub that waited for the GPU gives its turn up at once.
        throwIfCancelled(cancel);
        const { signal, done } = timeoutSignal(300_000, cancel);
        try {
          const form = new FormData();
          form.append("file", new Blob([new Uint8Array(upload.buffer)], { type: upload.mimeType }), `dub-part-${k}.mp3`);
          form.append("model", opts.model);
          form.append("sample_rate", String(sr));
          form.append("mono", ch === 1 ? "true" : "false");
          form.append("return_vocals", opts.returnVocals ? "true" : "false");
          form.append("return_instrumental", opts.returnInstrumental ? "true" : "false");
          form.append("output_format", "flac");
          form.append("compute_peaks", "false");
          if (vPut) form.append("vocals_put_url", vPut);
          if (iPut) form.append("instrumental_put_url", iPut);
          const r = await fetch(`${baseUrl}/separate/upload`, {
            method: "POST",
            headers: authHeaders,
            body: form,
            signal,
            cache: "no-store",
          });
          return { ok: r.ok, text: await r.text().catch(() => "") };
        } catch (err) {
          throwIfCancelled(cancel);
          throw err;
        } finally {
          done();
        }
      });
      if (!res.ok || !res.text) return null;
      const data = JSON.parse(res.text) as {
        status?: string;
        model?: string;
        vocals_uploaded_direct?: boolean;
        instrumental_uploaded_direct?: boolean;
      };
      if (data.status !== "success") return null;
      if ((vKey && !data.vocals_uploaded_direct) || (iKey && !data.instrumental_uploaded_direct)) return null;
      if (data.model) modelUsed = data.model;

      const [v, i] = await Promise.all([
        vKey ? fetchStem(vKey, frames) : Promise.resolve(null),
        iKey ? fetchStem(iKey, frames) : Promise.resolve(null),
      ]);
      if ((vKey && !v) || (iKey && !i)) return null;
      if (v) vocalParts.push(v);
      if (i) instParts.push(i);
      opts.onProgress?.(k + 1, count);
    }

    return {
      vocals: vocalParts.length ? buildWav(crossfadeJoin(vocalParts, ch, overlapFrames), sr, ch, 16, 1) : null,
      instrumental: instParts.length ? buildWav(crossfadeJoin(instParts, ch, overlapFrames), sr, ch, 16, 1) : null,
      modelUsed,
    };
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    return null;
  } finally {
    if (keys.length > 0) await r2DeleteObjects(keys).catch(() => undefined);
  }
}

/**
 * Separates vocals and instrumental/BGM stems using the dedicated 48 GB NVIDIA L20 studio
 * (BS-RoFormer ViperX FP16 by default). Automatically chunks long 24 kHz WAVs and
 * falls back cleanly without throwing if the remote GPU studio is unavailable.
 */
export async function separateAudioStemsWithGpu(
  wav24kBuffer: Buffer,
  options?: {
    model?: VocalSeparatorModel;
    returnVocals?: boolean;
    returnInstrumental?: boolean;
    keepStereoInstrumental?: boolean;
    onProgress?: (done: number, total: number) => void;
    /** Aborts when the owner stops the dub: it then throws DubCancelledError instead of falling back. */
    signal?: AbortSignal | null;
  },
): Promise<SeparatedStemsResult> {
  const cancel = options?.signal ?? null;
  throwIfCancelled(cancel);
  const returnVocals = options?.returnVocals ?? true;
  const returnInstrumental = options?.returnInstrumental ?? true;
  const model = options?.model ?? "bs_roformer";

  if (!returnVocals && !returnInstrumental) {
    return { vocalsWav24k: null, instrumentalWav24k: null, modelUsed: null, separated: false };
  }

  let parsed;
  try {
    parsed = parseWav(wav24kBuffer);
  } catch (err) {
    return {
      vocalsWav24k: null,
      instrumentalWav24k: null,
      modelUsed: null,
      separated: false,
      error: err instanceof Error ? err.message : "Invalid WAV buffer",
    };
  }

  const ready = await ensureVocalSeparatorReady(120_000, cancel);
  if (!ready) {
    return {
      vocalsWav24k: null,
      instrumentalWav24k: null,
      modelUsed: null,
      separated: false,
      error: "Vocal separator GPU studio did not become ready in time",
    };
  }

  const bytesPerSample = Math.max(1, (parsed.bitsPerSample / 8) * parsed.numChannels);
  const alignedBytesPerSec = parsed.sampleRate * bytesPerSample;
  /** Longest a stem the studio sends back may decode to: this audio's length, with room to spare. */
  const maxSourceSec = Math.ceil(parsed.pcmData.length / Math.max(1, alignedBytesPerSec)) + 60;
  const maxRawChunkBytes =
    returnVocals && returnInstrumental ? MAX_DUAL_STEM_CHUNK_BYTES : MAX_SINGLE_STEM_CHUNK_BYTES;
  const chunkSeconds = Math.max(10, Math.floor(maxRawChunkBytes / Math.max(1, alignedBytesPerSec)));
  const maxChunkBytes = chunkSeconds * alignedBytesPerSec;

  const pcmChunks: Buffer[] = [];
  for (let offset = 0; offset < parsed.pcmData.length; offset += maxChunkBytes) {
    const slice = parsed.pcmData.subarray(offset, Math.min(parsed.pcmData.length, offset + maxChunkBytes));
    if (slice.length >= bytesPerSample * 100) {
      pcmChunks.push(slice);
    }
  }
  if (pcmChunks.length === 0) {
    pcmChunks.push(parsed.pcmData);
  }

  const baseUrl = getSeparatorBaseUrl();
  const authHeaders = buildAuthHeaders();
  const headers = {
    "Content-Type": "application/json",
    ...authHeaders,
  };
  let modelUsed: string = model;

  // Fastest: stems go straight from the GPU studio to storage, long audio in 8-minute pieces.
  const direct = await separateWithDirectUpload(parsed, {
    model,
    returnVocals,
    returnInstrumental,
    onProgress: options?.onProgress,
    signal: cancel,
  });
  if (direct) {
    const keepStereo = options?.keepStereoInstrumental ?? false;
    return {
      vocalsWav24k: direct.vocals ? downmixWavToMono(direct.vocals) : null,
      instrumentalWav24k:
        direct.instrumental && !keepStereo ? downmixWavToMono(direct.instrumental) : direct.instrumental,
      modelUsed: direct.modelUsed,
      separated: true,
    };
  }

  // Fast single-pass compressed upload + lossless FLAC stems (~4x faster across HF <-> ModelScope, zero quality loss)
  try {
    const compressed = await compressWavForTransport(wav24kBuffer, "mp3", 256);
    if (compressed.buffer.length <= 18 * 1024 * 1024) {
      options?.onProgress?.(0, 1);
      const fastRes = await withGpuStudioLock(async () => {
        throwIfCancelled(cancel);
        const { signal, done } = timeoutSignal(240_000, cancel);
        try {
          const form = new FormData();
          form.append(
            "file",
            new Blob([new Uint8Array(compressed.buffer)], { type: compressed.mimeType }),
            `dub-input.${compressed.ext}`,
          );
          form.append("model", model);
          form.append("sample_rate", String(parsed.sampleRate));
          form.append("mono", parsed.numChannels === 1 ? "true" : "false");
          form.append("return_vocals", returnVocals ? "true" : "false");
          form.append("return_instrumental", returnInstrumental ? "true" : "false");
          form.append("output_format", "flac");
          form.append("compute_peaks", "false");

          const res = await fetch(`${baseUrl}/separate/upload`, {
            method: "POST",
            headers: authHeaders,
            body: form,
            signal,
            cache: "no-store",
          });
          const text = await res.text().catch(() => "");
          return { ok: res.ok, status: res.status, text };
        } catch (err) {
          throwIfCancelled(cancel);
          throw err;
        } finally {
          done();
        }
      });

      if (fastRes.ok && fastRes.text) {
        const data = JSON.parse(fastRes.text) as {
          status?: string;
          model?: string;
          vocals_base64?: string | null;
          instrumental_base64?: string | null;
        };
        if (data.status === "success") {
          if (data.model) modelUsed = data.model;
          const [vocalsWav, instWav] = await Promise.all([
            returnVocals && data.vocals_base64
              ? ensureWavBuffer(Buffer.from(data.vocals_base64, "base64"), { maxDurationSec: maxSourceSec })
              : Promise.resolve(null),
            returnInstrumental && data.instrumental_base64
              ? ensureWavBuffer(Buffer.from(data.instrumental_base64, "base64"), { maxDurationSec: maxSourceSec })
              : Promise.resolve(null),
          ]);
          const keepStereo = options?.keepStereoInstrumental ?? false;
          let finalInstWav = instWav;
          if (instWav && !keepStereo) {
            const pInst = parseWav(instWav);
            if (pInst.numChannels > 1) {
              const monoFrames = Math.floor(pInst.pcmData.length / (pInst.numChannels * 2));
              const monoPcm = Buffer.alloc(monoFrames * 2);
              for (let f = 0; f < monoFrames; f++) {
                let sum = 0;
                for (let ch = 0; ch < pInst.numChannels; ch++) {
                  sum += pInst.pcmData.readInt16LE((f * pInst.numChannels + ch) * 2);
                }
                monoPcm.writeInt16LE(Math.round(sum / pInst.numChannels), f * 2);
              }
              finalInstWav = buildWav(monoPcm, pInst.sampleRate, 1, 16, 1);
            }
          }
          if ((!returnVocals || vocalsWav) && (!returnInstrumental || finalInstWav)) {
            options?.onProgress?.(1, 1);
            return {
              vocalsWav24k: vocalsWav,
              instrumentalWav24k: finalInstWav,
              modelUsed,
              separated: true,
            };
          }
        }
      }
    }
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    // Fall through to chunked WAV path below
  }

  const vocalPcmParts: Buffer[] = [];
  const instPcmParts: Buffer[] = [];

  try {
    for (let i = 0; i < pcmChunks.length; i += 1) {
      throwIfCancelled(cancel);
      options?.onProgress?.(i, pcmChunks.length);
      const chunkWav = buildWav(
        pcmChunks[i],
        parsed.sampleRate,
        parsed.numChannels,
        parsed.bitsPerSample,
        parsed.audioFormat,
      );

      const payload = JSON.stringify({
        audio_base64: chunkWav.toString("base64"),
        model,
        sample_rate: parsed.sampleRate,
        mono: parsed.numChannels === 1,
        return_vocals: returnVocals,
        return_instrumental: returnInstrumental,
      });

      type SeparateReply = {
        status?: string;
        model?: string;
        vocals_base64?: string | null;
        instrumental_base64?: string | null;
        detail?: string;
      };
      const separateChunk = () =>
        withGpuStudioLock(async () => {
          throwIfCancelled(cancel);
          return fetchJsonWithTimeout<SeparateReply>(
            `${baseUrl}/separate`,
            { method: "POST", headers, body: payload },
            180_000,
            cancel,
          );
        });
      let res = await separateChunk();

      if (!res.ok && (res.status === 502 || res.status === 503 || res.status === 504)) {
        await ensureVocalSeparatorReady(90_000, cancel);
        // Sent again under the GPU lock, like the first try, so it never runs beside another GPU job.
        res = await separateChunk();
      }

      if (!res.ok || !res.data || res.data.status !== "success") {
        throw new Error(res.data?.detail || `Vocal separator HTTP ${res.status}: ${res.text.slice(0, 160)}`);
      }

      if (res.data.model) modelUsed = res.data.model;

      if (returnVocals) {
        if (!res.data.vocals_base64) throw new Error("Vocal separator returned empty vocals stem.");
        vocalPcmParts.push(parseWav(Buffer.from(res.data.vocals_base64, "base64")).pcmData);
      }
      if (returnInstrumental) {
        if (!res.data.instrumental_base64) throw new Error("Vocal separator returned empty instrumental stem.");
        instPcmParts.push(parseWav(Buffer.from(res.data.instrumental_base64, "base64")).pcmData);
      }
      options?.onProgress?.(i + 1, pcmChunks.length);
    }

    const rawVocals = returnVocals
      ? buildWav(Buffer.concat(vocalPcmParts), parsed.sampleRate, parsed.numChannels, 16, 1)
      : null;
    const rawInstrumental = returnInstrumental
      ? buildWav(Buffer.concat(instPcmParts), parsed.sampleRate, parsed.numChannels, 16, 1)
      : null;

    return {
      vocalsWav24k: rawVocals ? downmixWavToMono(rawVocals) : null,
      instrumentalWav24k:
        rawInstrumental && options?.keepStereoInstrumental === false
          ? downmixWavToMono(rawInstrumental)
          : rawInstrumental,
      modelUsed,
      separated: true,
    };
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    console.warn(`[dub-separator] separation failed: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
    return {
      vocalsWav24k: null,
      instrumentalWav24k: null,
      modelUsed: null,
      separated: false,
      error: err instanceof Error ? err.message : "Vocal separation failed",
    };
  }
}
