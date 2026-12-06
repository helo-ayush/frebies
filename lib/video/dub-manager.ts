import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CustomVoiceInput, VoiceId } from "@/components/tool/audio/tts/model";
import { getPresetVoiceReference, getPresetVoiceReferenceAsync } from "@/lib/audio/voice-presets";
import { getTtsManager } from "@/lib/audio/tts-manager";
import { estimateMaxNewTokens } from "@/lib/audio/tts-text";
import { getGenerationStore } from "@/lib/storage/generation-store";
import { DEFAULT_GENERATION_TTL_MS } from "@/lib/storage/retention";
import {
  assembleDubbedSpeechTrack,
  fitEditedLine,
  keepOriginalBetweenLines,
  remixSpeechTrack,
  replaceLinesInSpeechTrack,
} from "./dub-audio";
import {
  deleteDubEditKit,
  loadDubEditKit,
  pruneDubEditKits,
  saveDubEditKit,
  saveDubEditSpeech,
  type DubEditKit,
} from "./dub-edit";
import {
  buildGroupTexts,
  continuesSentence,
  endsClause,
  planVoiceGroups,
  spokenLength,
  splitTake,
} from "./dub-groups";
import { parseWav, trimChunkSilence } from "@/lib/audio/wav-utils";
import {
  encodeWav24kToDeepgramMp3,
  orderSpeakersByAppearance,
  phrasesFromWords,
  prepareAudioForDeepgramAndVad,
  transcribeAudioWithDeepgram,
} from "./dub-deepgram";
import { listenBackToTakes } from "./dub-listen-check";
import {
  synthesizeWithIndexTtsPool,
  type IndexTtsSegmentTask,
  type IndexTtsSpeakerToRegister,
} from "./dub-indextts";
import {
  buildDubGlossary,
  fitLinesToTime,
  glossaryFor,
  translateDubSegments,
  type DubGlossary,
  type DubRunGlossary,
} from "./dub-translate";
import {
  extractMultiSpeakerCloneReferences,
  extractVad20sCloneReference,
  findSpeechPauses,
  joinReferenceClips,
  sliceSegmentEmotionAudio,
  type ExtractedVadReference,
} from "./dub-vad";
import { separateAudioStemsWithGpu } from "./dub-vocal-separator";
import { annotateSegmentsWithQwenEmotion } from "./dub-qwen-emotion";
import {
  DUB_TONES,
  INDEXTTS_SUPPORTED_LANGS,
  MAX_DUB_DURATION_SEC,
  buildDualSrtFromSegments,
  buildSrtFromSegments,
  buildVttFromSegments,
  getDubLanguageLabel,
  type DubAlignedSegment,
  type DubCloneSource,
  type DubJobSnapshot,
  type DubJobStatus,
  type DubLanguageCode,
  type DubSegment,
  type DubTargetLanguageCode,
  type DubTone,
  type DubTtsEngine,
  type DubVoiceMode,
  type VadReferenceInfo,
} from "./dub-types";

export const DUB_TOOL_SLUG = "video/dubbing";
const DUB_MANAGER_REVISION = 6;
/** A take shorter than this carries too little of the original delivery to be worth its own voice. */
const OWN_DELIVERY_MIN_SEC = 2.5;
/** A take whose words are more than this share unheard is voiced again. */
const LISTEN_REVOICE_MISS = 0.45;
/** When the typical take already misses this much, recognition is the weak part: no re-voicing. */
const LISTEN_UNRELIABLE_MEDIAN = 0.3;
/** About a second each to register, so a long video gives its own delivery to this many takes at most. */
const OWN_DELIVERY_MAX_TAKES = 150;

function prepareIndexTtsLine(seg: DubSegment): string {
  const raw = (seg.translatedText || seg.sourceText || "").trim();
  if (!raw) return "";
  return raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function estimateSourceWords(text: string): number {
  const clean = text.replace(/\[[^\]]*\]/g, " ").replace(/<[^>]+>/g, " ").trim();
  if (!clean) return 0;
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length <= 2 && clean.replace(/\s+/g, "").length >= 10) {
    return Math.max(parts.length, Math.round(clean.replace(/\s+/g, "").length / 2.2));
  }
  return parts.length;
}

/**
 * Convert XML/SSML cues into native square-bracket Drama 3 expression tags and ensure
 * slow source speakers or untagged lines receive rich delivery & pacing cues before TTS.
 */
function prepareDubLineForSynthesis(seg: DubSegment, tone: DubTone): string {
  const raw = (seg.translatedText || seg.sourceText || "").trim();
  if (!raw) return "";

  let line = raw
    .replace(/<slow>/gi, "[calm] ")
    .replace(/<fast>/gi, "[excited] ")
    .replace(/<\/?(?:slow|fast|emphasis|whisper|prosody|break)\b[^>]*>/gi, " ")
    .replace(/\[pause\]/gi, "... ")
    .replace(/<\|?(?:[a-z0-9_:-]+)\|?>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const srcDur = Math.max(0.6, seg.endSec - seg.startSec);
  const srcWords = estimateSourceWords(seg.sourceText || raw);
  const srcWps = srcWords / srcDur;
  const hasLeadingTag = /^\s*\[[^\]]+\]/.test(line);
  const heardCue =
    (seg.audioDirection && seg.audioDirection.trim()) ||
    (seg.emotion && seg.emotion !== "neutral" ? seg.emotion.trim() : "");

  if (srcWords >= 2 && srcWps < 1.8) {
    if (!hasLeadingTag) {
      line = `[${heardCue || "calm, deliberate"}] ${line}`;
    }
    if (!line.includes("...")) {
      line = line.replace(/,\s+(?=[^\s])/g, "... ");
    }
  } else if (!hasLeadingTag) {
    let defaultTag = heardCue ? `[${heardCue}]` : "[conversational]";
    if (!heardCue) {
      if (/\?\s*$/.test(line)) {
        defaultTag = "[curious]";
      } else if (/!\s*$/.test(line)) {
        defaultTag = "[emphatic, energetic]";
      } else if (line.includes("...") || line.includes("—")) {
        defaultTag = "[calm]";
      } else if (tone === "cheerful") {
        defaultTag = "[cheerful]";
      } else if (tone === "narration") {
        defaultTag = "[calm, steady]";
      }
    }
    line = `${defaultTag} ${line}`;
  }

  if (seg.audioEvents && seg.audioEvents.length > 0) {
    const firstEv = seg.audioEvents[0].trim().toLowerCase();
    if (firstEv && !line.toLowerCase().includes(`[${firstEv}]`)) {
      line = `[${firstEv}] ${line}`;
    }
  }

  return line.replace(/\s+/g, " ").trim();
}

/**
 * The voice the user picked for one speaker. Speakers are numbered in the order they first talk
 * (0 = the first voice heard). Anyone in the video beyond this list gets their own voice cloned.
 */
export type SpeakerVoiceInput = {
  speaker: number;
  /** auto: clone this speaker's own voice; studio: a ready-made voice; custom: a recording or saved voice. */
  source: "auto" | "studio" | "custom";
  voiceId?: VoiceId;
  audioBase64?: string;
  text?: string;
  name?: string;
};

export type CreateDubJobInput = {
  ownerId: string;
  sourceVideoName: string;
  mediaKind?: "video" | "audio";
  durationSeconds: number;
  sourceLanguage: DubLanguageCode;
  targetLanguage: DubTargetLanguageCode;
  voiceMode: DubVoiceMode;
  cloneSource?: DubCloneSource;
  voiceId: VoiceId;
  customVoice?: CustomVoiceInput | null;
  /** One voice per speaker, in the order they first talk. When given it wins over voiceMode and customVoice. */
  speakerVoices?: SpeakerVoiceInput[] | null;
  tone: DubTone;
  keepBackground: boolean;
  backgroundLevel: number;
  syncToTimeline: boolean;
  preferredStudio: string;
  segments: DubSegment[];
  skipTranslation?: boolean;
  vadReferenceInfo?: VadReferenceInfo | null;
  modelUsed?: string | null;
  /** Optional raw audio bytes uploaded from browser (for full Deepgram+OpenRouter pipeline and/or background ducking). */
  sourceAudioBuffer?: Buffer | null;
  sourceAudioMimeType?: string;
  sourceAudioExt?: string;
};

/**
 * One upload dubbed into several languages. The first dub separates the voice and music and transcribes
 * the speech; the others reuse both from disk and only translate, voice and mix.
 */
type DubGroup = {
  dir: string;
  /** Dubs of the group that still need the shared files. */
  remaining: number;
  sourcePath: string | null;
  stems: { vocals: string | null; background: string | null; backgroundIsCleanStem: boolean } | null;
  transcript: string | null;
  /** Every language of the run, so the glossary is written for all of them at once. */
  languages: DubTargetLanguageCode[];
  /** The run's glossary, read once from the transcript by the first language that translates. */
  glossary: Promise<DubRunGlossary | null> | null;
};

type InternalDubJob = {
  id: string;
  ownerId: string;
  groupId?: string | null;
  groupOrder?: number;
  /** Set once this dub let go of its uploaded audio (its share of it, in a multi-language run). */
  sourceReleased?: boolean;
  input: Omit<CreateDubJobInput, "sourceAudioBuffer">;
  tempSourceAudioPath: string | null;
  status: DubJobStatus;
  progress: number;
  stageLabel: string;
  assignedStudioLabel: string | null;
  bootStartedAt: number | null;
  segmentsDone: number;
  segmentsTotal: number;
  createdAt: number;
  completedAt: number | null;
  expiresAt: number;
  ttlMs: number;
  storageProvider: "local" | "r2" | null;
  mimeType: string | null;
  byteLength: number | null;
  durationSeconds: number;
  peaks: number[];
  voiceLabel: string;
  fileName: string;
  videoGenId: string | null;
  detectedLanguage: string | null;
  srtText: string;
  vttText: string;
  sourceSrtText: string;
  sourceVttText: string;
  dualSrtText: string;
  vadReferenceInfo: VadReferenceInfo | null;
  modelUsed: string | null;
  alignedSegments: DubAlignedSegment[];
  error: string | null;
  /** Set when the owner cancels: the job stops at the next step and keeps nothing. */
  cancelled?: boolean;
  editable?: boolean;
  editing?: boolean;
  revision?: number;
  lastEditError?: string | null;
};

type DubStoredMeta = {
  sourceLanguage?: string;
  detectedLanguage?: string | null;
  targetLanguage?: string;
  voiceLabel?: string;
  sourceVideoName?: string;
  mediaKind?: "video" | "audio";
  keepBackground?: boolean;
  backgroundLevel?: number;
  peaks?: number[];
  srtText?: string;
  vttText?: string;
  sourceSrtText?: string;
  sourceVttText?: string;
  dualSrtText?: string;
  vadReferenceInfo?: VadReferenceInfo | null;
  modelUsed?: string | null;
  segments?: DubAlignedSegment[];
  videoGenId?: string | null;
  groupId?: string | null;
  groupOrder?: number;
  editable?: boolean;
  revision?: number;
  stageLabel?: string;
  assignedStudioLabel?: string | null;
  startedAt?: number;
};

/**
 * Moves a job's progress smoothly from `from` toward `to` while one long step runs, so the bar never
 * sits still. It slows as it nears the end and never reaches `to`: the step itself sets that when it is done.
 * Returns the function that stops it.
 */
function creepProgress(
  job: { progress: number; status: string },
  from: number,
  to: number,
  expectedMs: number,
): () => void {
  const started = Date.now();
  job.progress = Math.max(job.progress, from);
  const timer = setInterval(() => {
    // A job that ended, however it ended, needs no more steps.
    if (job.status === "failed" || job.status === "completed") {
      clearInterval(timer);
      return;
    }
    const share = 1 - Math.exp(-(Date.now() - started) / Math.max(1000, expectedMs));
    job.progress = Math.max(job.progress, Math.floor(from + (to - from) * 0.92 * share));
  }, 1000);
  return () => clearInterval(timer);
}

class VideoDubManagerCore {
  public readonly revision = DUB_MANAGER_REVISION;
  private readonly store = getGenerationStore();
  private readonly cacheRoot = path.join(os.tmpdir(), "frebies-dub-cache");
  private readonly jobs = new Map<string, InternalDubJob>();
  private readonly groups = new Map<string, DubGroup>();
  private readonly pendingQueue: string[] = [];
  private activeJobs = 0;
  private readonly maxConcurrent = 1;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
      // Shared files of multi-language runs a restart cut short: their dubs are marked failed below.
      await fsp.rm(path.join(this.cacheRoot, "groups"), { recursive: true, force: true }).catch(() => {});
      await this.restoreRecentJobs();
      this.initialized = true;
      // Edit files of dubs that expired or were deleted while the worker was away.
      const live = new Set(Array.from(this.jobs.values()).filter((j) => j.expiresAt > Date.now()).map((j) => j.id));
      void pruneDubEditKits(this.cacheRoot, live, DEFAULT_GENERATION_TTL_MS + 60 * 60_000)
        .then((n) => {
          if (n > 0) console.info(`[dub] removed edit files of ${n} dub(s) that are gone`);
        })
        .catch(() => {});
    })();

    return this.initPromise;
  }

  private async restoreRecentJobs(): Promise<void> {
    const now = Date.now();
    try {
      const files = await fsp.readdir(path.join(this.cacheRoot, "jobs"));
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const full = path.join(this.cacheRoot, "jobs", file);
        try {
          const parsed = JSON.parse(await fsp.readFile(full, "utf8")) as InternalDubJob;
          if (!parsed?.id || parsed.expiresAt <= now) {
            await fsp.unlink(full).catch(() => {});
            continue;
          }
          if (parsed.status !== "completed" && parsed.status !== "failed") {
            parsed.status = "failed";
            parsed.error = "Interrupted by server restart. Please start again.";
            parsed.stageLabel = "Failed";
          }
          this.jobs.set(parsed.id, parsed);
        } catch {
          await fsp.unlink(full).catch(() => {});
        }
      }
    } catch {
      // ignore missing cache dir
    }

    const [stored, storedVideos] = await Promise.all([
      this.store.listGenerations({ toolSlug: DUB_TOOL_SLUG, limit: 80 }),
      this.store.listGenerations({ toolSlug: `${DUB_TOOL_SLUG}-video`, limit: 80 }),
    ]);
    const videoByParentId = new Map<string, string>();
    for (const vid of storedVideos) {
      const m = vid.meta as { parentDubJobId?: string } | null;
      if (m?.parentDubJobId) {
        videoByParentId.set(m.parentDubJobId, vid.id);
      }
    }

    for (const rec of stored) {
      if (this.jobs.has(rec.id)) continue;
      const meta = (rec.meta ?? {}) as DubStoredMeta;
      const aligned = Array.isArray(meta.segments) ? meta.segments : [];
      this.jobs.set(rec.id, {
        id: rec.id,
        ownerId: rec.ownerId,
        groupId: meta.groupId ?? null,
        groupOrder: meta.groupOrder ?? 0,
        editable: Boolean(meta.editable),
        revision: meta.revision ?? 0,
        input: {
          ownerId: rec.ownerId,
          sourceVideoName: meta.sourceVideoName || rec.fileName,
          mediaKind: meta.mediaKind || "video",
          durationSeconds: rec.durationSeconds ?? 0,
          sourceLanguage: (meta.sourceLanguage as DubLanguageCode) || "auto",
          targetLanguage: (meta.targetLanguage as DubTargetLanguageCode) || "hi",
          voiceMode: "preset",
          cloneSource: "auto_vad",
          voiceId: "aria",
          tone: "natural",
          keepBackground: meta.keepBackground ?? true,
          backgroundLevel: meta.backgroundLevel ?? 0.55,
          syncToTimeline: true,
          preferredStudio: "auto",
          segments: [],
        },
        tempSourceAudioPath: null,
        status: "completed",
        progress: 100,
        stageLabel: meta.stageLabel || "Completed",
        assignedStudioLabel: meta.assignedStudioLabel ?? null,
        bootStartedAt: null,
        segmentsDone: aligned.length,
        segmentsTotal: aligned.length,
        createdAt: rec.createdAt,
        completedAt: rec.completedAt,
        expiresAt: rec.expiresAt,
        ttlMs: rec.ttlMs,
        storageProvider: rec.storageProvider,
        mimeType: rec.mimeType,
        byteLength: rec.byteLength,
        durationSeconds: rec.durationSeconds ?? 0,
        peaks: Array.isArray(meta.peaks) ? meta.peaks : [],
        voiceLabel: meta.voiceLabel || "Cloned speaker",
        fileName: rec.fileName,
        videoGenId: meta.videoGenId ?? videoByParentId.get(rec.id) ?? null,
        detectedLanguage: meta.detectedLanguage ?? null,
        srtText: meta.srtText || "",
        vttText: meta.vttText || "",
        sourceSrtText: meta.sourceSrtText || (aligned.length > 0 ? buildSrtFromSegments(aligned, false) : ""),
        sourceVttText: meta.sourceVttText || (aligned.length > 0 ? buildVttFromSegments(aligned, false) : ""),
        dualSrtText: meta.dualSrtText || (aligned.length > 0 ? buildDualSrtFromSegments(aligned) : ""),
        vadReferenceInfo: meta.vadReferenceInfo ?? null,
        modelUsed: meta.modelUsed ?? null,
        alignedSegments: aligned,
        error: null,
      });
    }
  }

  private async persistPendingJob(job: InternalDubJob): Promise<void> {
    try {
      await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
      const target = path.join(this.cacheRoot, "jobs", `${job.id}.json`);
      if (job.status === "completed") {
        await fsp.unlink(target).catch(() => {});
        return;
      }
      const safeCustom = job.input.customVoice
        ? { ...job.input.customVoice, audioBase64: "" }
        : null;
      const serializable: InternalDubJob = {
        ...job,
        tempSourceAudioPath: null,
        input: {
          ...job.input,
          customVoice: safeCustom,
        },
      };
      await fsp.writeFile(target, JSON.stringify(serializable), "utf8");
    } catch {
      // non-fatal
    }
  }

  public async enqueueJob(input: CreateDubJobInput): Promise<DubJobSnapshot> {
    await this.ensureInitialized();
    const id = `dub_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    let tempSourceAudioPath: string | null = null;
    if (input.sourceAudioBuffer && input.sourceAudioBuffer.length > 0) {
      await fsp.mkdir(path.join(this.cacheRoot, "tmp"), { recursive: true });
      const ext = (input.sourceAudioExt || "wav").replace(/[^a-z0-9]/gi, "") || "wav";
      tempSourceAudioPath = path.join(this.cacheRoot, "tmp", `${id}.${ext}`);
      await fsp.writeFile(tempSourceAudioPath, input.sourceAudioBuffer);
    }
    const job = this.buildJob(id, input, tempSourceAudioPath, null, 0);
    this.jobs.set(id, job);
    this.pendingQueue.push(id);
    this.refreshQueueLabels();
    await this.persistPendingJob(job);
    this.pumpQueue();
    return this.toSnapshot(job);
  }

  /**
   * Dubs one upload into several languages. The audio is stored once; the dubs run one after another,
   * and every dub after the first reuses the first one's voice separation and transcript.
   */
  public async enqueueJobs(
    input: CreateDubJobInput,
    targetLanguages: DubTargetLanguageCode[],
  ): Promise<DubJobSnapshot[]> {
    const languages = Array.from(new Set(targetLanguages));
    if (languages.length <= 1) {
      return [await this.enqueueJob({ ...input, targetLanguage: languages[0] ?? input.targetLanguage })];
    }
    await this.ensureInitialized();
    const groupId = `grp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const dir = path.join(this.cacheRoot, "groups", groupId);
    await fsp.mkdir(dir, { recursive: true });
    let sourcePath: string | null = null;
    if (input.sourceAudioBuffer && input.sourceAudioBuffer.length > 0) {
      const ext = (input.sourceAudioExt || "wav").replace(/[^a-z0-9]/gi, "") || "wav";
      sourcePath = path.join(dir, `source.${ext}`);
      await fsp.writeFile(sourcePath, input.sourceAudioBuffer);
    }
    this.groups.set(groupId, {
      dir,
      remaining: languages.length,
      sourcePath,
      stems: null,
      transcript: null,
      languages,
      glossary: null,
    });

    const created: InternalDubJob[] = [];
    languages.forEach((language, order) => {
      const id = `dub_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      // A script translated in the page is in one language only: the other dubs translate it themselves.
      const segments =
        language === input.targetLanguage
          ? input.segments
          : input.segments.map((s) => ({ ...s, translatedText: "" }));
      const job = this.buildJob(id, { ...input, targetLanguage: language, segments }, sourcePath, groupId, order);
      this.jobs.set(id, job);
      this.pendingQueue.push(id);
      created.push(job);
    });
    this.refreshQueueLabels();
    for (const job of created) await this.persistPendingJob(job);
    this.pumpQueue();
    return created.map((job) => this.toSnapshot(job));
  }

  private buildJob(
    id: string,
    input: CreateDubJobInput,
    tempSourceAudioPath: string | null,
    groupId: string | null,
    groupOrder: number,
  ): InternalDubJob {
    const now = Date.now();
    const ttlMs = DEFAULT_GENERATION_TTL_MS;

    const cleanStem =
      input.sourceVideoName
        .replace(/\.[^/.]+$/, "")
        .replace(/[^a-z0-9-_]+/gi, "-")
        .slice(0, 42) || "media";
    const fileName = `${cleanStem}-dub-${input.targetLanguage}.mp3`;

    let voiceLabel = "Original speaker (VAD 20s clone)";
    const only = input.speakerVoices && input.speakerVoices.length === 1 ? input.speakerVoices[0] : null;
    if (input.speakerVoices && input.speakerVoices.length > 1) {
      voiceLabel = `${input.speakerVoices.length} speaker voices`;
    } else if (only?.source === "studio" && only.voiceId) {
      voiceLabel = getPresetVoiceReference(only.voiceId)?.name ?? only.voiceId;
    } else if (only?.source === "custom") {
      voiceLabel = only.name || "Custom voice";
    } else if (input.voiceMode === "preset") {
      voiceLabel = getPresetVoiceReference(input.voiceId)?.name ?? input.voiceId;
    } else if (input.customVoice?.name?.trim()) {
      voiceLabel = input.customVoice.name.trim();
    }

    const { sourceAudioBuffer: _discard, ...restInput } = input;
    void _discard;

    return {
      id,
      ownerId: input.ownerId,
      groupId,
      groupOrder,
      input: restInput,
      tempSourceAudioPath,
      status: "queued",
      progress: 4,
      stageLabel:
        restInput.segments.length === 0 && tempSourceAudioPath
          ? "Queued for Deepgram ASR & OpenRouter chunking..."
          : "Preparing dubbing timeline...",
      assignedStudioLabel: null,
      bootStartedAt: null,
      segmentsDone: 0,
      segmentsTotal: restInput.segments.length,
      createdAt: now,
      completedAt: null,
      expiresAt: now + ttlMs,
      ttlMs,
      storageProvider: null,
      mimeType: null,
      byteLength: null,
      durationSeconds: Math.min(MAX_DUB_DURATION_SEC, Math.max(1, input.durationSeconds || 5)),
      peaks: [],
      voiceLabel,
      fileName,
      videoGenId: null,
      detectedLanguage: null,
      srtText: "",
      vttText: "",
      sourceSrtText: "",
      sourceVttText: "",
      dualSrtText: "",
      vadReferenceInfo: input.vadReferenceInfo ?? null,
      modelUsed: input.modelUsed ?? null,
      alignedSegments: [],
      error: null,
    };
  }

  /**
   * Lets go of a dub's uploaded audio. A dub of a multi-language run only lets go of its share:
   * the shared audio, stems and transcript are removed once the last dub of the run is done with them.
   */
  private async releaseSource(job: InternalDubJob): Promise<void> {
    const group = job.groupId ? this.groups.get(job.groupId) : undefined;
    if (!group) {
      if (job.tempSourceAudioPath) await fsp.unlink(job.tempSourceAudioPath).catch(() => {});
      job.tempSourceAudioPath = null;
      return;
    }
    if (job.sourceReleased) return;
    job.sourceReleased = true;
    job.tempSourceAudioPath = null;
    group.remaining -= 1;
    if (group.remaining <= 0) {
      this.groups.delete(job.groupId!);
      await fsp.rm(group.dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private refreshQueueLabels(): void {
    let pos = 1;
    for (const qId of this.pendingQueue) {
      const queuedJob = this.jobs.get(qId);
      if (!queuedJob || queuedJob.status !== "queued") continue;
      queuedJob.stageLabel =
        this.activeJobs > 0 || pos > 1
          ? `Waiting in line (#${pos})...`
          : queuedJob.input.segments.length === 0 && queuedJob.tempSourceAudioPath
            ? "Getting things ready..."
            : "Preparing dubbing timeline...";
      pos += 1;
    }
  }

  private pumpQueue(): void {
    while (this.activeJobs < this.maxConcurrent && this.pendingQueue.length > 0) {
      const nextId = this.pendingQueue.shift()!;
      const job = this.jobs.get(nextId);
      if (!job || job.status !== "queued") continue;
      this.activeJobs += 1;
      this.refreshQueueLabels();
      void this.executeJob(job).finally(() => {
        this.activeJobs = Math.max(0, this.activeJobs - 1);
        this.refreshQueueLabels();
        this.pumpQueue();
      });
    }
  }

  private async executeJob(job: InternalDubJob): Promise<void> {
    const ttsManager = getTtsManager();
    const dubEngine: DubTtsEngine =
      process.env.DUB_TTS_ENGINE === "drama3"
        ? "drama3"
        : process.env.DUB_TTS_ENGINE === "indextts"
          ? "indextts"
          : "s2pro";
    let backgroundWavBuffer: Buffer | null = null;
    /** What the edit files need from the voicing step: the voices and how lines were voiced. */
    let editVoices: Pick<DubEditKit, "speakerOf" | "fallbackSpeakerId" | "speakers" | "synth" | "engine"> | null = null;
    let backgroundIsCleanStem = false;

    try {
      let workingSegments = job.input.segments.map((s) => ({ ...s }));
      /** Stops here when the owner cancelled. */
      const stillWanted = () => {
        if (job.cancelled) throw new Error("Cancelled.");
      };
      let customVoiceToUse = job.input.customVoice ? { ...job.input.customVoice } : null;
      const cast = job.input.speakerVoices && job.input.speakerVoices.length > 0 ? job.input.speakerVoices : null;
      // With a cast, anyone not on it is cloned from the file, so the speakers are always profiled.
      const wantsAuto = cast ? true : job.input.voiceMode === "clone" && !customVoiceToUse?.audioBase64;
      let multiSpeakerRefs: Map<number, ExtractedVadReference> | null = null;
      /** True when this job translated the lines itself: only then may it rewrite them. */
      let translatedHere = false;
      /** What the video is about and how its names and terms read in this language. */
      let glossary: DubGlossary | null = null;
      /** Written once per run (every language at once), then shared by its languages. */
      const loadGlossary = async (sourceTexts: string[], sourceLanguage: string) => {
        const group = job.groupId ? (this.groups.get(job.groupId) ?? null) : null;
        const build = () =>
          buildDubGlossary({
            sourceTexts,
            sourceLanguage,
            targetLanguages: group?.languages ?? [job.input.targetLanguage],
          });
        let run: DubRunGlossary | null;
        if (group) {
          group.glossary ??= build();
          run = await group.glossary;
        } else {
          run = await build();
        }
        glossary = glossaryFor(run, job.input.targetLanguage);
        if (glossary) {
          console.info(`[dub ${job.id}] glossary: ${glossary.terms.length} fixed term(s); topic: ${glossary.theme.slice(0, 120)}`);
        }
      };
      let dominantSpeakerId = 0;

      // Prepare source audio on disk if provided (used for Deepgram ASR, VAD clone, or background mix)
      let preparedAudio: {
        wav24kBuffer: Buffer;
        wav24kStereoBuffer: Buffer;
        deepgramPayload: Buffer;
        deepgramMimeType: string;
        durationSeconds: number;
      } | null = null;
      let cleanVocalsWav24k: Buffer | null = null;

      if (job.tempSourceAudioPath) {
        const rawBuf = await fsp.readFile(job.tempSourceAudioPath);
        preparedAudio = await prepareAudioForDeepgramAndVad(
          rawBuf,
          job.input.sourceAudioMimeType,
          job.input.sourceAudioExt,
        );
        if (preparedAudio.durationSeconds > 1) {
          job.durationSeconds = Math.min(MAX_DUB_DURATION_SEC, preparedAudio.durationSeconds);
          job.input.durationSeconds = job.durationSeconds;
        }
        cleanVocalsWav24k = preparedAudio.wav24kBuffer;

        const needInstrumental = job.input.keepBackground;
        // Skip GPU vocal separation completely when user switched "Retain background audio" OFF (vocals-only fast path).
        const needVocals = job.input.keepBackground && (workingSegments.length === 0 || wantsAuto);
        if (!job.input.keepBackground) {
          console.info(`[dub ${job.id}] keepBackground=false: skipping BS-RoFormer GPU vocal separation (vocals-only fast path).`);
        }
        const group = job.groupId ? (this.groups.get(job.groupId) ?? null) : null;
        const sharedStems = group?.stems ?? null;

        if ((needVocals || needInstrumental) && sharedStems) {
          // An earlier language of this run already separated the voice and music.
          job.status = "separating";
          job.stageLabel = "Reusing the separated voice and music...";
          if (sharedStems.vocals) cleanVocalsWav24k = await fsp.readFile(sharedStems.vocals);
          if (needInstrumental) {
            backgroundWavBuffer = sharedStems.background
              ? await fsp.readFile(sharedStems.background)
              : preparedAudio.wav24kStereoBuffer;
            backgroundIsCleanStem = sharedStems.backgroundIsCleanStem;
          }
          job.progress = Math.max(job.progress, 20);
        } else if (needVocals || needInstrumental) {
          job.status = "separating";
          job.progress = 4;
          const stopSeparating = creepProgress(job, 4, 20, Math.max(30_000, job.durationSeconds * 1400));
          job.stageLabel = needInstrumental
            ? "Separating clean vocals & stereo BGM on L20 GPU..."
            : "Separating clean vocals on L20 GPU...";
          const sep = await separateAudioStemsWithGpu(
            needInstrumental ? preparedAudio.wav24kStereoBuffer : preparedAudio.wav24kBuffer,
            {
              model: "bs_roformer",
              returnVocals: needVocals || dubEngine === "s2pro" || dubEngine === "indextts",
              returnInstrumental: needInstrumental,
              keepStereoInstrumental: true,
              onProgress: (done, total) => {
                job.progress = Math.max(job.progress, Math.floor(4 + (16 * done) / Math.max(1, total)));
                if (total > 1) {
                  job.stageLabel = `Separating vocals & stereo BGM on L20 GPU (${done}/${total})...`;
                }
              },
            },
          ).finally(stopSeparating);
          job.progress = Math.max(job.progress, 20);

          if (sep.separated) {
            if (sep.vocalsWav24k) {
              cleanVocalsWav24k = sep.vocalsWav24k;
            }
            if (needInstrumental && sep.instrumentalWav24k) {
              backgroundWavBuffer = sep.instrumentalWav24k;
              backgroundIsCleanStem = true;
            } else if (needInstrumental) {
              backgroundWavBuffer = preparedAudio.wav24kStereoBuffer;
            }
          } else if (needInstrumental) {
            backgroundWavBuffer = preparedAudio.wav24kStereoBuffer;
          }

          // Kept for the other languages of this run.
          if (group) {
            const vocalsPath =
              cleanVocalsWav24k && cleanVocalsWav24k !== preparedAudio.wav24kBuffer ? path.join(group.dir, "vocals.wav") : null;
            const backgroundPath =
              backgroundWavBuffer && backgroundIsCleanStem ? path.join(group.dir, "background.wav") : null;
            try {
              if (vocalsPath) await fsp.writeFile(vocalsPath, cleanVocalsWav24k!);
              if (backgroundPath) await fsp.writeFile(backgroundPath, backgroundWavBuffer!);
              group.stems = { vocals: vocalsPath, background: backgroundPath, backgroundIsCleanStem };
            } catch {
              // The other languages separate again; slower, never wrong.
            }
          }
        }
      }

      // Step 1: If caller submitted raw extracted audio without pre-chunked segments, run Deepgram + VAD + OpenRouter
      if (workingSegments.length === 0) {
        if (!preparedAudio) {
          throw new Error("No dialogue segments or extracted audio supplied.");
        }

        stillWanted();
        job.status = "transcribing";
        job.progress = Math.max(job.progress, 20);
        const stopTranscribing = creepProgress(job, 20, 30, Math.max(6_000, job.durationSeconds * 60));
        job.stageLabel = "Transcribing clean vocal stem word timestamps via Deepgram...";

        const group = job.groupId ? (this.groups.get(job.groupId) ?? null) : null;
        type Transcript = Awaited<ReturnType<typeof transcribeAudioWithDeepgram>>;
        let dg: Transcript | null = null;
        if (group?.transcript) {
          // An earlier language of this run already transcribed the speech.
          job.stageLabel = "Reusing the transcript...";
          dg = (JSON.parse(await fsp.readFile(group.transcript, "utf8")) as Transcript | null) ?? null;
        }
        if (!dg) {
          const dgAudio =
            cleanVocalsWav24k && cleanVocalsWav24k !== preparedAudio.wav24kBuffer
              ? await encodeWav24kToDeepgramMp3(cleanVocalsWav24k)
              : { payload: preparedAudio.deepgramPayload, mimeType: preparedAudio.deepgramMimeType };

          dg = await transcribeAudioWithDeepgram({
            audioBuffer: dgAudio.payload,
            mimeType: dgAudio.mimeType,
            sourceLanguage: job.input.sourceLanguage,
            durationSeconds: preparedAudio.durationSeconds,
            onTripProgress: (idx, total, label) => {
              job.progress = Math.max(job.progress, 20 + Math.round(((idx + 0.5) / Math.max(1, total)) * 10));
              job.stageLabel = `Deepgram ASR ${label}...`;
            },
          });
          if (group && dg.words.length > 0) {
            const transcriptPath = path.join(group.dir, "transcript.json");
            await fsp
              .writeFile(transcriptPath, JSON.stringify(dg), "utf8")
              .then(() => {
                group.transcript = transcriptPath;
              })
              .catch(() => {});
          }
        }

        stopTranscribing();
        job.progress = Math.max(job.progress, 30);
        if (dg.words.length === 0) {
          throw new Error("Deepgram did not detect clear speech in this audio.");
        }

        job.detectedLanguage = dg.detectedLanguage;
        if (dg.durationSeconds > 1) {
          job.durationSeconds = Math.min(MAX_DUB_DURATION_SEC, dg.durationSeconds);
          job.input.durationSeconds = job.durationSeconds;
        }

        // Step 1b: Extract clean speaker reference(s) via VAD + diarization
        if (wantsAuto) {
          job.progress = Math.max(job.progress, 31);
          if (dubEngine === "s2pro" || dubEngine === "indextts") {
            job.stageLabel = "Extracting clean speaker voice profile(s) via VAD...";
            const multi = extractMultiSpeakerCloneReferences({
              wavBuffer: cleanVocalsWav24k || preparedAudio.wav24kBuffer,
              words: dg.words,
              targetDurationSec: 7.5,
              maxSpeakers: 8,
            });
            multiSpeakerRefs = multi.bySpeaker;
            dominantSpeakerId = multi.dominantSpeaker;
            const vadRef = multi.bySpeaker.get(dominantSpeakerId) ?? null;
            if (vadRef) {
              const spkCount = multi.bySpeaker.size;
              const baseStem = job.input.sourceVideoName.replace(/\.[^/.]+$/, "").slice(0, 20);
              customVoiceToUse = {
                name:
                  spkCount > 1
                    ? `${baseStem} (${spkCount} speakers VAD)`
                    : `${baseStem} (7.5s VAD)`,
                audioBase64: vadRef.audioBase64,
                text: vadRef.info.text,
              };
              job.vadReferenceInfo = vadRef.info;
              if (!cast) job.voiceLabel = customVoiceToUse.name;
            }
          } else {
            job.stageLabel = "Finding ~20s clean vocal sample via VAD...";
            const vadRef = extractVad20sCloneReference({
              wavBuffer: cleanVocalsWav24k || preparedAudio.wav24kBuffer,
              words: dg.words,
              targetDurationSec: 20,
            });
            if (vadRef) {
              customVoiceToUse = {
                name: `${job.input.sourceVideoName.replace(/\.[^/.]+$/, "").slice(0, 22)} (20s VAD)`,
                audioBase64: vadRef.audioBase64,
                text: vadRef.info.text,
              };
              job.vadReferenceInfo = vadRef.info;
              if (!cast) job.voiceLabel = customVoiceToUse.name;
            }
          }
        }

        stillWanted();
        job.status = "translating";
        job.progress = Math.max(job.progress, 33);
        const stopTranslating = creepProgress(job, 33, 45, Math.max(5_000, job.durationSeconds * 80));

        // Short phrases cut at the speaker's own pauses, listen for authentic emotion via Qwen2.5-Omni-7B,
        // then translate to fit each phrase's own time.
        let phraseSegments = phrasesFromWords(
          dg.words,
          findSpeechPauses(cleanVocalsWav24k || preparedAudio?.wav24kBuffer || Buffer.alloc(0), 0.15),
        );
        const vocalForEmotion = cleanVocalsWav24k || preparedAudio?.wav24kBuffer;
        if (vocalForEmotion && !job.input.skipTranslation) {
          job.stageLabel = "Listening to original emotion & delivery via Qwen2.5-Omni-7B...";
          const qwenRes = await annotateSegmentsWithQwenEmotion({
            cleanVocalWavBuffer: vocalForEmotion,
            segments: phraseSegments,
            languageHint: dg.detectedLanguage || job.input.sourceLanguage,
            onProgress: (detail) => {
              job.stageLabel = detail;
            },
          });
          if (qwenRes.usedQwen) {
            phraseSegments = qwenRes.segments;
            console.info(
              `[dub ${job.id}] Qwen2.5-Omni-7B directed ${phraseSegments.length} segments across ${qwenRes.chunksProcessed} window(s).`,
            );
          }
        }

        job.stageLabel = "Reading the whole video for its names and terms...";
        await loadGlossary(
          phraseSegments.map((seg) => seg.sourceText),
          dg.detectedLanguage || job.input.sourceLanguage,
        );
        job.stageLabel = `Translating each phrase into ${getDubLanguageLabel(job.input.targetLanguage)}...`;
        const chunked = await translateDubSegments({
          segments: phraseSegments,
          sourceLanguage: dg.detectedLanguage || job.input.sourceLanguage,
          targetLanguage: job.input.targetLanguage,
          tone: job.input.tone,
          engine: dubEngine,
          glossary,
          onTripProgress: (idx, total, label) => {
            job.progress = Math.max(job.progress, 33 + Math.round(((idx + 0.5) / Math.max(1, total)) * 12));
            job.stageLabel = `${label}: translating phrases...`;
          },
        });

        stopTranslating();
        job.progress = Math.max(job.progress, 45);
        workingSegments = chunked.segments;
        translatedHere = true;
        job.modelUsed = chunked.modelUsed;
        job.detectedLanguage = chunked.detectedLanguage || dg.detectedLanguage;
      } else {
        // Pre-chunked segments provided: extract Qwen audio emotion if vocals are available, then translate
        const needsTranslate =
          !job.input.skipTranslation &&
          workingSegments.some((s) => s.sourceText.trim() && !s.translatedText.trim());

        if (needsTranslate) {
          job.status = "translating";
          job.progress = Math.max(job.progress, 33);
          const vocalForEmotion = cleanVocalsWav24k || preparedAudio?.wav24kBuffer;
          if (vocalForEmotion && !workingSegments.some((s) => Boolean(s.audioDirection))) {
            job.stageLabel = "Listening to original emotion & delivery via Qwen2.5-Omni-7B...";
            const qwenRes = await annotateSegmentsWithQwenEmotion({
              cleanVocalWavBuffer: vocalForEmotion,
              segments: workingSegments,
              languageHint: job.input.sourceLanguage,
              onProgress: (detail) => {
                job.stageLabel = detail;
              },
            });
            if (qwenRes.usedQwen) {
              workingSegments = qwenRes.segments;
            }
          }
          job.stageLabel = "Reading the whole script for its names and terms...";
          await loadGlossary(
            workingSegments.map((seg) => seg.sourceText),
            job.input.sourceLanguage,
          );
          job.stageLabel = `Batch-translating ${workingSegments.length} lines...`;
          const translated = await translateDubSegments({
            segments: workingSegments,
            sourceLanguage: job.input.sourceLanguage,
            targetLanguage: job.input.targetLanguage,
            tone: job.input.tone,
            engine: dubEngine,
            glossary,
            onTripProgress: (idx, total, label) => {
              job.progress = Math.max(job.progress, 33 + Math.round(((idx + 0.5) / Math.max(1, total)) * 12));
              job.stageLabel = `${label}: Batch translation...`;
            },
          });
          workingSegments = translated.segments;
          translatedHere = true;
          job.modelUsed = translated.modelUsed;
          job.detectedLanguage = translated.detectedLanguage;
        }
      }

      // Lines a failed translation part left in the original language get translated on their own.
      const targetLabel = getDubLanguageLabel(job.input.targetLanguage).toLowerCase();
      const sameLanguage = (job.detectedLanguage || "").toLowerCase().startsWith(targetLabel);
      const untranslated = sameLanguage
        ? []
        : workingSegments.filter(
            (s) => s.sourceText.trim() && (!s.translatedText.trim() || s.translatedText.trim() === s.sourceText.trim()),
          );
      if (translatedHere && untranslated.length > 0 && !job.input.skipTranslation) {
        job.stageLabel = `Translating ${untranslated.length} lines that were missed...`;
        try {
          const repaired = await translateDubSegments({
            segments: untranslated.map((s) => ({ ...s, translatedText: "" })),
            sourceLanguage: job.detectedLanguage || job.input.sourceLanguage,
            targetLanguage: job.input.targetLanguage,
            tone: job.input.tone,
            engine: dubEngine,
            glossary,
          });
          const byId = new Map(repaired.segments.map((s) => [s.id, s]));
          workingSegments = workingSegments.map((s) => {
            const fixed = byId.get(s.id);
            return fixed && fixed.translatedText.trim() ? { ...s, translatedText: fixed.translatedText } : s;
          });
        } catch {
          // Left as they are; the dub still goes ahead.
        }
      }

      // Lines far too long or short for the original's time are rewritten to fit, so the dub keeps its length.
      if (translatedHere && !job.input.skipTranslation && job.input.syncToTimeline) {
        job.stageLabel = "Fitting each line to the original timing...";
        const fitted = await fitLinesToTime({
          segments: workingSegments,
          targetLanguage: job.input.targetLanguage,
          tone: job.input.tone,
          glossary,
        }).catch(() => null);
        if (fitted) workingSegments = fitted.segments;
      }

      // A script made in the page still says who speaks each line: profile those speakers too.
      if (
        !multiSpeakerRefs &&
        wantsAuto &&
        preparedAudio &&
        (dubEngine === "s2pro" || dubEngine === "indextts") &&
        workingSegments.some((s) => typeof s.speaker === "number")
      ) {
        workingSegments = orderSpeakersByAppearance(workingSegments);
        job.stageLabel = "Extracting clean speaker voice profile(s) via VAD...";
        const multi = extractMultiSpeakerCloneReferences({
          wavBuffer: cleanVocalsWav24k || preparedAudio.wav24kBuffer,
          words: workingSegments.map((s) => ({
            word: s.sourceText,
            punctuatedWord: s.sourceText,
            start: s.startSec,
            end: s.endSec,
            confidence: 0.9,
            speaker: s.speaker ?? 0,
          })),
          targetDurationSec: 7.5,
          maxSpeakers: 8,
        });
        if (multi.bySpeaker.size > 0) {
          multiSpeakerRefs = multi.bySpeaker;
          dominantSpeakerId = multi.dominantSpeaker;
        }
      }

      let activeSegments = workingSegments.filter((s) => (s.translatedText || s.sourceText).trim().length > 0);
      if (activeSegments.length === 0) {
        throw new Error("No spoken dialogue segments found to synthesize.");
      }
      job.segmentsTotal = activeSegments.length;
      // The script is known now: the page can show it while the voices are still being made.
      job.alignedSegments = activeSegments.map((s) => ({
        ...s,
        alignedStartSec: s.startSec,
        alignedEndSec: s.endSec,
        spokenDurationSec: Math.max(0, s.endSec - s.startSec),
        speedApplied: 1,
      }));

      // Step 2: Ensure reference voice is available if cloning
      const toneMeta = DUB_TONES.find((t) => t.value === job.input.tone) ?? DUB_TONES[0];
      const useCustom = job.input.voiceMode === "clone" || Boolean(customVoiceToUse?.audioBase64);

      if (useCustom && !customVoiceToUse?.audioBase64 && preparedAudio) {
        const vadFallback = extractVad20sCloneReference({
          wavBuffer: cleanVocalsWav24k || preparedAudio.wav24kBuffer,
          targetDurationSec: dubEngine === "s2pro" || dubEngine === "indextts" ? 7.5 : 20,
        });
        if (vadFallback) {
          customVoiceToUse = {
            name: `${job.input.sourceVideoName.replace(/\.[^/.]+$/, "").slice(0, 22)} (VAD)`,
            audioBase64: vadFallback.audioBase64,
            text: vadFallback.info.text,
          };
          job.vadReferenceInfo = vadFallback.info;
        }
      }

      if (!cast && useCustom && !customVoiceToUse?.audioBase64 && (!multiSpeakerRefs || multiSpeakerRefs.size === 0)) {
        throw new Error(
          "No clean voice reference could be extracted. Upload a custom voice sample or switch to a Studio preset voice.",
        );
      }

      stillWanted();
      job.status = "synthesizing";
      job.progress = Math.max(job.progress, 45);
      // Voices are registered and lines are made in batches, so counts can arrive all at once:
      // the bar keeps moving by an estimate of about six seconds a line in between.
      const stopWarming = creepProgress(job, 45, 88, Math.max(20_000, activeSegments.length * 6_000));

      let wavs: Buffer[];
      let studioLabel: string | null = null;
      /** Which take each phrase's audio came from, so phrases of one take share one speed. */
      let voiceGroupOf: number[] | null = null;

      if (dubEngine === "s2pro" || dubEngine === "indextts") {
        const useS2Pro = dubEngine === "s2pro";
        job.stageLabel = `Synthesizing ${activeSegments.length} expressive lines via ${useS2Pro ? "Fish Audio Drama 3 FP8" : "IndexTTS 2.5"}...`;

        const speakersToRegister: IndexTtsSpeakerToRegister[] = [];
        const spkIdByNumber = new Map<number, string>();
        /** Speakers voiced with their own cloned voice (not a picked studio or uploaded voice). */
        const ownVoiceBySid = new Map<string, ExtractedVadReference>();
        const spkRefTextById = new Map<string, string>();
        let fallbackSpeakerId = `${job.id}_default`;
        let fallbackSpeakerAudio = "";
        let fallbackSpeakerText = "";

        if (cast) {
          const presets = new Map<string, { audioBase64: string; text: string }>();
          const speakers = Array.from(new Set(activeSegments.map((s) => s.speaker ?? 0))).sort((a, b) => a - b);
          const dominantRef = multiSpeakerRefs?.get(dominantSpeakerId) ?? null;
          for (const spk of speakers) {
            const pick = cast.find((c) => c.speaker === spk);
            let audio = "";
            let text = "";
            let sid = `${job.id}_spk_${spk}`;
            if (pick?.source === "studio" && pick.voiceId) {
              let preset = presets.get(pick.voiceId);
              if (!preset) {
                const ref = await getPresetVoiceReferenceAsync(pick.voiceId);
                preset = { audioBase64: ref?.audioBase64 ?? "", text: (ref?.text || "").trim() };
                presets.set(pick.voiceId, preset);
              }
              audio = preset.audioBase64;
              text = preset.text;
              sid = `${job.id}_preset_${pick.voiceId}`;
            } else if (pick?.source === "custom" && pick.audioBase64) {
              audio = pick.audioBase64;
              text = (pick.text || "").trim();
            } else {
              // Not on the cast, or set to their own voice: clone them from the file.
              const own = multiSpeakerRefs?.get(spk) ?? dominantRef;
              audio = own?.audioBase64 ?? "";
              text = (own?.info.text || "").trim();
              if (own && own === multiSpeakerRefs?.get(spk)) ownVoiceBySid.set(sid, own);
            }
            if (!audio) {
              // Nothing usable for this one: the first speaker's voice stands in.
              const first = cast.find((c) => c.source !== "auto" && (c.audioBase64 || c.voiceId));
              if (first?.source === "custom" && first.audioBase64) {
                audio = first.audioBase64;
                text = (first.text || "").trim();
              } else if (first?.voiceId) {
                const ref = await getPresetVoiceReferenceAsync(first.voiceId);
                audio = ref?.audioBase64 ?? "";
                text = (ref?.text || "").trim();
              }
            }
            if (!audio) continue;
            if (!speakersToRegister.some((item) => item.speakerId === sid)) {
              speakersToRegister.push({ speakerId: sid, audioBase64: audio, referenceText: text });
            }
            spkIdByNumber.set(spk, sid);
            spkRefTextById.set(sid, text);
            if (!fallbackSpeakerAudio) {
              fallbackSpeakerId = sid;
              fallbackSpeakerAudio = audio;
              fallbackSpeakerText = text;
            }
          }
          if (!fallbackSpeakerAudio) {
            throw new Error(
              "No voice could be prepared for the speakers. Pick a studio voice, or upload a voice sample.",
            );
          }
        } else if (job.input.voiceMode === "clone" && !job.input.customVoice?.audioBase64 && multiSpeakerRefs && multiSpeakerRefs.size > 0) {
          for (const [spkNum, ref] of multiSpeakerRefs.entries()) {
            const sid = `${job.id}_spk_${spkNum}`;
            const refText = (ref.info.text || "").trim();
            speakersToRegister.push({ speakerId: sid, audioBase64: ref.audioBase64, referenceText: refText });
            ownVoiceBySid.set(sid, ref);
            spkIdByNumber.set(spkNum, sid);
            spkRefTextById.set(sid, refText);
            if (spkNum === dominantSpeakerId || !fallbackSpeakerAudio) {
              fallbackSpeakerId = sid;
              fallbackSpeakerAudio = ref.audioBase64;
              fallbackSpeakerText = refText;
            }
          }
        } else if (useCustom && customVoiceToUse?.audioBase64) {
          fallbackSpeakerId = `${job.id}_default`;
          fallbackSpeakerAudio = customVoiceToUse.audioBase64;
          fallbackSpeakerText = (customVoiceToUse.text || "").trim();
          speakersToRegister.push({
            speakerId: fallbackSpeakerId,
            audioBase64: fallbackSpeakerAudio,
            referenceText: fallbackSpeakerText,
          });
          spkRefTextById.set(fallbackSpeakerId, fallbackSpeakerText);
        } else {
          const presetRef = await getPresetVoiceReferenceAsync(job.input.voiceId);
          if (!presetRef?.audioBase64) {
            throw new Error(`Preset voice reference '${job.input.voiceId}' is unavailable.`);
          }
          fallbackSpeakerId = `${job.id}_preset_${job.input.voiceId}`;
          fallbackSpeakerAudio = presetRef.audioBase64;
          fallbackSpeakerText = (presetRef.text || "").trim();
          speakersToRegister.push({
            speakerId: fallbackSpeakerId,
            audioBase64: fallbackSpeakerAudio,
            referenceText: fallbackSpeakerText,
          });
          spkRefTextById.set(fallbackSpeakerId, fallbackSpeakerText);
        }

        const highArousalCount = activeSegments.filter((s) => s.arousal === "high").length;
        const lowArousalCount = activeSegments.filter((s) => s.arousal === "low").length;
        const s2Temp =
          toneMeta.ttsStyle === "narration"
            ? 0.65
            : toneMeta.ttsStyle === "cheerful" || highArousalCount > activeSegments.length * 0.45
              ? 0.78
              : lowArousalCount > activeSegments.length * 0.45
                ? 0.67
                : 0.72;

        // Phrases are voiced a few at a time, in one take each, so pace, timbre and mood carry through;
        // each take is then cut at its own pauses so every phrase still starts on its original time.
        const lines = activeSegments.map((seg) =>
          useS2Pro
            ? prepareDubLineForSynthesis(seg, job.input.tone) || seg.sourceText.trim()
            : prepareIndexTtsLine(seg) || seg.sourceText.trim(),
        );
        const voiceGroups = job.input.syncToTimeline
          ? planVoiceGroups(activeSegments, lines)
          : activeSegments.map((_, i) => [i]);
        const groupTexts = buildGroupTexts(activeSegments, voiceGroups, lines, useS2Pro);

        const tasks: IndexTtsSegmentTask[] = voiceGroups.map((g, gIdx) => {
          const firstSeg = activeSegments[g[0]];
          const lastSeg = activeSegments[g[g.length - 1]];
          const sid = spkIdByNumber.get(firstSeg.speaker ?? 0) ?? fallbackSpeakerId;
          const refText = spkRefTextById.get(sid) ?? fallbackSpeakerText;
          const text = groupTexts[gIdx] || firstSeg.sourceText.trim();
          const nextStart = activeSegments[g[g.length - 1] + 1]?.startSec ?? lastSeg.endSec + 1;

          return {
            text,
            speakerId: sid,
            fallbackSpeakerAudioBase64: fallbackSpeakerAudio,
            referenceText: refText,
            temperature: s2Temp,
            topP: 0.72,
            repetitionPenalty: 1.2,
            maxNewTokens: estimateMaxNewTokens(text),
            // IndexTTS can aim for a length natively: ask for the take's own time, up to the next line.
            ...(!useS2Pro && job.input.syncToTimeline
              ? {
                  targetDurationSec: Number(
                    Math.min(lastSeg.endSec - firstSeg.startSec, nextStart - 0.12 - firstSeg.startSec).toFixed(2),
                  ),
                }
              : {}),
          };
        });

        // Each take of a speaker cloned from the file also hears that line's own original delivery, so a
        // shout stays a shout and a whisper a whisper (the voice itself still comes from the usual clip).
        const ownDeliveryVoice = useS2Pro && cleanVocalsWav24k && cleanVocalsWav24k !== preparedAudio?.wav24kBuffer;
        if (ownDeliveryVoice) {
          const picks: Array<{ k: number; priority: number }> = [];
          voiceGroups.forEach((g, k) => {
            const first = activeSegments[g[0]];
            const last = activeSegments[g[g.length - 1]];
            const spk = first.speaker ?? 0;
            if (!ownVoiceBySid.has(tasks[k].speakerId)) return;
            if (g.some((i) => (activeSegments[i].speaker ?? 0) !== spk)) return;
            if (last.endSec - first.startSec < OWN_DELIVERY_MIN_SEC) return;
            // Someone else talking over it would leak their voice into this line.
            const crowded = activeSegments.some(
              (o) => (o.speaker ?? 0) !== spk && o.startSec < last.endSec + 0.2 && o.endSec > first.startSec - 0.2,
            );
            if (crowded) return;
            const heard = g.map((i) => activeSegments[i]);
            const strong = heard.some(
              (s) => s.arousal === "high" || s.arousal === "low" || (s.emotion && !/^(neutral|calm)$/i.test(s.emotion)),
            );
            picks.push({ k, priority: strong ? 0 : 1 });
          });
          // Registering a voice takes about a second, so very long videos keep it for the lines that need it most.
          picks.sort((a, b) => a.priority - b.priority || a.k - b.k);
          let added = 0;
          for (const { k } of picks.slice(0, OWN_DELIVERY_MAX_TAKES)) {
            const g = voiceGroups[k];
            const first = activeSegments[g[0]];
            const last = activeSegments[g[g.length - 1]];
            const base = ownVoiceBySid.get(tasks[k].speakerId)!;
            const lineClip = sliceSegmentEmotionAudio(cleanVocalsWav24k!, first.startSec, last.endSec);
            const joined = lineClip ? joinReferenceClips(base.wavBuffer, lineClip) : null;
            if (!joined) continue;
            const takeSid = `${tasks[k].speakerId}_take_${k}`;
            speakersToRegister.push({
              speakerId: takeSid,
              audioBase64: joined,
              referenceText: `${(base.info.text || "").trim()} ${g.map((i) => activeSegments[i].sourceText.trim()).join(" ")}`.trim(),
              optional: true,
              fallbackSpeakerId: tasks[k].speakerId,
            });
            tasks[k] = { ...tasks[k], speakerId: takeSid };
            added += 1;
          }
          if (added > 0) console.info(`[dub ${job.id}] ${added} of ${voiceGroups.length} takes carry their own line's delivery`);
        }

        editVoices = {
          engine: useS2Pro ? "s2pro" : "indextts",
          speakerOf: Object.fromEntries(Array.from(spkIdByNumber.entries()).map(([n, sid]) => [String(n), sid])),
          fallbackSpeakerId,
          speakers: speakersToRegister
            .filter((sp) => !sp.optional)
            .map((sp) => ({
              speakerId: sp.speakerId,
              audioBase64: sp.audioBase64,
              referenceText: sp.referenceText || "",
              own: ownVoiceBySid.has(sp.speakerId),
            })),
          synth: { temperature: s2Temp, topP: 0.72, repetitionPenalty: 1.2 },
        };

        const poolRes = await synthesizeWithIndexTtsPool({
          tasks,
          lang: job.input.targetLanguage,
          speakersToRegister,
          onWaiting: (bootLabel, phase) => {
            job.status = "waiting_for_server";
            if (!job.bootStartedAt) job.bootStartedAt = Date.now();
            job.stageLabel = `Warming up ${bootLabel || "AudioEngine GPU"} (${phase || "booting"}) — dubbing resumes automatically...`;
          },
          onProgress: (done, total, sLabel) => {
            job.status = "synthesizing";
            job.segmentsDone = done;
            job.segmentsTotal = total;
            if (sLabel) job.assignedStudioLabel = sLabel;
            job.progress = Math.max(job.progress, 45 + Math.round((done / Math.max(1, total)) * 45));
          },
          onStageLabel: (label) => {
            if (job.status === "synthesizing") {
              job.stageLabel = label;
            }
          },
        });
        studioLabel = poolRes.studioLabel;

        // The voice model's pace varies from take to take. A take that came out far too long (or short)
        // for its time would need a big speed change, so it is voiced once more and the closer take kept.
        if (job.input.syncToTimeline) {
          const spokenSec = (wav: Buffer | undefined) => {
            if (!wav) return 0;
            try {
              const p = parseWav(wav);
              const pcm = trimChunkSilence(p.pcmData, p.sampleRate, p.numChannels, p.bitsPerSample);
              return pcm.length / ((p.bitsPerSample / 8) * p.numChannels) / p.sampleRate;
            } catch {
              return 0;
            }
          };
          const spanOf = (g: number[]) => {
            const first = activeSegments[g[0]];
            const next = activeSegments[g[g.length - 1] + 1];
            const end = next ? next.startSec - 0.12 : activeSegments[g[g.length - 1]].endSec + 0.3;
            return Math.max(0.5, end - first.startSec);
          };
          const offBy = (k: number, wav: Buffer | undefined) => {
            const spoken = spokenSec(wav);
            return spoken > 0 ? spoken / spanOf(voiceGroups[k]) : 1;
          };
          const reroll = voiceGroups.map((_, k) => k).filter((k) => {
            const r = offBy(k, poolRes.wavs[k]);
            return r > 1.12 || r < 0.85;
          });
          if (reroll.length > 0) {
            job.stageLabel = `Re-voicing ${reroll.length} take(s) that came out off-pace...`;
            const again = await synthesizeWithIndexTtsPool({
              tasks: reroll.map((k) => tasks[k]),
              lang: job.input.targetLanguage,
              speakersToRegister,
            }).catch(() => null);
            let kept = 0;
            reroll.forEach((k, n) => {
              const wav = again?.wavs[n];
              if (wav && Math.abs(offBy(k, wav) - 1) < Math.abs(offBy(k, poolRes.wavs[k]) - 1)) {
                poolRes.wavs[k] = wav;
                kept += 1;
              }
            });
            console.info(`[dub ${job.id}] re-voiced ${reroll.length} off-pace take(s), kept ${kept} new`);
          }

          // Still far off after a second take: the words themselves are too many (or too few) for the
          // time. Those lines are reworded to the length the voice really needs, measured from the take.
          const stillOff = voiceGroups
            .map((_, k) => k)
            .filter((k) => {
              const r = offBy(k, poolRes.wavs[k]);
              return r > 1.15 || (r < 0.78 && spanOf(voiceGroups[k]) >= 1.5);
            });
          if (stillOff.length > 0 && translatedHere && !job.input.skipTranslation) {
            job.stageLabel = `Rewording ${stillOff.length} take(s) that still run too long or short...`;
            const targets = new Map<string, number>();
            for (const k of stillOff) {
              const r = offBy(k, poolRes.wavs[k]);
              for (const i of voiceGroups[k]) {
                const len = spokenLength(activeSegments[i].translatedText || "");
                if (len > 1) targets.set(activeSegments[i].id, Math.max(4, Math.round((len / r) * 0.97)));
              }
            }
            const fitted = await fitLinesToTime({
              segments: activeSegments,
              targetLanguage: job.input.targetLanguage,
              tone: job.input.tone,
              targets,
              glossary,
            }).catch(() => null);
            const changed = new Set(fitted?.changedIds ?? []);
            const reworded = stillOff.filter((k) => voiceGroups[k].some((i) => changed.has(activeSegments[i].id)));
            if (fitted && reworded.length > 0) {
              const byId = new Map(fitted.segments.map((seg) => [seg.id, seg.translatedText]));
              const before = activeSegments.map((seg) => seg.translatedText);
              const beforeLines = [...lines];
              for (const k of reworded) {
                for (const i of voiceGroups[k]) {
                  if (!changed.has(activeSegments[i].id)) continue;
                  activeSegments[i] = { ...activeSegments[i], translatedText: byId.get(activeSegments[i].id) || before[i] };
                  lines[i] = useS2Pro
                    ? prepareDubLineForSynthesis(activeSegments[i], job.input.tone) || activeSegments[i].sourceText.trim()
                    : prepareIndexTtsLine(activeSegments[i]) || activeSegments[i].sourceText.trim();
                }
              }
              const newTexts = buildGroupTexts(activeSegments, voiceGroups, lines, useS2Pro);
              const retasks = reworded.map((k) => ({
                ...tasks[k],
                text: newTexts[k],
                maxNewTokens: estimateMaxNewTokens(newTexts[k]),
              }));
              const again = await synthesizeWithIndexTtsPool({
                tasks: retasks,
                lang: job.input.targetLanguage,
                speakersToRegister,
              }).catch(() => null);
              let kept = 0;
              reworded.forEach((k, n) => {
                const wav = again?.wavs[n];
                if (wav && Math.abs(offBy(k, wav) - 1) < Math.abs(offBy(k, poolRes.wavs[k]) - 1)) {
                  poolRes.wavs[k] = wav;
                  tasks[k] = retasks[n];
                  groupTexts[k] = newTexts[k];
                  kept += 1;
                } else {
                  // The old take stays, so its words do too (the subtitles must match what is said).
                  for (const i of voiceGroups[k]) {
                    activeSegments[i] = { ...activeSegments[i], translatedText: before[i] };
                    lines[i] = beforeLines[i];
                  }
                }
              });
              console.info(`[dub ${job.id}] reworded ${reworded.length} take(s) to fit their time, kept ${kept}`);
            }
          }
        }

        // Listen back: each take goes through speech recognition in the dub's language, and a take that
        // says mostly something else (skipped or slurred words, a made-up sound) is voiced again.
        {
          job.stageLabel = "Listening back to every take...";
          const spoken = (k: number) => groupTexts[k] || tasks[k].text;
          const first = await listenBackToTakes({
            wavs: poolRes.wavs,
            texts: voiceGroups.map((_, k) => spoken(k)),
            language: job.input.targetLanguage,
          }).catch(() => null);
          const rates = (first?.missRates ?? []).filter((r): r is number => r !== null).sort((a, b) => a - b);
          const median = rates.length > 0 ? rates[Math.floor(rates.length / 2)] : 1;
          if (!first || rates.length === 0) {
            console.info(`[dub ${job.id}] listen-back skipped: ${job.input.targetLanguage} could not be checked`);
          } else if (median > LISTEN_UNRELIABLE_MEDIAN) {
            // Most takes "missing" half their words means recognition is weak in this language, not the takes.
            console.info(`[dub ${job.id}] listen-back skipped: recognition too unsure in this language (median ${median.toFixed(2)})`);
          } else {
            const bad = first.missRates
              .map((r, k) => ({ r, k }))
              .filter((x): x is { r: number; k: number } => x.r !== null && x.r > LISTEN_REVOICE_MISS);
            if (bad.length > 0) {
              job.stageLabel = `Re-voicing ${bad.length} take(s) that did not sound right...`;
              const again = await synthesizeWithIndexTtsPool({
                tasks: bad.map(({ k }) => tasks[k]),
                lang: job.input.targetLanguage,
                speakersToRegister,
              }).catch(() => null);
              const second = again
                ? await listenBackToTakes({
                    wavs: again.wavs,
                    texts: bad.map(({ k }) => spoken(k)),
                    language: job.input.targetLanguage,
                  }).catch(() => null)
                : null;
              let kept = 0;
              bad.forEach(({ k, r }, n) => {
                const wav = again?.wavs[n];
                const r2 = second?.missRates[n];
                if (wav && typeof r2 === "number" && r2 < r) {
                  poolRes.wavs[k] = wav;
                  kept += 1;
                }
              });
              console.info(
                `[dub ${job.id}] listen-back: ${bad.length} of ${rates.length} take(s) did not sound right, ${kept} replaced (median miss ${median.toFixed(2)})`,
              );
            } else {
              console.info(`[dub ${job.id}] listen-back: all ${rates.length} checked takes sound right (median miss ${median.toFixed(2)})`);
            }
          }
        }

        // Cut every take back into its phrases. Phrases whose end has no pause in the take stay together.
        const splitSegments: DubSegment[] = [];
        const splitWavs: Buffer[] = [];
        const takeOf: number[] = [];
        let joined = 0;
        voiceGroups.forEach((g, gIdx) => {
          const wav = poolRes.wavs[gIdx];
          const pieces =
            g.length > 1 && wav
              ? splitTake(
                  wav,
                  g.map((i) => spokenLength(lines[i])),
                  // Never cut where a sentence carries on into the next phrase.
                  g.map(
                    (i, k) =>
                      endsClause(lines[i]) &&
                      !(/(\.\.\.|…)["')\]]*$/.test(lines[i].trim()) && k + 1 < g.length && continuesSentence(lines[g[k + 1]])),
                  ),
                )
              : [{ from: 0, to: g.length - 1, wav }];
          for (const piece of pieces) {
            const covered = g.slice(piece.from, piece.to + 1).map((i) => activeSegments[i]);
            if (covered.length > 1) joined += covered.length - 1;
            splitSegments.push(
              covered.length === 1
                ? covered[0]
                : {
                    ...covered[0],
                    endSec: covered[covered.length - 1].endSec,
                    sourceText: covered.map((c) => c.sourceText).join(" "),
                    translatedText: covered.map((c) => c.translatedText).join(" "),
                  },
            );
            splitWavs.push(piece.wav);
            takeOf.push(gIdx);
          }
        });
        console.info(
          `[dub ${job.id}] voiced ${activeSegments.length} phrases in ${voiceGroups.length} takes; ${joined} phrase ends had no pause and stayed joined`,
        );
        groupTexts.forEach((t, k) => console.info(`[dub ${job.id}] take ${k + 1}: ${t.slice(0, 160)}`));
        activeSegments = splitSegments;
        wavs = splitWavs;
        voiceGroupOf = takeOf;
      } else {
        job.stageLabel = `Synthesizing ${activeSegments.length} expressive lines via Drama 3...`;
        const dramaRes = await ttsManager.synthesizeSegmentPool({
          segments: activeSegments.map((seg) => {
            const line = prepareDubLineForSynthesis(seg, job.input.tone);
            return {
              text: line,
              maxNewTokens: estimateMaxNewTokens(line),
            };
          }),
          voice: job.input.voiceId,
          customVoice: useCustom ? customVoiceToUse : null,
          preferredStudio: job.input.preferredStudio,
          style: toneMeta.ttsStyle,
          temperature:
            toneMeta.ttsStyle === "narration"
              ? 0.68
              : toneMeta.ttsStyle === "cheerful" ||
                  activeSegments.filter((s) => s.arousal === "high").length > activeSegments.length * 0.45
                ? 0.82
                : activeSegments.filter((s) => s.arousal === "low").length > activeSegments.length * 0.45
                  ? 0.69
                  : 0.75,
          topP: 0.84,
          onWaiting: (bootingLabel, phase) => {
            job.status = "waiting_for_server";
            if (!job.bootStartedAt) job.bootStartedAt = Date.now();
            job.stageLabel = `Warming up ${bootingLabel || "voice GPU"} (${phase || "booting"}) — dubbing resumes automatically...`;
          },
          onProgress: (done, total, sLabel) => {
            job.status = "synthesizing";
            job.segmentsDone = done;
            job.segmentsTotal = total;
            if (sLabel) job.assignedStudioLabel = sLabel;
            job.progress = Math.max(job.progress, 45 + Math.round((done / Math.max(1, total)) * 45));
          },
          onStageLabel: (label) => {
            if (job.status === "synthesizing") {
              job.stageLabel = label;
            }
          },
        });
        wavs = dramaRes.wavs;
        studioLabel = dramaRes.studioLabel;
      }

      if (studioLabel) {
        job.assignedStudioLabel = studioLabel;
      }

      // Step 3: Time-align segments cleanly & assemble unified dubbed MP3 (streaming disk writer for up to 2h)
      stopWarming();
      stillWanted();
      job.status = "mixing";
      job.progress = Math.max(job.progress, 90);
      const stopMixing = creepProgress(job, 90, 99, Math.max(5_000, job.durationSeconds * 40));
      job.stageLabel = "Time-aligning dialogue cadence & mastering stereo mix...";

      // Between lines the original audio itself plays; the separated music only fills in under speech.
      if (
        job.input.keepBackground &&
        job.input.syncToTimeline &&
        backgroundIsCleanStem &&
        backgroundWavBuffer &&
        preparedAudio &&
        cleanVocalsWav24k &&
        cleanVocalsWav24k !== preparedAudio.wav24kBuffer
      ) {
        const bed = keepOriginalBetweenLines({
          background: backgroundWavBuffer,
          original: preparedAudio.wav24kStereoBuffer,
          vocals: cleanVocalsWav24k,
          segments: activeSegments,
        });
        if (bed) {
          backgroundWavBuffer = bed.wav;
          console.info(`[dub ${job.id}] background: original audio kept for ${bed.originalSec.toFixed(1)} s between lines`);
        }
      }

      const assembled = await assembleDubbedSpeechTrack({
        segments: activeSegments,
        groupIds: voiceGroupOf ?? undefined,
        rawWavs: wavs,
        totalDurationSec: job.durationSeconds,
        syncToTimeline: job.input.syncToTimeline,
        nativeDurationSynced: false,
        voiceLabel: job.voiceLabel,
        title: `${job.input.sourceVideoName} (${getDubLanguageLabel(job.input.targetLanguage)})`,
        keepBackground: job.input.keepBackground,
        backgroundLevel: job.input.backgroundLevel,
        backgroundWavBuffer,
        isInstrumentalStem: backgroundIsCleanStem,
        // Kept so single lines can be changed and voiced again later without a whole new dub.
        onSpeechTrack: async (speechWavPath) => {
          if (!editVoices || !job.input.syncToTimeline) return;
          const bed = job.input.keepBackground && backgroundWavBuffer ? backgroundWavBuffer : null;
          const vocals =
            editVoices.speakers.some((sp) => sp.own) && cleanVocalsWav24k && cleanVocalsWav24k !== preparedAudio?.wav24kBuffer
              ? cleanVocalsWav24k
              : null;
          job.stageLabel = "Keeping the files for editing single lines...";
          try {
            await saveDubEditKit({
              cacheRoot: this.cacheRoot,
              kit: {
                version: 1,
                jobId: job.id,
                language: job.input.targetLanguage,
                tone: job.input.tone,
                title: `${job.input.sourceVideoName} (${getDubLanguageLabel(job.input.targetLanguage)})`,
                voiceLabel: job.voiceLabel,
                backgroundLevel: job.input.backgroundLevel,
                isInstrumentalStem: backgroundIsCleanStem,
                hasBed: Boolean(bed),
                hasVocals: Boolean(vocals),
                ...editVoices,
              },
              speechWavPath,
              bedWav: bed,
              vocalsWav: vocals,
            });
            job.editable = true;
          } catch (err) {
            console.warn(`[dub ${job.id}] edit files not kept: ${err instanceof Error ? err.message : err}`);
          }
        },
      });

      const srtText = buildSrtFromSegments(assembled.alignedSegments, true);
      const vttText = buildVttFromSegments(assembled.alignedSegments, true);
      const sourceSrtText = buildSrtFromSegments(assembled.alignedSegments, false);
      const sourceVttText = buildVttFromSegments(assembled.alignedSegments, false);
      const dualSrtText = buildDualSrtFromSegments(assembled.alignedSegments);
      const completedAt = Date.now();
      const stageLabel = `Ready (${getDubLanguageLabel(job.input.targetLanguage)} via ${job.assignedStudioLabel || (dubEngine === "s2pro" ? "Fish Audio Drama 3 FP8" : dubEngine === "indextts" ? "IndexTTS 2.5" : "Drama 3")})`;

      const outExt = assembled.mimeType === "audio/wav" ? "wav" : "mp3";
      job.fileName = job.fileName.replace(/\.(mp3|wav)$/i, `.${outExt}`);

      stillWanted();
      job.progress = Math.max(job.progress, 96);
      job.stageLabel = "Saving dubbed audio & subtitles to Tigris cloud vault...";
      const stored = await this.store.saveArtifact<DubStoredMeta>({
        id: job.id,
        toolSlug: DUB_TOOL_SLUG,
        ownerId: job.ownerId,
        fileName: job.fileName,
        mimeType: assembled.mimeType,
        buffer: assembled.mp3Buffer,
        createdAt: job.createdAt,
        completedAt,
        durationSeconds: assembled.durationSeconds,
        meta: {
          sourceLanguage: job.input.sourceLanguage,
          detectedLanguage: job.detectedLanguage,
          targetLanguage: job.input.targetLanguage,
          voiceLabel: job.voiceLabel,
          sourceVideoName: job.input.sourceVideoName,
          mediaKind: job.input.mediaKind || "video",
          keepBackground: job.input.keepBackground,
          backgroundLevel: job.input.backgroundLevel,
          peaks: assembled.peaks,
          srtText,
          vttText,
          sourceSrtText,
          sourceVttText,
          dualSrtText,
          vadReferenceInfo: job.vadReferenceInfo,
          modelUsed: job.modelUsed,
          segments: assembled.alignedSegments,
          stageLabel,
          assignedStudioLabel: job.assignedStudioLabel,
          startedAt: job.createdAt,
          groupId: job.groupId ?? null,
          groupOrder: job.groupOrder ?? 0,
          editable: Boolean(job.editable),
          revision: 0,
        },
      });

      job.storageProvider = stored.record.storageProvider;
      job.expiresAt = stored.record.expiresAt;
      job.ttlMs = stored.record.ttlMs;
      job.mimeType = stored.record.mimeType;
      job.byteLength = stored.record.byteLength;
      job.durationSeconds = assembled.durationSeconds;
      job.peaks = assembled.peaks;
      job.srtText = srtText;
      job.vttText = vttText;
      job.sourceSrtText = sourceSrtText;
      job.sourceVttText = sourceVttText;
      job.dualSrtText = dualSrtText;
      job.alignedSegments = assembled.alignedSegments;
      stopMixing();
      job.status = "completed";
      job.progress = 100;
      job.completedAt = completedAt;
      job.stageLabel = stageLabel;
      await this.persistPendingJob(job);
    } catch (err) {
      job.status = "failed";
      job.error = err instanceof Error ? err.message : "Video dubbing failed";
      job.stageLabel = "Failed";
      job.completedAt = Date.now();
      // A cancelled job was already removed: nothing of it is kept.
      if (!job.cancelled) await this.persistPendingJob(job);
    } finally {
      await this.releaseSource(job);
    }
  }

  /**
   * Changes the words of some lines of a finished dub and voices just those lines again, in the same
   * voice (and, for a speaker cloned from the file, with that line's own original delivery). Each new
   * line goes where the old one played; the rest of the dub stays exactly as it was. Runs in the
   * background: the dub stays playable and its `editing` flag is set until the new audio is saved.
   */
  public async reviseLines(options: {
    jobId: string;
    ownerId: string;
    edits: Array<{ id: string; translatedText: string }>;
  }): Promise<{ job: DubJobSnapshot } | { error: string; status: number }> {
    await this.ensureInitialized();
    const job = this.jobs.get(options.jobId);
    if (!job || job.ownerId !== options.ownerId) return { error: "Dubbing job not found.", status: 404 };
    if (job.status !== "completed") return { error: "This dub is not finished yet.", status: 409 };
    if (!job.editable) return { error: "This dub cannot be edited line by line. Dub it again to edit it.", status: 409 };
    if (job.editing) return { error: "Lines of this dub are already being voiced.", status: 409 };

    const byId = new Map(job.alignedSegments.map((seg) => [seg.id, seg]));
    const edits = options.edits
      .map((e) => ({ id: e.id, text: e.translatedText.replace(/\s+/g, " ").trim().slice(0, 600) }))
      .filter((e) => byId.has(e.id) && e.text && e.text !== byId.get(e.id)!.translatedText.trim());
    if (edits.length === 0) return { error: "No line was changed.", status: 400 };
    if (edits.length > 60) return { error: "Change up to 60 lines at a time.", status: 400 };

    const readyLabel = job.stageLabel;
    job.editing = true;
    job.lastEditError = null;
    job.stageLabel = `Voicing ${edits.length} changed line${edits.length > 1 ? "s" : ""}...`;
    void this.runLineRevision(job, edits, readyLabel).catch(() => {});
    return { job: this.toSnapshot(job) };
  }

  private async runLineRevision(
    job: InternalDubJob,
    edits: Array<{ id: string; text: string }>,
    readyLabel: string,
  ): Promise<void> {
    try {
      const files = await loadDubEditKit(this.cacheRoot, job.id);
      if (!files) throw new Error("The files for editing this dub are gone. Dub it again to edit it.");
      const { kit } = files;
      const revision = (job.revision ?? 0) + 1;
      const order = [...job.alignedSegments].sort((a, b) => a.alignedStartSec - b.alignedStartSec);
      const speakerAudio = new Map(kit.speakers.map((sp) => [sp.speakerId, sp]));

      const speakersToRegister: IndexTtsSpeakerToRegister[] = kit.speakers.map((sp) => ({
        speakerId: sp.speakerId,
        audioBase64: sp.audioBase64,
        referenceText: sp.referenceText,
      }));
      const tasks: IndexTtsSegmentTask[] = edits.map((edit) => {
        const seg = job.alignedSegments.find((x) => x.id === edit.id)!;
        const changed: DubSegment = { ...seg, translatedText: edit.text };
        const text =
          kit.engine === "s2pro"
            ? prepareDubLineForSynthesis(changed, kit.tone) || edit.text
            : prepareIndexTtsLine(changed) || edit.text;
        let speakerId = kit.speakerOf[String(seg.speaker ?? 0)] ?? kit.fallbackSpeakerId;
        // A speaker cloned from the file hears this line's own delivery, as in the first dub.
        const base = speakerAudio.get(speakerId);
        if (base?.own && files.vocalsWav && seg.endSec - seg.startSec >= OWN_DELIVERY_MIN_SEC) {
          const clip = sliceSegmentEmotionAudio(files.vocalsWav, seg.startSec, seg.endSec);
          const joined = clip ? joinReferenceClips(Buffer.from(base.audioBase64, "base64"), clip) : null;
          if (joined) {
            const sid = `${speakerId}_edit_${seg.id}_${revision}`;
            speakersToRegister.push({
              speakerId: sid,
              audioBase64: joined,
              referenceText: `${base.referenceText} ${seg.sourceText}`.trim(),
              optional: true,
              fallbackSpeakerId: speakerId,
            });
            speakerId = sid;
          }
        }
        return {
          text,
          speakerId,
          referenceText: base?.referenceText,
          temperature: kit.synth.temperature,
          topP: kit.synth.topP,
          repetitionPenalty: kit.synth.repetitionPenalty,
          maxNewTokens: estimateMaxNewTokens(text),
        };
      });

      const windowOf = (seg: DubAlignedSegment) => {
        const next = order.find((x) => x.alignedStartSec > seg.alignedStartSec + 0.01);
        const end = next ? next.alignedStartSec - 0.12 : Math.max(seg.alignedEndSec + 1.2, job.durationSeconds);
        return Math.max(0.4, end - seg.alignedStartSec);
      };
      const spokenOf = (wav: Buffer) => {
        try {
          const p = parseWav(wav);
          return trimChunkSilence(p.pcmData, p.sampleRate, p.numChannels, p.bitsPerSample).length / ((p.bitsPerSample / 8) * p.numChannels) / p.sampleRate;
        } catch {
          return 0;
        }
      };

      const voiced = await synthesizeWithIndexTtsPool({
        tasks,
        lang: kit.language,
        speakersToRegister,
        onStageLabel: (label) => {
          job.stageLabel = label;
        },
      });
      // A take far too long for its place is voiced once more, and the closer one kept.
      const segs = edits.map((e) => job.alignedSegments.find((x) => x.id === e.id)!);
      const need = (k: number, wav: Buffer) => spokenOf(wav) / windowOf(segs[k]);
      const again = segs.map((_, k) => k).filter((k) => need(k, voiced.wavs[k]) > 1.25);
      if (again.length > 0) {
        job.stageLabel = `Voicing ${again.length} line(s) once more to fit their time...`;
        const more = await synthesizeWithIndexTtsPool({
          tasks: again.map((k) => tasks[k]),
          lang: kit.language,
          speakersToRegister,
        }).catch(() => null);
        again.forEach((k, n) => {
          const wav = more?.wavs[n];
          if (wav && need(k, wav) < need(k, voiced.wavs[k])) voiced.wavs[k] = wav;
        });
      }

      job.stageLabel = "Putting the new lines in and mixing...";
      const swaps = [];
      const updated = new Map<string, DubAlignedSegment>();
      for (let k = 0; k < segs.length; k += 1) {
        const seg = segs[k];
        const windowSec = windowOf(seg);
        const fitted = await fitEditedLine(voiced.wavs[k], {
          windowSec,
          slotSec: Math.max(0.45, seg.endSec - seg.startSec),
        });
        swaps.push({
          oldStartSec: seg.alignedStartSec,
          oldEndSec: seg.alignedEndSec,
          startSec: seg.alignedStartSec,
          limitEndSec: seg.alignedStartSec + windowSec,
          pcm16Mono: fitted.pcm16Mono,
        });
        const playsSec = Math.min(fitted.durationSec, windowSec);
        updated.set(seg.id, {
          ...seg,
          translatedText: edits[k].text,
          alignedEndSec: Number((seg.alignedStartSec + playsSec).toFixed(2)),
          spokenDurationSec: Number(playsSec.toFixed(2)),
          speedApplied: Number(fitted.speed.toFixed(2)),
        });
      }
      const speechWav = replaceLinesInSpeechTrack(files.speechWav, swaps);
      const mixed = await remixSpeechTrack({
        speechWav,
        bedWav: files.bedWav,
        backgroundLevel: kit.backgroundLevel,
        isInstrumentalStem: kit.isInstrumentalStem,
        title: kit.title,
        voiceLabel: kit.voiceLabel,
      });

      const alignedSegments = job.alignedSegments.map((seg) => updated.get(seg.id) ?? seg);
      const srtText = buildSrtFromSegments(alignedSegments, true);
      const vttText = buildVttFromSegments(alignedSegments, true);
      const dualSrtText = buildDualSrtFromSegments(alignedSegments);

      job.stageLabel = "Saving the updated dub...";
      const prev = await this.store.getRecord<DubStoredMeta>(job.id, job.ownerId);
      const stored = await this.store.saveArtifact<DubStoredMeta>({
        id: job.id,
        toolSlug: DUB_TOOL_SLUG,
        ownerId: job.ownerId,
        fileName: job.fileName.replace(/\.wav$/i, ".mp3"),
        mimeType: "audio/mpeg",
        buffer: mixed.mp3Buffer,
        createdAt: job.createdAt,
        completedAt: Date.now(),
        durationSeconds: mixed.durationSeconds,
        meta: {
          ...((prev?.meta as DubStoredMeta | undefined) ?? {}),
          peaks: mixed.peaks,
          srtText,
          vttText,
          dualSrtText,
          segments: alignedSegments,
          editable: true,
          revision,
        },
      });
      await saveDubEditSpeech(this.cacheRoot, job.id, speechWav);

      job.fileName = job.fileName.replace(/\.wav$/i, ".mp3");
      job.mimeType = stored.record.mimeType;
      job.byteLength = stored.record.byteLength;
      job.expiresAt = stored.record.expiresAt;
      job.ttlMs = stored.record.ttlMs;
      job.durationSeconds = mixed.durationSeconds;
      job.peaks = mixed.peaks;
      job.srtText = srtText;
      job.vttText = vttText;
      job.dualSrtText = dualSrtText;
      job.alignedSegments = alignedSegments;
      job.revision = revision;
      job.stageLabel = readyLabel;
      console.info(`[dub ${job.id}] voiced ${edits.length} edited line(s), revision ${revision}`);
    } catch (err) {
      job.lastEditError = err instanceof Error ? err.message : "Could not voice the changed lines.";
      job.stageLabel = readyLabel;
      console.warn(`[dub ${job.id}] line edit failed: ${job.lastEditError}`);
    } finally {
      job.editing = false;
      await this.persistPendingJob(job).catch(() => {});
    }
  }

  public async attachMuxedVideo(options: {
    jobId: string;
    ownerId: string;
    videoBuffer: Buffer;
    fileName: string;
    mimeType: string;
  }): Promise<DubJobSnapshot | null> {
    await this.ensureInitialized();
    const job = this.jobs.get(options.jobId);
    if (!job || job.ownerId !== options.ownerId) return null;

    const videoGenId = `${job.id}_mp4`;
    const stored = await this.store.saveArtifact({
      id: videoGenId,
      toolSlug: `${DUB_TOOL_SLUG}-video`,
      ownerId: options.ownerId,
      fileName: options.fileName,
      mimeType: options.mimeType,
      buffer: options.videoBuffer,
      createdAt: job.createdAt,
      completedAt: Date.now(),
      durationSeconds: job.durationSeconds,
      meta: { parentDubJobId: job.id },
    });

    job.videoGenId = stored.record.id;
    return this.toSnapshot(job);
  }

  public async listJobsAsync(ownerId: string): Promise<DubJobSnapshot[]> {
    await this.ensureInitialized();
    const now = Date.now();
    return Array.from(this.jobs.values())
      .filter((j) => j.ownerId === ownerId && j.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 30)
      .map((j) => this.toSnapshot(j));
  }

  public async getJobAsync(id: string, ownerId: string): Promise<DubJobSnapshot | null> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId || job.expiresAt <= Date.now()) return null;
    return this.toSnapshot(job);
  }

  public async deleteJob(id: string, ownerId: string): Promise<boolean> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId) return false;
    const qIdx = this.pendingQueue.indexOf(id);
    if (qIdx !== -1) this.pendingQueue.splice(qIdx, 1);
    const neverStarted = qIdx !== -1 && job.status === "queued";
    // Still running: it stops at its next step instead of finishing for nobody.
    if (job.status !== "completed" && job.status !== "failed") job.cancelled = true;
    this.jobs.delete(id);
    this.refreshQueueLabels();
    await fsp.unlink(path.join(this.cacheRoot, "jobs", `${id}.json`)).catch(() => {});
    // A running dub lets go of its audio when it stops; one that never started does it now.
    if (neverStarted || (job.status !== "queued" && !job.groupId)) await this.releaseSource(job);
    if (job.videoGenId) {
      await this.store.deleteGeneration(job.videoGenId, ownerId);
    }
    await this.store.deleteGeneration(id, ownerId);
    await deleteDubEditKit(this.cacheRoot, id);
    return true;
  }

  private toSnapshot(job: InternalDubJob): DubJobSnapshot {
    const now = Date.now();
    const bootElapsedMs =
      job.status === "waiting_for_server" && job.bootStartedAt
        ? Math.max(0, now - job.bootStartedAt)
        : 0;
    const elapsedMs = Math.max(0, (job.completedAt ?? now) - job.createdAt);

    return {
      id: job.id,
      ownerId: job.ownerId,
      groupId: job.groupId ?? null,
      groupOrder: job.groupOrder ?? 0,
      editable: Boolean(job.editable) && job.status === "completed",
      editing: Boolean(job.editing),
      revision: job.revision ?? 0,
      lastEditError: job.lastEditError ?? null,
      status: job.status,
      progress: job.progress,
      stageLabel: job.stageLabel,
      assignedStudioLabel: job.assignedStudioLabel,
      bootElapsedMs,
      elapsedMs,
      segmentsDone: job.segmentsDone,
      segmentsTotal: job.segmentsTotal,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      expiresAt: job.expiresAt,
      ttlMs: job.ttlMs,
      storageProvider: job.storageProvider,
      // A new revision is a new address, so nothing plays the audio from before the edit.
      audioUrl: job.status === "completed" ? `/api/generations/${job.id}/file${job.revision ? `?v=${job.revision}` : ""}` : null,
      downloadUrl:
        job.status === "completed"
          ? `/api/generations/${job.id}/file?download=1${job.revision ? `&v=${job.revision}` : ""}`
          : null,
      videoUrl: job.videoGenId ? `/api/generations/${job.videoGenId}/file` : null,
      videoDownloadUrl: job.videoGenId ? `/api/generations/${job.videoGenId}/file?download=1` : null,
      mimeType: job.mimeType,
      byteLength: job.byteLength,
      durationSeconds: job.durationSeconds,
      peaks: job.peaks,
      sourceLanguage: job.input.sourceLanguage,
      detectedLanguage: job.detectedLanguage,
      targetLanguage: job.input.targetLanguage,
      voiceLabel: job.voiceLabel,
      keepBackground: job.input.keepBackground,
      backgroundLevel: job.input.backgroundLevel,
      fileName: job.fileName,
      sourceVideoName: job.input.sourceVideoName,
      mediaKind: job.input.mediaKind || "video",
      srtText: job.srtText,
      vttText: job.vttText,
      sourceSrtText: job.sourceSrtText,
      sourceVttText: job.sourceVttText,
      dualSrtText: job.dualSrtText,
      vadReferenceInfo: job.vadReferenceInfo,
      modelUsed: job.modelUsed,
      segments: job.alignedSegments,
      error: job.error,
    };
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __frebiesVideoDubManager: VideoDubManagerCore | undefined;
}

export function getVideoDubManager(): VideoDubManagerCore {
  const cur = globalThis.__frebiesVideoDubManager as (VideoDubManagerCore & { revision?: number }) | undefined;
  if (!cur || cur.revision !== DUB_MANAGER_REVISION) {
    const fresh = new VideoDubManagerCore();
    globalThis.__frebiesVideoDubManager = fresh;
    return fresh;
  }
  return cur;
}
