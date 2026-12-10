import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CustomVoiceInput, VoiceId } from "@/components/tool/audio/tts/model";
import { getPresetVoiceReference, getPresetVoiceReferenceAsync } from "@/lib/audio/voice-presets";
import { getTtsManager } from "@/lib/audio/tts-manager";
import { settleStoppedRun, type JobCharge, type JobCredits } from "@/lib/billing/worker-billing";
import { estimateMaxNewTokens } from "@/lib/audio/tts-text";
import { getGenerationStore } from "@/lib/storage/generation-store";
import { DEFAULT_GENERATION_TTL_MS } from "@/lib/storage/retention";
import {
  decodeAudioClip,
  measureDecodedAudioSec,
  probeMediaBuffer,
  probeMediaFile,
  sniffMediaExtension,
} from "@/lib/media/probe";
import { ConcurrencyLimiter } from "@/lib/security/rate-limit";
import {
  ClientError,
  badRequest,
  conflict,
  isClientError,
  notFound,
  rateLimited,
  tooLarge,
  unsupportedMedia,
} from "@/lib/security/errors";
import { isConsentTime, voiceConsentRequired } from "@/lib/security/voice-consent";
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
  loadDubEditState,
  pruneDubEditKits,
  saveDubEditKit,
  saveDubEditSpeech,
  saveDubEditState,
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
  type DubLlmContext,
  type DubLlmUsage,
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
  DUB_SEGMENT_END_SLACK_SEC,
  DUB_SOURCE_LANGUAGES,
  DUB_TARGET_LANGUAGES,
  DUB_TONES,
  DUB_VOICE_CLIP_MAX_SEC,
  DUB_VOICE_CLIP_MIN_SEC,
  DubCancelledError,
  INDEXTTS_SUPPORTED_LANGS,
  MAX_DUB_ACTIVE_RUNS_PER_OWNER,
  MAX_DUB_CAST,
  MAX_DUB_DURATION_SEC,
  MAX_DUB_LANGUAGES_PER_RUN,
  MAX_DUB_LINE_EDITS,
  MAX_DUB_QUEUED_JOBS,
  MAX_DUB_REVISIONS_PER_JOB,
  MAX_DUB_SCRIPT_CHARS_PER_MIN,
  MAX_DUB_SEGMENTS,
  MAX_DUB_SOURCE_BYTES,
  MAX_DUB_SOURCE_LINE_CHARS,
  MAX_DUB_TRANSLATED_LINE_CHARS,
  MAX_DUB_VIDEO_BYTES,
  MAX_DUB_VOICE_CLIP_BASE64,
  MAX_DUB_VOICE_CLIPS_BASE64,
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
  isDubCancelled,
} from "./dub-types";

export const DUB_TOOL_SLUG = "video/dubbing";
const DUB_MANAGER_REVISION = 7;
/** Biggest finished video kept with a dub, in pixels (4096 x 2160). */
const MAX_DUB_VIDEO_PIXELS = 4096 * 2160;
/** Shape of a studio voice id ("aria"). Anything else is refused before it reaches a file lookup or the voice server. */
const VOICE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
/** Shape of a script line's id ("seg_12"). */
const LINE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const VOICE_SAMPLE_LENGTH_MESSAGE = `Each voice sample must be ${DUB_VOICE_CLIP_MIN_SEC} to ${DUB_VOICE_CLIP_MAX_SEC} seconds long.`;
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
  /** In a queued dub's saved state only: the stored copy of `audioBase64` (see persistPendingJob). */
  sample?: string;
};

/** The dub's one uploaded voice; in a queued dub's saved state its audio is a stored `sample` instead. */
type DubCustomVoice = CustomVoiceInput & { sample?: string };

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
  customVoice?: DubCustomVoice | null;
  /** One voice per speaker, in the order they first talk. When given it wins over voiceMode and customVoice. */
  speakerVoices?: SpeakerVoiceInput[] | null;
  /**
   * When the person confirmed they have the right to copy the voices (ISO 8601). Required whenever the dub
   * copies one (copiesVoice; lib/security/voice-consent.ts). Without it nobody's voice is cloned.
   */
  voiceConsentAt?: string | null;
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
  /**
   * A dub sent without audio of its own names an earlier dub of the same owner here; it is billed on that
   * dub's measured length. Without audio and without this, the dub is refused.
   */
  sourceJobId?: string | null;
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
  /** Length of the uploaded audio as the server measured it (ffprobe), in seconds. Billing reads this. */
  sourceDurationSec?: number | null;
  /** When the job left the queue and began work. A dub that never started costs nothing. */
  startedAt?: number | null;
  /** Line-edit requests this dub has had, failed ones included. */
  revisionRequests?: number;
  /** A finished video is being saved for this dub right now. */
  attachingVideo?: boolean;
  /** What the dub used: LLM tokens and characters sent to the voice. */
  usage?: DubUsage;
  /**
   * This dub's credits: every language of a run holds its own, settled when that language ends (kept when it
   * worked or was stopped after it started, given back when it failed or never started). Never saved to disk.
   */
  charge?: JobCharge | null;
  /** How the dub's credits are reserved again when its hold grew old in the queue. Never saved to disk. */
  billingHooks?: DubRunHooks | null;
  /** Times its credits were reserved again (see DUB_HOLD_RENEW_AFTER_MS). */
  holdRenewals?: number;
  /**
   * Saved with a dub that is still queued: the hold its credits sit in, so a dub picked up again after a
   * restart takes that hold over (or reserves anew when it ran out meanwhile). Nothing about the person.
   */
  heldCredits?: { holdId: string; amount: number; reservedAt: number } | null;
  /** Picked up again after a restart, not started yet (see chargeResumedJob). In memory only. */
  resumed?: boolean;
  /** Taking over the hold it had before the restart, begun at start-up (see adoptRestoredHold). In memory only. */
  adopting?: Promise<void> | null;
};

/** A stored voice sample of a queued dub: 32 hex characters and .wav. */
const SAMPLE_NAME_PATTERN = /^[a-f0-9]{32}\.wav$/;

/** Whether a dub copies someone's voice: cloning (from the video or a sample), an uploaded voice, or a cast entry that is not a studio voice. */
export function copiesVoice(input: Pick<CreateDubJobInput, "voiceMode" | "customVoice" | "speakerVoices">): boolean {
  return (
    input.voiceMode === "clone" ||
    Boolean(input.customVoice?.audioBase64) ||
    (input.speakerVoices ?? []).some((v) => v.source !== "studio")
  );
}

/** A dub as the worker sends it: the snapshot, plus its run's credits while this process knows them. */
export type DubJobView = DubJobSnapshot & { credits?: JobCredits };

/** Hooks of one paid dub run (new dubs). */
export type DubRunHooks = {
  /**
   * Called with the measured length (seconds) and the dubs' ids (one per language) once everything is
   * checked, before anything is queued, and awaited: it returns each dub's credits, in the order of `jobIds`
   * (the worker reserves one hold per language, so each language is settled as soon as it ends); throw to
   * refuse. `runId` is unique to this run.
   */
  onMeasured?: (
    measuredSec: number,
    languages: number,
    info: { runId: string; jobIds: string[] },
  ) => Promise<Array<JobCharge | null> | null | void> | Array<JobCharge | null> | null | void;
  /**
   * Called when a dub starts more than DUB_HOLD_RENEW_AFTER_MS after its credits were reserved (it waited long
   * in the queue): the ledger ends a hold 24 hours after it was made, so its credits are reserved again under
   * a new hold (`attempt` 1, 2, ...) after the old one was given back. Throw when that fails.
   */
  onRenew?: (info: { jobId: string; measuredSec: number; attempt: number }) => Promise<JobCharge | null> | JobCharge | null;
  /**
   * For a dub picked up again after a restart: takes over the hold it had (still active on the ledger) and
   * returns it as this dub's credits, or null when that hold is gone (its lease ran out meanwhile and the
   * credits went back; the dub then reserves anew through onRenew). Throw when the ledger can't say.
   */
  onAdopt?: (hold: { holdId: string; amount: number; reservedAt: number }) => Promise<JobCharge | null> | JobCharge | null;
};

/** Hooks of one line re-voice. */
export type DubRevoiceHooks = {
  /**
   * Called once the request is checked, before any voice server is asked, and awaited: `revisionIndex` counts
   * the dub's earlier successful re-voices (from its saved edit state; a very large number when that state is
   * missing), `characters` is the new text it will voice (every changed line). Returns the re-voice's credits;
   * throw to refuse. `opId` is unique to this request.
   */
  onRevoice?: (info: {
    jobId: string;
    revisionIndex: number;
    characters: number;
    opId: string;
  }) => Promise<JobCharge | null | void> | JobCharge | null | void;
};

/** A dub whose edit state is missing is charged as if its free re-voices were used up. */
const UNKNOWN_REVISION_INDEX = 1_000_000;

/**
 * A dub that starts this long after its credits were reserved gets a fresh hold first, so the hold has at
 * least 12 of the ledger's 24 hours left for the dub itself. BILLING_DUB_RENEW_AFTER_MS (1 s to 20 h) sets
 * it for tests.
 */
const DUB_HOLD_RENEW_AFTER_MS = (() => {
  const raw = Number((process.env.BILLING_DUB_RENEW_AFTER_MS ?? "").trim() || Number.NaN);
  return Number.isInteger(raw) && raw >= 1_000 && raw <= 20 * 60 * 60_000 ? raw : 12 * 60 * 60_000;
})();

/** Measuring an upload's decoded length: one per owner, a few in all (a 2-hour file is a full decode). */
const measuring = new ConcurrencyLimiter(1, 3);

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
  sourceDurationSec?: number | null;
  revisionRequests?: number;
  usage?: DubUsage;
  /** For a dub that copied a voice: when that was confirmed (the consent record, kept with the result). */
  voiceConsentAt?: string;
};

/** What one dub used, for billing: LLM tokens and the characters sent to the voice. */
type DubUsage = {
  llmCalls: number;
  llmPromptTokens: number;
  llmCompletionTokens: number;
  llmCostUsd: number;
  ttsChars: number;
  ttsTakes: number;
};

function emptyUsage(): DubUsage {
  return { llmCalls: 0, llmPromptTokens: 0, llmCompletionTokens: 0, llmCostUsd: 0, ttsChars: 0, ttsTakes: 0 };
}

function countLlmUsage(usage: DubUsage, u: DubLlmUsage): void {
  usage.llmCalls += 1;
  usage.llmPromptTokens += u.promptTokens;
  usage.llmCompletionTokens += u.completionTokens;
  if (typeof u.costUsd === "number") usage.llmCostUsd += u.costUsd;
}

function countTtsUsage(usage: DubUsage, tasks: IndexTtsSegmentTask[]): void {
  usage.ttsTakes += tasks.length;
  usage.ttsChars += tasks.reduce((n, t) => n + t.text.length, 0);
}

/** What the owner sees when a dub fails: a ClientError's own words, otherwise a plain line. Details go to the log. */
function publicDubError(err: unknown, fallback: string): string {
  return isClientError(err) ? err.message : fallback;
}

/** A voice sample's base64, without any `data:...;base64,` prefix. */
function stripDataUrl(b64: string): string {
  const comma = b64.startsWith("data:") ? b64.indexOf(",") : -1;
  return comma >= 0 ? b64.slice(comma + 1) : b64;
}

/** The languages of one run: each on the supported list, no repeats, at most MAX_DUB_LANGUAGES_PER_RUN. */
function checkLanguages(codes: DubTargetLanguageCode[]): DubTargetLanguageCode[] {
  const supported = new Set<string>(DUB_TARGET_LANGUAGES.map((l) => l.code));
  const languages = Array.from(new Set(codes));
  if (languages.length === 0) throw badRequest("Pick a language to dub into.", "BAD_LANGUAGE");
  if (languages.length > MAX_DUB_LANGUAGES_PER_RUN) {
    throw badRequest(`Pick up to ${MAX_DUB_LANGUAGES_PER_RUN} languages at once.`, "TOO_MANY_LANGUAGES");
  }
  if (languages.some((code) => typeof code !== "string" || !supported.has(code))) {
    throw badRequest("One of the languages can't be dubbed into.", "BAD_LANGUAGE");
  }
  return languages;
}

/**
 * Measures uploaded audio: ffprobe reads the header (plain media containers only, see lib/media/probe.ts), and
 * the samples it really decodes to are counted too, since a header can say 60 s for audio that plays 64.5 s
 * (and the dub itself decodes the audio again). The dub is priced on the longer of the two. Throws ClientError
 * for a file that is not audio, has no sound, or is too long or too short.
 */
async function measureSourceAudio(filePath: string, ownerId: string): Promise<number> {
  const probe = await probeMediaFile(filePath, {
    kinds: ["audio", "video"],
    maxDurationSec: MAX_DUB_DURATION_SEC + 5,
  });
  if (!probe.hasAudio) throw unsupportedMedia("This file has no audio track.");
  const release = measuring.tryAcquire(ownerId);
  if (!release) {
    if (measuring.inUse(ownerId) > 0) throw rateLimited("Your last upload is still being checked. Try again in a moment.", 10);
    throw new ClientError(503, "BUSY", "Dubbing is busy right now. Try again in a minute.", { retryAfterSec: 15 });
  }
  let decodedSec: number;
  try {
    decodedSec = await measureDecodedAudioSec(filePath, probe, { maxSec: MAX_DUB_DURATION_SEC + 5 });
  } catch (err) {
    if (isClientError(err)) throw err;
    console.warn("[dub] source decode failed:", err instanceof Error ? err.message.slice(0, 300) : err);
    throw unsupportedMedia("We couldn't read this file's audio. Try an MP3, WAV or M4A.");
  } finally {
    release();
  }
  if (decodedSec > MAX_DUB_DURATION_SEC + 5) {
    throw tooLarge("This media is longer than the 2-hour limit.", { maxDurationSec: MAX_DUB_DURATION_SEC });
  }
  const sec = Math.max(probe.durationSec, decodedSec);
  if (!(sec >= 1) || !(decodedSec > 0)) throw badRequest("The audio is too short to dub.", "TOO_SHORT");
  return Math.min(MAX_DUB_DURATION_SEC, sec);
}

/** Voice samples go to the voice server as 24 kHz mono WAV, the rate of the samples cut from the video itself. */
const VOICE_SAMPLE_RATE = 24_000;

/**
 * Checks one voice sample: real audio (no picture), DUB_VOICE_CLIP_MIN_SEC to DUB_VOICE_CLIP_MAX_SEC long
 * by the samples it decodes to, not by its header. Returns it as base64 of our own WAV, which is what the
 * voice server gets: never the upload itself.
 */
async function checkVoiceSample(b64: string): Promise<string> {
  const bytes = Buffer.from(b64, "base64");
  let decoded;
  try {
    decoded = await decodeAudioClip(bytes, {
      maxSec: DUB_VOICE_CLIP_MAX_SEC,
      sampleRate: VOICE_SAMPLE_RATE,
      timeoutMs: 30_000,
      nameHint: "voice",
    });
  } catch (err) {
    if (isClientError(err) && err.status === 413) throw tooLarge(VOICE_SAMPLE_LENGTH_MESSAGE);
    if (isClientError(err)) throw unsupportedMedia("A voice sample isn't audio we can read. Record or upload it again.");
    if ((err as { reason?: string }).reason === "missing") throw err;
    console.warn(`[dub] voice sample could not be decoded: ${err instanceof Error ? err.message.slice(0, 300) : err}`);
    throw unsupportedMedia("A voice sample isn't audio we can read. Record or upload it again.");
  }
  if (decoded.probe.hasVideo) throw unsupportedMedia("A voice sample must be audio only.");
  if (decoded.durationSec < DUB_VOICE_CLIP_MIN_SEC) throw badRequest(VOICE_SAMPLE_LENGTH_MESSAGE, "VOICE_SAMPLE_LENGTH");
  return decoded.wav.toString("base64");
}

/**
 * The cast and the uploaded voice, checked: sizes first (cheap), then every sample probed. Returns them with
 * text fields trimmed and base64 without a data-URL prefix.
 */
async function checkVoices(
  input: CreateDubJobInput,
): Promise<{ speakerVoices: SpeakerVoiceInput[] | null; customVoice: CustomVoiceInput | null }> {
  if (input.voiceId && !VOICE_ID_PATTERN.test(input.voiceId)) throw badRequest("Pick a voice from the list.", "BAD_VOICE");
  const cast = Array.isArray(input.speakerVoices) ? input.speakerVoices : [];
  if (cast.length > MAX_DUB_CAST) throw badRequest(`List up to ${MAX_DUB_CAST} speakers.`, "TOO_MANY_SPEAKERS");
  const speakerVoices = cast.map((v) => {
    if (v.voiceId && !VOICE_ID_PATTERN.test(v.voiceId)) throw badRequest("Pick a voice from the list.", "BAD_VOICE");
    return {
      ...v,
      speaker: Number.isFinite(v.speaker) ? Math.max(0, Math.min(99, Math.floor(v.speaker))) : 0,
      audioBase64: v.audioBase64 ? stripDataUrl(v.audioBase64) : undefined,
      text: typeof v.text === "string" ? v.text.trim().slice(0, 800) : "",
      name: typeof v.name === "string" ? v.name.trim().slice(0, 60) : undefined,
    };
  });
  const customVoice = input.customVoice?.audioBase64
    ? {
        ...input.customVoice,
        name: String(input.customVoice.name || "Speaker voice").trim().slice(0, 60),
        audioBase64: stripDataUrl(input.customVoice.audioBase64),
        text: String(input.customVoice.text || "").trim().slice(0, 800),
      }
    : null;

  const clips = speakerVoices.map((v) => v.audioBase64 || "").filter(Boolean);
  if (customVoice) clips.push(customVoice.audioBase64);
  let total = 0;
  for (const clip of clips) {
    if (clip.length > MAX_DUB_VOICE_CLIP_BASE64) throw tooLarge(`A voice sample is too large. ${VOICE_SAMPLE_LENGTH_MESSAGE}`);
    total += clip.length;
  }
  if (total > MAX_DUB_VOICE_CLIPS_BASE64) {
    throw tooLarge("The voice samples are too large together. Use shorter samples.");
  }
  // Each sample is checked once and replaced by our own decode of it.
  const decoded = new Map<string, string>();
  for (const clip of new Set(clips)) decoded.set(clip, await checkVoiceSample(clip));
  const swap = (clip: string | undefined) => (clip ? (decoded.get(clip) ?? clip) : clip);
  return {
    speakerVoices:
      speakerVoices.length > 0 ? speakerVoices.map((v) => ({ ...v, audioBase64: swap(v.audioBase64) })) : null,
    customVoice: customVoice ? { ...customVoice, audioBase64: swap(customVoice.audioBase64) ?? "" } : null,
  };
}

/**
 * Checks a script sent with a dub against the audio's measured length: every time a real number inside
 * the audio (one second of slack at the end), no line ending before it starts, and no more text than about
 * MAX_DUB_SCRIPT_CHARS_PER_MIN characters per minute (translations may run half again as long).
 */
function checkSegments(segments: DubSegment[], measuredSec: number): DubSegment[] {
  const list = Array.isArray(segments) ? segments : [];
  if (list.length > MAX_DUB_SEGMENTS) {
    throw badRequest(`A dub can have up to ${MAX_DUB_SEGMENTS.toLocaleString("en-US")} lines.`, "TOO_MANY_LINES");
  }
  let sourceChars = 0;
  let translatedChars = 0;
  for (const seg of list) {
    const start = seg?.startSec;
    const end = seg?.endSec;
    if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end)) {
      throw badRequest("A line of the script has no valid start or end time.", "BAD_LINE_TIME");
    }
    if (start < 0 || end < 0) throw badRequest("A line of the script starts before the audio does.", "BAD_LINE_TIME");
    if (end < start) throw badRequest("A line of the script ends before it starts.", "BAD_LINE_TIME");
    if (end > measuredSec + DUB_SEGMENT_END_SLACK_SEC) {
      throw badRequest("A line of the script runs past the end of the audio.", "BAD_LINE_TIME");
    }
    const source = typeof seg.sourceText === "string" ? seg.sourceText : "";
    const translated = typeof seg.translatedText === "string" ? seg.translatedText : "";
    if (source.length > MAX_DUB_SOURCE_LINE_CHARS || translated.length > MAX_DUB_TRANSLATED_LINE_CHARS) {
      throw badRequest("A line of the script is too long.", "LINE_TOO_LONG");
    }
    sourceChars += source.length;
    translatedChars += translated.length;
  }
  const budget = Math.ceil(MAX_DUB_SCRIPT_CHARS_PER_MIN * Math.max(1, measuredSec / 60));
  if (sourceChars > budget || translatedChars > Math.ceil(budget * 1.5)) {
    throw badRequest("The script is too long for the length of the audio.", "SCRIPT_TOO_LONG");
  }
  // Line ids end up in file and voice names (a changed line gets its own voice on the voice server), so
  // only short plain ids are kept, each once; any other line gets a fresh one.
  const used = new Set<string>();
  return list.map((seg, i) => {
    let id = typeof seg.id === "string" && LINE_ID_PATTERN.test(seg.id) && !used.has(seg.id) ? seg.id : "";
    for (let n = i + 1; !id; n += list.length) {
      if (!used.has(`seg_${n}`)) id = `seg_${n}`;
    }
    used.add(id);
    return {
      ...seg,
      id,
      sourceText: typeof seg.sourceText === "string" ? seg.sourceText : "",
      translatedText: typeof seg.translatedText === "string" ? seg.translatedText : "",
    };
  });
}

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
  /** Stops a running dub (or line edit) when its owner deletes it. */
  private readonly cancels = new Map<string, AbortController>();
  /** Owners whose new dub is being checked right now: one upload at a time each. */
  private readonly admitting = new Set<string>();
  private activeJobs = 0;
  private readonly maxConcurrent = 1;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  /** Credit hooks for dubs picked up again after a restart (set by the worker at start-up). */
  private restoreHooks: ((job: { id: string; ownerId: string; voiceConsentAt: string | null }) => DubRunHooks) | null = null;

  /**
   * How a dub picked up again after a restart gets its credits (onAdopt, onRenew). The worker sets this at
   * start-up, before start(); without it a dub that was queued when the worker stopped is not picked up.
   */
  public setRestoreHooks(make: (job: { id: string; ownerId: string; voiceConsentAt: string | null }) => DubRunHooks): void {
    this.restoreHooks = make;
  }

  /** Loads the saved dubs and picks up the ones that were still queued. The worker calls it once at start-up. */
  public async start(): Promise<void> {
    await this.ensureInitialized();
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
      const resumed = await this.restoreRecentJobs();
      // Audio, shared files and voice samples of dubs a restart cut short (marked failed above).
      await this.removeLeftoverRunFiles();
      this.initialized = true;
      // Edit files of dubs that expired or were deleted while the worker was away.
      const live = new Set(Array.from(this.jobs.values()).filter((j) => j.expiresAt > Date.now()).map((j) => j.id));
      void pruneDubEditKits(this.cacheRoot, live, DEFAULT_GENERATION_TTL_MS + 60 * 60_000)
        .then((n) => {
          if (n > 0) console.info(`[dub] removed edit files of ${n} dub(s) that are gone`);
        })
        .catch(() => {});
      if (resumed.length > 0) {
        console.info(`[dub] picked up ${resumed.length} queued dub(s) again after a restart`);
        // Their holds go back on the heartbeat at once, so they don't run out while the dubs wait their turn.
        for (const job of resumed) job.adopting = this.adoptRestoredHold(job);
        this.refreshQueueLabels();
        this.pumpQueue();
      }
    })();

    return this.initPromise;
  }

  /**
   * A dub picked up after a restart takes over the hold it had, while the ledger still has it (onAdopt: the hold
   * is extended and kept on the heartbeat from now on). Gone (it ran out while the worker was away): the dub
   * reserves anew when it starts. The ledger can't be asked: tried again when the dub starts. Never throws.
   */
  private async adoptRestoredHold(job: InternalDubJob): Promise<void> {
    const held = job.heldCredits ?? null;
    const adopt = job.billingHooks?.onAdopt;
    if (!held || !adopt || job.charge) return;
    try {
      job.charge = (await adopt(held)) ?? null;
      job.heldCredits = null;
    } catch (err) {
      console.warn(`[dub ${job.id}] its hold could not be taken over yet: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Where a run keeps its stored voice samples while it is queued (a run: one upload, all its languages). */
  private voiceDirOf(job: Pick<InternalDubJob, "id" | "groupId">): string {
    return path.join(this.cacheRoot, "voices", job.groupId || job.id);
  }

  /** A queued dub's audio file as saved: relative to the cache, forward slashes. */
  private savedSourcePath(abs: string | null): string | null {
    if (!abs) return null;
    const rel = path.relative(this.cacheRoot, abs).split(path.sep).join("/");
    return /^(tmp\/dub_[a-z0-9]{12}|groups\/grp_[a-z0-9]{12}\/source)\.[a-z0-9]{1,8}$/.test(rel) ? rel : null;
  }

  /**
   * Gets a dub that was queued when the worker stopped ready to run again: its audio and stored voice
   * samples are still here, it never started, and it has its voice consent where it copies a voice. Returns
   * false (the dub is then marked failed) otherwise.
   */
  private async readyToResume(job: InternalDubJob): Promise<boolean> {
    if (!this.restoreHooks || job.status !== "queued" || job.startedAt || job.cancelled) return false;
    // Saved state of a queued dub always has `heldCredits` (null without a hold): older saved state, which
    // dropped the audio file's place and kept no samples, can't be picked up.
    if (job.heldCredits === undefined) return false;
    const rel = job.tempSourceAudioPath;
    let sourcePath: string | null = null;
    if (rel) {
      if (!/^(tmp\/dub_[a-z0-9]{12}|groups\/grp_[a-z0-9]{12}\/source)\.[a-z0-9]{1,8}$/.test(rel)) return false;
      if (rel.startsWith("groups/") && !rel.startsWith(`groups/${job.groupId}/`)) return false;
      sourcePath = path.join(this.cacheRoot, ...rel.split("/"));
      if (!(await fsp.stat(sourcePath).then((s) => s.isFile()).catch(() => false))) return false;
    } else if (job.input.segments.length === 0) {
      return false;
    }
    const dir = this.voiceDirOf(job);
    const load = async (sample: string | undefined): Promise<string | null> => {
      if (!sample || !SAMPLE_NAME_PATTERN.test(sample)) return null;
      const bytes = await fsp.readFile(path.join(dir, sample)).catch(() => null);
      return bytes && bytes.length > 44 ? bytes.toString("base64") : null;
    };
    let customVoice: DubCustomVoice | null = null;
    if (job.input.customVoice) {
      const { sample, ...rest } = job.input.customVoice;
      const audio = await load(sample);
      if (!audio) return false;
      customVoice = { ...rest, audioBase64: audio };
    }
    let speakerVoices: SpeakerVoiceInput[] | null = null;
    if (job.input.speakerVoices) {
      speakerVoices = [];
      for (const voice of job.input.speakerVoices) {
        const { sample, ...rest } = voice;
        if (voice.source !== "custom") {
          speakerVoices.push({ ...rest, audioBase64: undefined });
          continue;
        }
        const audio = await load(sample);
        if (!audio) return false;
        speakerVoices.push({ ...rest, audioBase64: audio });
      }
    }
    const input = { ...job.input, customVoice, speakerVoices };
    if (copiesVoice(input) && !isConsentTime(input.voiceConsentAt)) return false;
    job.input = input;
    job.tempSourceAudioPath = sourcePath;
    job.status = "queued";
    job.progress = 4;
    job.stageLabel = "Waiting in line...";
    job.bootStartedAt = null;
    job.charge = null;
    job.resumed = true;
    job.billingHooks = this.restoreHooks({
      id: job.id,
      ownerId: job.ownerId,
      voiceConsentAt: isConsentTime(job.input.voiceConsentAt) ? job.input.voiceConsentAt : null,
    });
    return true;
  }

  /**
   * At start-up: removes the audio, shared run files and voice samples that no dub still queued needs (those
   * of dubs a restart cut short). The cache's tmp/ holds only dubs' uploaded audio.
   */
  private async removeLeftoverRunFiles(): Promise<void> {
    const queued = Array.from(this.jobs.values()).filter((j) => j.status === "queued");
    const keepRuns = new Set(queued.map((j) => j.groupId || j.id));
    const keepFiles = new Set(queued.map((j) => j.tempSourceAudioPath).filter((p): p is string => Boolean(p)));
    for (const sub of ["groups", "voices"]) {
      const names = await fsp.readdir(path.join(this.cacheRoot, sub)).catch(() => [] as string[]);
      for (const name of names) {
        if (!keepRuns.has(name)) await fsp.rm(path.join(this.cacheRoot, sub, name), { recursive: true, force: true }).catch(() => {});
      }
    }
    const tmp = path.join(this.cacheRoot, "tmp");
    for (const name of await fsp.readdir(tmp).catch(() => [] as string[])) {
      const file = path.join(tmp, name);
      if (name.startsWith("dub_") && !keepFiles.has(file)) await fsp.rm(file, { force: true }).catch(() => {});
    }
  }

  /**
   * Loads the dubs this worker knew before it started: unfinished ones from their saved state, finished ones
   * from storage. A dub that was still queued (never started) is picked up again where it stood, with its
   * credits (see adoptRestoredHold, chargeResumedJob); one that had started is marked failed. Returns the dubs
   * picked up.
   */
  private async restoreRecentJobs(): Promise<InternalDubJob[]> {
    const now = Date.now();
    const resumable: InternalDubJob[] = [];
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
            if (await this.readyToResume(parsed)) {
              resumable.push(parsed);
            } else {
              parsed.status = "failed";
              parsed.error = "Interrupted by server restart. Please start again.";
              parsed.stageLabel = "Failed";
              parsed.tempSourceAudioPath = null;
              parsed.heldCredits = null;
            }
          }
          this.jobs.set(parsed.id, parsed);
        } catch {
          await fsp.unlink(full).catch(() => {});
        }
      }
    } catch {
      // ignore missing cache dir
    }

    // The runs picked up again: their shared files (worked out again by their first dub) and their place in line.
    const byGroup = new Map<string, InternalDubJob[]>();
    for (const job of resumable) {
      if (job.groupId) byGroup.set(job.groupId, [...(byGroup.get(job.groupId) ?? []), job]);
    }
    for (const [groupId, members] of byGroup) {
      const languages = Array.from(this.jobs.values())
        .filter((j) => j.groupId === groupId)
        .sort((a, b) => (a.groupOrder ?? 0) - (b.groupOrder ?? 0))
        .map((j) => j.input.targetLanguage);
      this.groups.set(groupId, {
        dir: path.join(this.cacheRoot, "groups", groupId),
        remaining: members.length,
        sourcePath: members.find((j) => j.tempSourceAudioPath)?.tempSourceAudioPath ?? null,
        stems: null,
        transcript: null,
        languages: Array.from(new Set(languages)),
        glossary: null,
      });
    }
    resumable.sort((a, b) => a.createdAt - b.createdAt || (a.groupOrder ?? 0) - (b.groupOrder ?? 0));
    for (const job of resumable) this.pendingQueue.push(job.id);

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
        revisionRequests: meta.revisionRequests ?? meta.revision ?? 0,
        sourceDurationSec: typeof meta.sourceDurationSec === "number" ? meta.sourceDurationSec : null,
        usage: meta.usage,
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
    return resumable;
  }

  /**
   * Keeps one voice sample of a queued dub as a file of its run (voices/<run>/, removed with the run's audio:
   * releaseSource) and returns the file's name, which is all the dub's saved state holds of it.
   */
  private async keepSample(job: InternalDubJob, audioBase64: string): Promise<string> {
    const name = `${crypto.createHash("sha256").update(audioBase64).digest("hex").slice(0, 32)}.wav`;
    const dir = this.voiceDirOf(job);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, name), Buffer.from(audioBase64, "base64"), { flag: "wx" }).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    });
    return name;
  }

  /**
   * Saves a dub that is not finished (a finished one lives in storage: its file here goes). Voice audio is never
   * written into it: a dub still queued keeps its voice samples as files of its run and only their names
   * here, with its audio file's place and its credit hold, which is what picking it up after a restart needs;
   * any other dub keeps none of them.
   */
  private async persistPendingJob(job: InternalDubJob): Promise<void> {
    try {
      await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
      const target = path.join(this.cacheRoot, "jobs", `${job.id}.json`);
      if (job.status === "completed") {
        await fsp.unlink(target).catch(() => {});
        return;
      }
      const queued = job.status === "queued" && !job.startedAt && !job.cancelled;
      const sampleOf = async (audioBase64: string | undefined) =>
        queued && audioBase64 ? { sample: await this.keepSample(job, audioBase64) } : {};
      let customVoice: DubCustomVoice | null = null;
      if (job.input.customVoice) {
        const { audioBase64, sample: _old, ...rest } = job.input.customVoice;
        customVoice = { ...rest, audioBase64: "", ...(await sampleOf(audioBase64)) };
      }
      let speakerVoices: SpeakerVoiceInput[] | null = null;
      if (job.input.speakerVoices) {
        speakerVoices = [];
        for (const voice of job.input.speakerVoices) {
          const { audioBase64, sample: _old, ...rest } = voice;
          speakerVoices.push({ ...rest, ...(await sampleOf(audioBase64)) });
        }
      }
      const charge = job.charge;
      const serializable: InternalDubJob = {
        ...job,
        tempSourceAudioPath: queued ? this.savedSourcePath(job.tempSourceAudioPath) : null,
        attachingVideo: false,
        charge: undefined,
        billingHooks: undefined,
        resumed: undefined,
        adopting: undefined,
        heldCredits: queued
          ? charge && charge.state === "held"
            ? { holdId: charge.holdId, amount: charge.amount, reservedAt: charge.reservedAt }
            : (job.heldCredits ?? null)
          : null,
        input: {
          ...job.input,
          customVoice,
          speakerVoices,
        },
      };
      await fsp.writeFile(target, JSON.stringify(serializable), "utf8");
    } catch {
      // non-fatal
    }
  }

  public async enqueueJob(input: CreateDubJobInput, hooks?: DubRunHooks): Promise<DubJobView> {
    const [job] = await this.enqueueJobs(input, [input.targetLanguage], hooks);
    return job;
  }

  /**
   * One dub (one language of a run) has ended, and its own credits are settled at once: kept when it worked,
   * given back when it failed or was deleted before it started. One deleted while it ran is settled by
   * settleStoppedRun (kept: the Terms say a run stopped after it started is not refunded). A JobCharge settles
   * once, so a second call changes nothing.
   */
  private settleDub(job: InternalDubJob, outcome: "done" | "failed" | "stopped" | "never_started"): void {
    const charge = job.charge;
    if (!charge) return;
    if (outcome === "done") void charge.capture();
    else if (outcome === "stopped") settleStoppedRun(charge, { workBegan: Boolean(job.startedAt) });
    else void charge.release(outcome === "never_started" ? "deleted_while_queued" : "failed");
  }

  /**
   * A dub picked up again after a restart, as it starts: its credits are the hold it had before the restart
   * (taken over at start-up, or now if the ledger could not be asked then), else they are reserved anew. When
   * neither works the dub fails with that reason (402, 503) and nothing is charged; a hold that could not be
   * taken over runs out by itself.
   */
  private async chargeResumedJob(job: InternalDubJob): Promise<void> {
    job.resumed = false;
    await job.adopting;
    job.adopting = null;
    let tookOver = Boolean(job.charge);
    if (!job.charge) {
      const held = job.heldCredits ?? null;
      job.heldCredits = null;
      const hooks = job.billingHooks;
      if (!hooks?.onAdopt || !hooks.onRenew) {
        throw new ClientError(503, "BILLING_UNAVAILABLE", "Paid tools are paused for a moment. Please try again soon.");
      }
      let charge = held ? await hooks.onAdopt(held) : null;
      tookOver = Boolean(charge);
      if (!charge) {
        job.holdRenewals = (job.holdRenewals ?? 0) + 1;
        charge =
          (await hooks.onRenew({
            jobId: job.id,
            measuredSec: job.sourceDurationSec ?? job.durationSeconds,
            attempt: job.holdRenewals,
          })) ?? null;
      }
      job.charge = charge;
    }
    console.info(`[dub ${job.id}] picked up after a restart: credits ${tookOver ? "taken over" : "held anew"}`);
  }

  /**
   * A dub picked up after a restart and deleted before it started: the hold it had goes back now, not when it
   * runs out (taken over first when start-up could not).
   */
  private async releaseRestoredHold(job: InternalDubJob): Promise<void> {
    await job.adopting;
    job.adopting = null;
    if (job.charge) {
      await job.charge.release("deleted_while_queued");
      return;
    }
    const held = job.heldCredits ?? null;
    job.heldCredits = null;
    if (!held || !job.billingHooks?.onAdopt) return;
    try {
      const charge = await job.billingHooks.onAdopt(held);
      await charge?.release("deleted_while_queued");
    } catch {
      // Its lease gives it back.
    }
  }

  /**
   * A dub that waited long in the queue gets its credits reserved again before it starts: the ledger ends a
   * hold 24 hours after it was made, and a run that outlived its hold would be delivered free. The old hold is
   * given back first; when the new one can't be had, the dub fails and nothing is charged.
   */
  private async renewHoldIfOld(job: InternalDubJob): Promise<void> {
    const old = job.charge;
    const renew = job.billingHooks?.onRenew;
    if (!old || old.state !== "held" || !renew || Date.now() - old.reservedAt < DUB_HOLD_RENEW_AFTER_MS) return;
    await old.release("renewed");
    job.holdRenewals = (job.holdRenewals ?? 0) + 1;
    job.charge = null;
    try {
      job.charge =
        (await renew({
          jobId: job.id,
          measuredSec: job.sourceDurationSec ?? job.durationSeconds,
          attempt: job.holdRenewals,
        })) ?? null;
    } catch (err) {
      console.warn(`[dub ${job.id}] credits could not be held again: ${err instanceof Error ? err.message : String(err)}`);
      throw new ClientError(
        409,
        "HOLD_RENEW_FAILED",
        "This dub waited too long to start and its credits could not be set aside again. Nothing was charged. Start it again.",
      );
    }
    console.info(`[dub ${job.id}] credits held again after ${Math.round((Date.now() - old.reservedAt) / 60_000)} min in the queue`);
  }

  /**
   * Dubs one upload into one or several languages. This is the one place dubs are created: everything is
   * checked first (languages, voice samples, script, the owner's other dubs, the queue) and the audio's length
   * is measured here, on the server. The client's own `durationSeconds` is never trusted for work or billing.
   * The audio is stored once; the dubs run one after another, and every dub after the first reuses the first
   * one's voice separation and transcript. Throws ClientError when the dub can't be taken.
   */
  public async enqueueJobs(
    input: CreateDubJobInput,
    targetLanguages: DubTargetLanguageCode[],
    hooks?: DubRunHooks,
  ): Promise<DubJobView[]> {
    await this.ensureInitialized();
    const ownerId = input.ownerId;
    // Copying a voice needs the person's word that they may: before anything is written, held or called.
    if (copiesVoice(input) && !isConsentTime(input.voiceConsentAt)) throw voiceConsentRequired();
    const languages = checkLanguages(targetLanguages.length > 0 ? targetLanguages : [input.targetLanguage]);
    if (!DUB_SOURCE_LANGUAGES.some((l) => l.code === input.sourceLanguage)) {
      throw badRequest("The spoken language can't be dubbed from.", "BAD_LANGUAGE");
    }
    this.checkCapacity(ownerId, languages.length);
    if (this.admitting.has(ownerId)) {
      throw rateLimited("Your last dub is still being checked. Wait a moment, then try again.", 10, "DUB_BUSY");
    }
    this.admitting.add(ownerId);
    /** What was written to disk for this dub, removed again if the dub is refused. */
    let written: string | null = null;
    /** Each language's credits, given back if the dub is refused after they were reserved. */
    let charges: Array<JobCharge | null> = [];
    let queued = false;
    try {
      const voices = await checkVoices(input);
      const randomId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      const groupId = languages.length > 1 ? `grp_${randomId()}` : null;
      const ids = languages.map(() => `dub_${randomId()}`);
      const groupDir = groupId ? path.join(this.cacheRoot, "groups", groupId) : null;

      let sourcePath: string | null = null;
      let sourceExt = input.sourceAudioExt;
      let measuredSec: number;
      const audio = input.sourceAudioBuffer;
      if (audio && audio.length > 0) {
        if (audio.length > MAX_DUB_SOURCE_BYTES) throw tooLarge("The audio can be up to 160 MB.");
        // The extension comes from the bytes, never from the upload's name.
        sourceExt = sniffMediaExtension(audio);
        const dir = groupDir ?? path.join(this.cacheRoot, "tmp");
        await fsp.mkdir(dir, { recursive: true });
        sourcePath = path.join(dir, groupDir ? `source.${sourceExt}` : `${ids[0]}.${sourceExt}`);
        written = groupDir ?? sourcePath;
        await fsp.writeFile(sourcePath, audio);
        measuredSec = await measureSourceAudio(sourcePath, ownerId);
      } else {
        measuredSec = this.measuredLengthOf(input.sourceJobId, ownerId);
      }
      const segments = checkSegments(input.segments, measuredSec);
      if (segments.length === 0 && !sourcePath) {
        throw badRequest("Add the video's audio or its script to dub it.", "NO_SOURCE");
      }

      this.checkCapacity(ownerId, languages.length);
      // The run's credits are reserved here, one hold per language: everything is checked and measured,
      // nothing is queued yet.
      const runId = groupId ?? ids[0];
      const reserved = (await hooks?.onMeasured?.(measuredSec, languages.length, { runId, jobIds: ids })) ?? null;
      charges = Array.isArray(reserved) ? reserved : [];
      // Checked again with nothing awaited from here until the dubs are queued, so two uploads sent at
      // once can't both get through.
      this.checkCapacity(ownerId, languages.length);
      const clientSec = Number(input.durationSeconds);
      if (Number.isFinite(clientSec) && Math.abs(clientSec - measuredSec) > 5) {
        console.info(`[dub] ${ownerId}: page said ${clientSec.toFixed(1)} s, audio measured ${measuredSec.toFixed(1)} s`);
      }
      const checked: CreateDubJobInput = {
        ...input,
        ...voices,
        sourceVideoName: String(input.sourceVideoName || "media").slice(0, 120),
        durationSeconds: measuredSec,
        segments,
        sourceAudioExt: sourceExt,
        sourceAudioBuffer: null,
      };

      if (groupId && groupDir) {
        if (!written) {
          await fsp.mkdir(groupDir, { recursive: true });
          written = groupDir;
        }
        this.checkCapacity(ownerId, languages.length);
        this.groups.set(groupId, {
          dir: groupDir,
          remaining: languages.length,
          sourcePath,
          stems: null,
          transcript: null,
          languages,
          glossary: null,
        });
      }

      const created: InternalDubJob[] = [];
      languages.forEach((language, order) => {
        // A script translated in the page is in one language only: the other dubs translate it themselves.
        const segs = language === input.targetLanguage ? segments : segments.map((s) => ({ ...s, translatedText: "" }));
        const job = this.buildJob(
          ids[order],
          { ...checked, targetLanguage: language, segments: segs },
          sourcePath,
          groupId,
          order,
          measuredSec,
        );
        job.charge = charges[order] ?? null;
        job.billingHooks = hooks ?? null;
        this.jobs.set(job.id, job);
        this.pendingQueue.push(job.id);
        created.push(job);
      });
      queued = true;
      written = null;
      this.refreshQueueLabels();
      for (const job of created) await this.persistPendingJob(job);
      this.pumpQueue();
      return created.map((job) => this.toSnapshot(job));
    } catch (err) {
      if (written) await fsp.rm(written, { recursive: true, force: true }).catch(() => {});
      // Refused after its credits were reserved: they go back.
      if (!queued) for (const charge of charges) void charge?.release("not_queued");
      throw err;
    } finally {
      this.admitting.delete(ownerId);
    }
  }

  /**
   * One dub (with all its languages) running or waiting per owner, and at most MAX_DUB_QUEUED_JOBS dubs
   * waiting across everyone. Throws ClientError 429 otherwise.
   */
  private checkCapacity(ownerId: string, newJobs: number): void {
    const ownRuns = new Set<string>();
    for (const job of this.jobs.values()) {
      if (job.ownerId !== ownerId || job.cancelled || job.status === "completed" || job.status === "failed") continue;
      ownRuns.add(job.groupId || job.id);
    }
    if (ownRuns.size >= MAX_DUB_ACTIVE_RUNS_PER_OWNER) {
      throw rateLimited("Your other dub is still running. Start this one when it's done.", 60, "DUB_BUSY");
    }
    const waiting = this.pendingQueue.filter((id) => this.jobs.get(id)?.status === "queued").length;
    if (waiting + newJobs > MAX_DUB_QUEUED_JOBS) {
      throw rateLimited("Dubbing is very busy right now. Try again in a few minutes.", 300, "DUB_QUEUE_FULL");
    }
  }

  /** A dub sent without audio borrows the measured length of an earlier dub of the same owner, or is refused. */
  private measuredLengthOf(sourceJobId: string | null | undefined, ownerId: string): number {
    const ref = typeof sourceJobId === "string" ? this.jobs.get(sourceJobId) : undefined;
    const sec = ref && ref.ownerId === ownerId ? (ref.sourceDurationSec ?? ref.durationSeconds) : 0;
    if (!(typeof sec === "number" && sec > 0)) {
      throw badRequest("Add the video's audio to dub it.", "SOURCE_REQUIRED");
    }
    return Math.min(MAX_DUB_DURATION_SEC, sec);
  }

  private buildJob(
    id: string,
    input: CreateDubJobInput,
    tempSourceAudioPath: string | null,
    groupId: string | null,
    groupOrder: number,
    measuredSec: number,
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
      durationSeconds: measuredSec,
      sourceDurationSec: measuredSec,
      startedAt: null,
      revisionRequests: 0,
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
      // The stored voice samples of a queued dub go with its audio.
      await fsp.rm(this.voiceDirOf(job), { recursive: true, force: true }).catch(() => {});
      return;
    }
    if (job.sourceReleased) return;
    job.sourceReleased = true;
    job.tempSourceAudioPath = null;
    group.remaining -= 1;
    if (group.remaining <= 0) {
      this.groups.delete(job.groupId!);
      await fsp.rm(group.dir, { recursive: true, force: true }).catch(() => {});
      await fsp.rm(this.voiceDirOf(job), { recursive: true, force: true }).catch(() => {});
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
    // From here on the dub has started: deleting it no longer means it cost nothing.
    job.startedAt = Date.now();
    const controller = new AbortController();
    this.cancels.set(job.id, controller);
    const signal = controller.signal;
    const usage = (job.usage ??= emptyUsage());
    /** Every LLM call of this dub: stopped with the dub, token counts kept for billing. */
    const llm: DubLlmContext = { signal, logTag: `dub ${job.id}`, onUsage: (u) => countLlmUsage(usage, u) };
    /** Voices lines on the AudioEngine: stopped with the dub, characters counted for billing. */
    const voice = (opts: Parameters<typeof synthesizeWithIndexTtsPool>[0]) => {
      countTtsUsage(usage, opts.tasks);
      return synthesizeWithIndexTtsPool({ ...opts, signal });
    };
    /** A step that may fail without failing the dub still stops it when the owner stopped it. */
    const unlessCancelled = (err: unknown): null => {
      if (isDubCancelled(err)) throw err;
      return null;
    };
    /** The dub's audio is being (or was) stored: removed again if the dub does not complete. */
    let saving = false;

    try {
      // Saved as started (with nothing of its audio or voices kept): a restart from here marks it failed
      // instead of picking it up again.
      await this.persistPendingJob(job);
      // Picked up again after a restart: its credits are the hold it had, or held anew.
      if (job.resumed) await this.chargeResumedJob(job);
      // Waited long enough in the queue for its hold to grow old: its credits are reserved again first.
      await this.renewHoldIfOld(job);
      let workingSegments = job.input.segments.map((s) => ({ ...s }));
      /** Stops here when the owner cancelled. */
      const stillWanted = () => {
        if (job.cancelled || signal.aborted) throw new DubCancelledError();
      };
      let customVoiceToUse = job.input.customVoice ? { ...job.input.customVoice } : null;
      const cast = job.input.speakerVoices && job.input.speakerVoices.length > 0 ? job.input.speakerVoices : null;
      // Without consent to copy voices (lib/security/voice-consent.ts) nobody is cloned, not even a speaker the
      // cast leaves out: studio voices stand in.
      const mayCopyVoices = isConsentTime(job.input.voiceConsentAt);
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
        const build = (shared: boolean) =>
          buildDubGlossary({
            sourceTexts,
            sourceLanguage,
            targetLanguages: group?.languages ?? [job.input.targetLanguage],
            // A run's glossary serves all its languages, so stopping this one dub must not stop it.
            llm: shared ? { ...llm, signal: null } : llm,
          });
        let run: DubRunGlossary | null;
        if (group) {
          group.glossary ??= build(true);
          run = await group.glossary;
        } else {
          run = await build(false);
        }
        stillWanted();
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
        // Never longer than the length it was priced on (header and decoded samples, measured when the dub
        // was taken), plus a second for resampling; only at the 2-hour cap the usual 5 s of slack.
        const billedSec = Math.min(MAX_DUB_DURATION_SEC, job.sourceDurationSec ?? MAX_DUB_DURATION_SEC);
        preparedAudio = await prepareAudioForDeepgramAndVad(rawBuf, job.input.sourceAudioMimeType, job.input.sourceAudioExt, {
          maxDurationSec: billedSec >= MAX_DUB_DURATION_SEC ? MAX_DUB_DURATION_SEC + 5 : billedSec + 1,
        });
        stillWanted();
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
              signal,
            },
          ).finally(stopSeparating);
          if (!sep.separated && sep.error) console.warn(`[dub ${job.id}] separation fell back: ${sep.error.slice(0, 200)}`);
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
          throw badRequest("Add the video's audio or its script to dub it.", "NO_SOURCE");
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
            signal,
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
          throw badRequest("No clear speech was found in this audio.", "NO_SPEECH");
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
            const vadRef = mayCopyVoices ? (multi.bySpeaker.get(dominantSpeakerId) ?? null) : null;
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
            const vadRef = mayCopyVoices
              ? extractVad20sCloneReference({
                  wavBuffer: cleanVocalsWav24k || preparedAudio.wav24kBuffer,
                  words: dg.words,
                  targetDurationSec: 20,
                })
              : null;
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
            signal,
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
          llm,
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
              signal,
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
            llm,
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
            llm,
          });
          const byId = new Map(repaired.segments.map((s) => [s.id, s]));
          workingSegments = workingSegments.map((s) => {
            const fixed = byId.get(s.id);
            return fixed && fixed.translatedText.trim() ? { ...s, translatedText: fixed.translatedText } : s;
          });
        } catch (err) {
          unlessCancelled(err);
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
          llm,
        }).catch(unlessCancelled);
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
        throw badRequest("No spoken lines were found to dub.", "NO_SPEECH");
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
      const useCustom = mayCopyVoices && (job.input.voiceMode === "clone" || Boolean(customVoiceToUse?.audioBase64));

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
        throw badRequest(
          "No clean voice reference could be extracted. Upload a custom voice sample or switch to a Studio preset voice.",
          "NO_VOICE_SAMPLE",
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
            } else if (mayCopyVoices) {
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
            throw badRequest(
              "No voice could be prepared for the speakers. Pick a studio voice, or upload a voice sample.",
              "NO_VOICE",
            );
          }
        } else if (
          mayCopyVoices &&
          job.input.voiceMode === "clone" &&
          !job.input.customVoice?.audioBase64 &&
          multiSpeakerRefs &&
          multiSpeakerRefs.size > 0
        ) {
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
            throw badRequest("This studio voice isn't available right now. Pick another voice.", "VOICE_UNAVAILABLE");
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

        const poolRes = await voice({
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
          stillWanted();
          if (reroll.length > 0) {
            job.stageLabel = `Re-voicing ${reroll.length} take(s) that came out off-pace...`;
            const again = await voice({
              tasks: reroll.map((k) => tasks[k]),
              lang: job.input.targetLanguage,
              speakersToRegister,
            }).catch(unlessCancelled);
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
              llm,
            }).catch(unlessCancelled);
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
              const again = await voice({
                tasks: retasks,
                lang: job.input.targetLanguage,
                speakersToRegister,
              }).catch(unlessCancelled);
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
          stillWanted();
          job.stageLabel = "Listening back to every take...";
          const spoken = (k: number) => groupTexts[k] || tasks[k].text;
          const first = await listenBackToTakes({
            wavs: poolRes.wavs,
            texts: voiceGroups.map((_, k) => spoken(k)),
            language: job.input.targetLanguage,
            signal,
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
              const again = await voice({
                tasks: bad.map(({ k }) => tasks[k]),
                lang: job.input.targetLanguage,
                speakersToRegister,
              }).catch(unlessCancelled);
              const second = again
                ? await listenBackToTakes({
                    wavs: again.wavs,
                    texts: bad.map(({ k }) => spoken(k)),
                    language: job.input.targetLanguage,
                    signal,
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
      // Not served until the dub is done and charged: a delete or a failure from here on leaves nothing to fetch.
      this.store.withhold([job.id]);
      saving = true;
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
          startedAt: job.startedAt ?? job.createdAt,
          groupId: job.groupId ?? null,
          groupOrder: job.groupOrder ?? 0,
          editable: Boolean(job.editable),
          revision: 0,
          revisionRequests: 0,
          sourceDurationSec: job.sourceDurationSec ?? null,
          usage,
          ...(mayCopyVoices && copiesVoice(job.input) ? { voiceConsentAt: job.input.voiceConsentAt as string } : {}),
        },
      });
      if (job.cancelled) {
        // Deleted while it was being saved: nothing of it is kept.
        await this.store.deleteGeneration(job.id, job.ownerId).catch(() => {});
        await deleteDubEditKit(this.cacheRoot, job.id).catch(() => {});
        throw new DubCancelledError();
      }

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
      // Served from now on, and kept across a restart from here (the stored record is no longer pending)...
      await this.store.reveal([job.id]);
      // ...then this language's credits are kept (the run's other languages settle on their own).
      this.settleDub(job, "done");
      await this.persistPendingJob(job);
    } catch (err) {
      const cancelled = Boolean(job.cancelled) || isDubCancelled(err);
      job.status = "failed";
      // The owner sees a plain line; what really went wrong (paths, upstream replies) goes to the log only.
      job.error = cancelled ? "Cancelled." : publicDubError(err, "Dubbing failed. Please try again.");
      job.stageLabel = "Failed";
      job.completedAt = Date.now();
      if (!cancelled) {
        console.error(`[dub ${job.id}] failed:`, err instanceof Error ? err.stack || err.message : String(err));
      }
      // Deleted while it ran: kept (it had started); failed: this language's credits go back.
      this.settleDub(job, cancelled ? "stopped" : "failed");
      if (saving && !cancelled) await this.store.deleteGeneration(job.id, job.ownerId).catch(() => {});
      // A cancelled job was already removed: nothing of it is kept.
      if (!job.cancelled) await this.persistPendingJob(job);
    } finally {
      if (this.cancels.get(job.id) === controller) this.cancels.delete(job.id);
      this.logUsage(job, "dub", usage);
      await this.releaseSource(job);
    }
  }

  /** One log line per finished dub or line edit with what it used. Billing and disputes read these. */
  private logUsage(job: InternalDubJob, kind: "dub" | "edit", u: DubUsage): void {
    console.info(
      `[dub-usage] ${kind} job=${job.id} owner=${job.ownerId} lang=${job.input.targetLanguage} ` +
        `status=${kind === "dub" ? job.status : job.lastEditError ? "failed" : "completed"} ` +
        `started=${job.startedAt ? "yes" : "no"} sourceSec=${(job.sourceDurationSec ?? 0).toFixed(1)} ` +
        `llmCalls=${u.llmCalls} promptTokens=${u.llmPromptTokens} completionTokens=${u.llmCompletionTokens}` +
        `${u.llmCostUsd > 0 ? ` llmCostUsd=${u.llmCostUsd.toFixed(6)}` : ""} ttsChars=${u.ttsChars} ttsTakes=${u.ttsTakes}`,
    );
  }

  /**
   * Changes the words of some lines of a finished dub and voices just those lines again, in the same
   * voice (and, for a speaker cloned from the file, with that line's own original delivery). Each new
   * line goes where the old one played; the rest of the dub stays exactly as it was. Runs in the
   * background: the dub stays playable and its `editing` flag is set until the new audio is saved.
   */
  public async reviseLines(
    options: {
      jobId: string;
      ownerId: string;
      edits: Array<{ id: string; translatedText: string }>;
    },
    hooks?: DubRevoiceHooks,
  ): Promise<{ job: DubJobView; credits?: JobCredits } | { error: string; status: number }> {
    await this.ensureInitialized();
    const job = this.jobs.get(options.jobId);
    if (!job || job.ownerId !== options.ownerId) throw notFound("Dubbing job not found.");
    if (job.status !== "completed") throw conflict("This dub is not finished yet.", "NOT_READY");
    if (!job.editable) throw conflict("This dub cannot be edited line by line. Dub it again to edit it.", "NOT_EDITABLE");
    if (job.editing) throw conflict("Lines of this dub are already being voiced.", "IN_PROGRESS");
    const raw = Array.isArray(options.edits) ? options.edits : [];
    if (raw.length > MAX_DUB_LINE_EDITS) {
      throw badRequest(`Change up to ${MAX_DUB_LINE_EDITS} lines at a time.`, "TOO_MANY_EDITS");
    }
    const requests = job.revisionRequests ?? job.revision ?? 0;
    if (requests >= MAX_DUB_REVISIONS_PER_JOB) {
      throw new ClientError(
        429,
        "EDIT_LIMIT",
        `A dub can be edited up to ${MAX_DUB_REVISIONS_PER_JOB} times. Dub it again to keep editing.`,
      );
    }

    const byId = new Map(job.alignedSegments.map((seg) => [seg.id, seg]));
    const edits = raw
      .filter((e) => e && typeof e.id === "string" && typeof e.translatedText === "string")
      .map((e) => ({
        id: e.id,
        text: e.translatedText.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 600),
      }))
      .filter((e) => byId.has(e.id) && e.text && e.text !== byId.get(e.id)!.translatedText.trim());
    if (edits.length === 0) throw badRequest("No line was changed.", "NO_CHANGE");

    // Claimed before anything is awaited, so two requests at once can't both re-voice this dub.
    job.editing = true;
    let charge: JobCharge | null = null;
    let revisionIndex: number;
    try {
      // How many re-voices this dub has had, from the state kept with its edit files (so a restart can't
      // reset it); without that state the free ones count as used.
      const state = await loadDubEditState(this.cacheRoot, job.id);
      revisionIndex = state ? Math.max(state.revoices, job.revision ?? 0) : UNKNOWN_REVISION_INDEX;
      const opId = crypto.randomBytes(4).toString("hex");
      // Priced by the new text it voices (every changed line, each at most 600 characters).
      const characters = edits.reduce((n, e) => n + e.text.length, 0);
      charge = (await hooks?.onRevoice?.({ jobId: job.id, revisionIndex, characters, opId })) ?? null;
      if (this.jobs.get(job.id) !== job) throw notFound("Dubbing job not found.");
    } catch (err) {
      job.editing = false;
      void charge?.release("not_started");
      throw err;
    }

    // Counted when asked, so edits that fail still count toward the limit.
    job.revisionRequests = requests + 1;
    const readyLabel = job.stageLabel;
    job.lastEditError = null;
    job.stageLabel = `Voicing ${edits.length} changed line${edits.length > 1 ? "s" : ""}...`;
    void this.runLineRevision(job, edits, readyLabel, { charge, revisionIndex }).catch(() => {});
    return { job: this.toSnapshot(job), ...(charge ? { credits: charge.credits() } : {}) };
  }

  private async runLineRevision(
    job: InternalDubJob,
    edits: Array<{ id: string; text: string }>,
    readyLabel: string,
    billing: { charge: JobCharge | null; revisionIndex: number },
  ): Promise<void> {
    const usage = emptyUsage();
    // Deleting the dub stops the edit too, so a deleted dub is never saved again.
    const controller = new AbortController();
    this.cancels.set(job.id, controller);
    const signal = controller.signal;
    const voice = (opts: Parameters<typeof synthesizeWithIndexTtsPool>[0]) => {
      countTtsUsage(usage, opts.tasks);
      return synthesizeWithIndexTtsPool({ ...opts, signal });
    };
    try {
      const files = await loadDubEditKit(this.cacheRoot, job.id);
      if (!files) throw conflict("The files for editing this dub are gone. Dub it again to edit it.", "EDIT_FILES_GONE");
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

      const voiced = await voice({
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
        const more = await voice({
          tasks: again.map((k) => tasks[k]),
          lang: kit.language,
          speakersToRegister,
        }).catch((err) => {
          if (isDubCancelled(err)) throw err;
          return null;
        });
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

      if (signal.aborted || this.jobs.get(job.id) !== job) throw new DubCancelledError();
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
          revisionRequests: job.revisionRequests ?? revision,
        },
      });
      if (signal.aborted || this.jobs.get(job.id) !== job) {
        // Deleted while it was being saved (removeJob withheld it at once): remove what was just written.
        await this.store.deleteGeneration(job.id, job.ownerId).catch(() => {});
        await deleteDubEditKit(this.cacheRoot, job.id).catch(() => {});
        throw new DubCancelledError();
      }
      // The new audio is stored and served from here on, so the re-voice is delivered and charged whatever
      // happens next. Without its speech track a later edit would build on the old one: such a dub stops
      // being editable instead.
      try {
        await saveDubEditSpeech(this.cacheRoot, job.id, speechWav);
      } catch (err) {
        console.warn(`[dub ${job.id}] edit speech not saved, line editing ends for this dub: ${err instanceof Error ? err.message : err}`);
        job.editable = false;
        await deleteDubEditKit(this.cacheRoot, job.id).catch(() => {});
      }
      if (this.jobs.get(job.id) !== job) {
        // Deleted meanwhile: its edit files go too (the stored audio was removed by the delete).
        await deleteDubEditKit(this.cacheRoot, job.id).catch(() => {});
        throw new DubCancelledError();
      }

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
      // The re-voice worked: it counts toward the dub's free ones (kept with its edit files) and is charged.
      // A dub without that state stays without it, so its re-voices keep being charged.
      if (billing.revisionIndex !== UNKNOWN_REVISION_INDEX) {
        const revoices = Math.max(billing.revisionIndex + 1, revision);
        await saveDubEditState(this.cacheRoot, job.id, { version: 1, revoices }).catch((err) => {
          console.warn(`[dub ${job.id}] edit state not saved: ${err instanceof Error ? err.message : err}`);
        });
      }
      void billing.charge?.capture();
    } catch (err) {
      job.lastEditError = isDubCancelled(err)
        ? "Cancelled."
        : publicDubError(err, "Could not voice the changed lines. Try again.");
      job.stageLabel = readyLabel;
      console.warn(
        `[dub ${job.id}] line edit failed: ${err instanceof Error ? err.stack || err.message : String(err)}`,
      );
      // Stopped by deleting the dub while the voice server worked on it: kept (the Terms). Failed: given back.
      if (isDubCancelled(err)) settleStoppedRun(billing.charge, { workBegan: true });
      else void billing.charge?.release("failed");
    } finally {
      job.editing = false;
      if (this.cancels.get(job.id) === controller) this.cancels.delete(job.id);
      this.logUsage(job, "edit", usage);
      await this.persistPendingJob(job).catch(() => {});
    }
  }

  /**
   * Keeps the browser-made video of a finished dub: only for the owner's completed dub, and only once.
   * The file must really be an MP4/MOV or WebM video (probed); its type and name are set here, not by the
   * client. Returns null when the dub is not the owner's; throws ClientError otherwise.
   */
  public async attachMuxedVideo(options: {
    jobId: string;
    ownerId: string;
    videoBuffer: Buffer;
    fileName: string;
    mimeType: string;
  }): Promise<DubJobView | null> {
    await this.ensureInitialized();
    const job = this.jobs.get(options.jobId);
    if (!job || job.ownerId !== options.ownerId) return null;
    if (job.status !== "completed") throw conflict("This dub isn't finished yet.", "NOT_READY");
    if (job.videoGenId) throw conflict("This dub already has a saved video.", "ALREADY_SAVED");
    if (job.attachingVideo) throw conflict("This video is already being saved.", "IN_PROGRESS");
    if (!options.videoBuffer || options.videoBuffer.length === 0) throw badRequest("Missing video file payload.");
    if (options.videoBuffer.length > MAX_DUB_VIDEO_BYTES) throw tooLarge("Videos can be up to 45 MB.");

    job.attachingVideo = true;
    try {
      const probe = await probeMediaBuffer(options.videoBuffer, {
        kinds: ["video"],
        maxDurationSec: MAX_DUB_DURATION_SEC + 60,
        maxPixels: MAX_DUB_VIDEO_PIXELS,
        nameHint: "dub-video",
      });
      let mimeType: string;
      let ext: string;
      if (probe.demuxer === "mov") {
        const quicktime = options.mimeType === "video/quicktime";
        mimeType = quicktime ? "video/quicktime" : "video/mp4";
        ext = quicktime ? "mov" : "mp4";
      } else if (probe.demuxer === "matroska") {
        mimeType = "video/webm";
        ext = "webm";
      } else {
        throw unsupportedMedia("Save the video as MP4 or WebM.");
      }
      const stem =
        String(options.fileName || "")
          .replace(/\.[^/.]+$/, "")
          .replace(/[^a-z0-9-_ ]+/gi, "-")
          .trim()
          .slice(0, 80) || `dubbed-${job.id}`;

      const videoGenId = `${job.id}_mp4`;
      const stored = await this.store.saveArtifact({
        id: videoGenId,
        toolSlug: `${DUB_TOOL_SLUG}-video`,
        ownerId: options.ownerId,
        fileName: `${stem}.${ext}`,
        mimeType,
        buffer: options.videoBuffer,
        createdAt: job.createdAt,
        completedAt: Date.now(),
        durationSeconds: probe.durationSec,
        meta: { parentDubJobId: job.id },
      });
      if (this.jobs.get(job.id) !== job) {
        // The dub was deleted while its video was being saved: the video goes too.
        await this.store.deleteGeneration(stored.record.id, options.ownerId).catch(() => {});
        return null;
      }

      job.videoGenId = stored.record.id;
      return this.toSnapshot(job);
    } finally {
      job.attachingVideo = false;
    }
  }

  public async listJobsAsync(ownerId: string): Promise<DubJobView[]> {
    await this.ensureInitialized();
    const now = Date.now();
    return Array.from(this.jobs.values())
      .filter((j) => j.ownerId === ownerId && j.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 30)
      .map((j) => this.toSnapshot(j));
  }

  public async getJobAsync(id: string, ownerId: string): Promise<DubJobView | null> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId || job.expiresAt <= Date.now()) return null;
    return this.toSnapshot(job);
  }

  public async deleteJob(id: string, ownerId: string): Promise<boolean> {
    return (await this.removeJob(id, ownerId)).deleted;
  }

  /**
   * Deletes a dub, stopping it first if it runs, and says what that means for credits: only a dub that
   * never started (`neverStarted`) gets them back; one stopped after it started keeps them (the Terms).
   * `billableSeconds` is its measured length. Its files stop being served at once (withheld before anything
   * is awaited), so a dub deleted while it saves, or while a line re-voice saves, leaves nothing to fetch.
   */
  public async removeJob(
    id: string,
    ownerId: string,
  ): Promise<{ deleted: boolean; neverStarted: boolean; billableSeconds: number; status: DubJobStatus | null }> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId) return { deleted: false, neverStarted: false, billableSeconds: 0, status: null };
    this.store.withhold([id, job.videoGenId, `${id}_mp4`]);
    const statusBefore = job.status;
    const qIdx = this.pendingQueue.indexOf(id);
    if (qIdx !== -1) this.pendingQueue.splice(qIdx, 1);
    const neverStarted = !job.startedAt && job.status === "queued";
    // Still running: it stops now (its requests in flight are aborted) instead of finishing for nobody.
    if (job.status !== "completed" && job.status !== "failed") job.cancelled = true;
    // One that never started ends here, so its credits go back now (a running one is settled when it stops).
    if (neverStarted) this.settleDub(job, "never_started");
    // Picked up after a restart and not started: the hold it had before the restart goes back too.
    if (neverStarted && job.resumed) void this.releaseRestoredHold(job);
    this.cancels.get(id)?.abort();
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
    const billableSeconds = job.sourceDurationSec ?? 0;
    console.info(
      `[dub ${id}] deleted by its owner (was ${statusBefore}, ${neverStarted ? "never started" : "started"}, ` +
        `${billableSeconds.toFixed(1)} s measured)`,
    );
    return { deleted: true, neverStarted, billableSeconds, status: statusBefore };
  }

  private toSnapshot(job: InternalDubJob): DubJobView {
    const now = Date.now();
    const bootElapsedMs =
      job.status === "waiting_for_server" && job.bootStartedAt
        ? Math.max(0, now - job.bootStartedAt)
        : 0;
    const elapsedMs = Math.max(0, (job.completedAt ?? now) - job.createdAt);

    return {
      ...(job.charge ? { credits: job.charge.credits() } : {}),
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
      ...(typeof job.sourceDurationSec === "number" ? { billableSeconds: Math.round(job.sourceDurationSec * 100) / 100 } : {}),
      started: Boolean(job.startedAt) || job.status === "completed",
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
