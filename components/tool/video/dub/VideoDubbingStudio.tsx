"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Captions,
  Check,
  Download,
  FileAudio,
  Film,
  Languages,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { HISTORY_CARDS, SOUND_CARD, SOUND_COLUMN, VoiceFace } from "@/components/tool/audio/SoundStage";
import { formatBytes, formatTime } from "@/components/tool/audio/format";
import { computePeaks } from "@/components/tool/audio/useAudioFile";
import type { SavedCustomVoice } from "@/components/tool/audio/tts/model";
import { CUE_PILL } from "@/components/tool/audio/tts/TtsControls";
import { loadSavedClonedVoices } from "@/components/tool/audio/tts/voice-clone-utils";
import { GenerationExpiryBadge } from "@/components/tool/GenerationRetentionBadge";
import {
  ActionRow,
  DownloadAction,
  FileRow,
  Note,
  PrimaryAction,
  STUDIO_GRID,
  SecondaryAction,
  StudioFrame,
  StudioStage,
  ToolIcon,
  ToolTabs,
  ToolText,
} from "@/components/tool/kit";
import { Dropzone } from "@/components/tool/kit/Dropzone";
import {
  HistoryButton,
  HistoryEmpty,
  HistoryList,
  HistoryRow,
  HistorySection,
  HistorySkeleton,
  HistoryThumb,
} from "@/components/tool/kit/History";
import { CreditGate } from "@/components/tool/paid/CreditGate";
import { AiLabel } from "@/components/tool/paid/AiLabel";
import { VoiceConsent, consentFor } from "@/components/tool/paid/VoiceConsent";
import { useCredits } from "@/components/billing/CreditsProvider";
import {
  CreditShortNotice,
  FREE_FOR_NOW,
  PaidText,
  RunCost,
  ceilingFor,
  creditWord,
  priceAskFor,
  useCreditsBack,
  useRefreshWhenJobsEnd,
  useRunCredits,
  type PriceAsk,
} from "@/components/billing/RunCredits";
import { durationText } from "@/components/billing/format";
import { minutesDetail } from "@/components/billing/rules";
import { dubCost, dubScriptCost } from "@/lib/billing/prices";
import { CREDITS_LIVE } from "@/lib/site/business";
import { useFileIntake } from "@/components/tool/studio/useFileIntake";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { VideoDeck } from "@/components/tool/viewer/VideoDeck";
import type { GenerationStorageStats } from "@/lib/storage/generation-store";
import {
  DEFAULT_DUB_SETTINGS,
  DUB_EXPRESSION_TAGS,
  DUB_TARGET_LANGUAGES,
  MAX_DUB_DURATION_SEC,
  buildDualSrtFromSegments,
  buildSrtFromSegments,
  getDubLanguageLabel,
  parseSubtitleText,
  stripDramaTagsForSubtitles,
  type DubJobSnapshot,
  type DubSegment,
  type DubSettings,
  type VadReferenceInfo,
} from "@/lib/video/dub-types";
import { BindVideoModal } from "./BindVideoModal";
import { DubLineEditor } from "./DubLineEditor";
import { DubControls } from "./DubControls";
import { DubLanguageGroupRow, LineEditState, downloadDubsZip, isDubRunning, sortGroup } from "./DubLanguageGroup";
import { translateCost as scriptTranslateCost, withCoveredLines, type CoveredLines } from "./script-cover";
import {
  castCopiesVoice,
  castToSpeakerVoices,
  castVoiceKey,
  newCastEntry,
  type CastEntry,
  type ScriptSpeaker,
} from "./DubCast";
import {
  buildVad20sReferenceFromBuffer,
  detectMediaKind,
  extractAndNormalizeAudioForServer,
  normalizeCustomCloneAudioFile,
  probeMediaFile,
  vadServerRefToExtracted,
  type ExtractedSpeakerRef,
  type NormalizedBrowserAudio,
} from "./video-audio-utils";
import { apiFetch, newIdempotencyKey } from "@/lib/worker/client";
import {
  VOICE_CONSENT_MESSAGE,
  creditShortfall,
  errorText,
  isAbort,
  isAuthRequired,
  readWorkerJson,
  type CreditShortfall,
} from "@/lib/worker/errors";
import { dubJobRequest, dubTranscribeRequest, dubTranslateRequest } from "@/lib/worker/paid-requests";

/**
 * Where a script step stopped because the server priced a part above what the page showed (409): the parts
 * already done (paid and kept), and the part to send again once the person says yes to its price.
 */
type TranscribeResume = {
  clickKey: string;
  fromTrip: number;
  /** The ceiling for the part at `fromTrip`. */
  ceiling: number;
  merged: DubSegment[];
  detectedLang?: string;
  speakerRef: ExtractedSpeakerRef | null;
};

const ACTIVE_DUB_STATUSES = new Set([
  "queued",
  "separating",
  "waiting_for_server",
  "transcribing",
  "translating",
  "synthesizing",
  "mixing",
]);

type LoadedMedia = {
  file: File;
  kind: "video" | "audio";
  url: string;
  name: string;
  size: number;
  duration: number;
  width: number;
  height: number;
};

type OverlayCaptionMode = "translated" | "original" | "dual" | "off";


/** Plain-language job state. The server's own stage text stays in the tooltip. */
function dubStatusLabel(job: DubJobSnapshot): string {
  switch (job.status) {
    case "queued":
      return /waiting in line/i.test(job.stageLabel || "") ? job.stageLabel.replace(/\.+$/, "") : "Starting";
    case "separating": {
      const part = /\((\d+)\/(\d+)\)/.exec(job.stageLabel || "");
      return part && Number(part[2]) > 1
        ? `Separating voice and music · part ${part[1]} of ${part[2]}`
        : "Separating voice and music";
    }
    case "waiting_for_server":
      return "Starting the voice server";
    case "transcribing": {
      const part = /Trip (\d+)\/(\d+)/i.exec(job.stageLabel || "");
      return part && Number(part[2]) > 1 ? `Transcribing · part ${part[1]} of ${part[2]}` : "Transcribing";
    }
    case "translating":
      return "Translating";
    case "synthesizing":
      return job.segmentsTotal > 0 ? `Dubbing ${job.segmentsDone}/${job.segmentsTotal}` : "Dubbing";
    case "mixing":
      return "Mixing and saving";
    case "completed":
      return "Ready";
    case "failed":
      return "Failed";
  }
}

/** Long files are processed in parts; surface only that from the in-browser stage text. */
function plainStageDetail(label: string): string {
  const part = /Trip (\d+)\/(\d+)/i.exec(label);
  return part && Number(part[2]) > 1 ? `part ${part[1]} of ${part[2]}` : "";
}

/** Both left-hand blocks (tool, history) share the column beside the sticky rail. */
const LEFT_COLUMN = "lg:col-start-1 lg:self-stretch";
/** At least a screen tall, but free to grow with the script. */
const STAGE_FILL = "lg:min-h-[max(540px,calc(100dvh-var(--fb-bar)-var(--fb-head)))]";

/** Everything on the stage sits in one of these: player, progress, script. */
const CARD = SOUND_CARD;
/** Small keys grow to a thumb's size on phones. */
const KEY = "max-lg:!h-10";
/** Time, original, translation, remove. */
const LINE_GRID = "sm:grid-cols-[148px_minmax(0,1fr)_minmax(0,1fr)_36px] sm:gap-x-2";
/** A line of the script: grows with its words. */
const LINE_INPUT =
  "min-h-[40px] w-full min-w-0 resize-none rounded-md border px-3 py-2 text-[14px] leading-[1.5] outline-none transition-colors placeholder:text-faint focus:border-ink focus-visible:!outline-none [field-sizing:content] max-sm:text-[16px]";

export function VideoDubbingStudio({ maxSizeMB = 2048 }: { maxSizeMB?: number }) {
  const { isLoaded, isSignedIn, user } = useAuthSession();
  const ownerUserId = isSignedIn ? (user?.id ?? null) : null;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const captionInputRef = useRef<HTMLInputElement>(null);
  const videoElRef = useRef<HTMLVideoElement>(null);
  const syncedAudioRef = useRef<HTMLAudioElement>(null);
  const normalizedAudioRef = useRef<NormalizedBrowserAudio | null>(null);
  const focusedSegmentIdRef = useRef<string | null>(null);
  const prevOwnerRef = useRef<string | null>(null);

  const [dragging, setDragging] = useState(false);
  const [media, setMedia] = useState<LoadedMedia | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, setSettings] = useState<DubSettings>(DEFAULT_DUB_SETTINGS);

  const [segments, setSegments] = useState<DubSegment[]>([]);
  const [detectedLangLabel, setDetectedLangLabel] = useState<string | null>(null);
  const [speakerRef, setSpeakerRef] = useState<ExtractedSpeakerRef | null>(null);
  const [customUploadRef, setCustomUploadRef] = useState<ExtractedSpeakerRef | null>(null);
  const [customUploadFileName, setCustomUploadFileName] = useState<string | null>(null);
  const [customUploadLoading, setCustomUploadLoading] = useState(false);

  const [savedClones, setSavedClones] = useState<SavedCustomVoice[]>([]);
  const [activeCloneId, setActiveCloneId] = useState<string | null>(null);
  // One voice per speaker, matched in the order they first talk.
  const [cast, setCast] = useState<CastEntry[]>(() => [newCastEntry()]);
  /** Stops a "Show the script" transcription that is under way. */
  const transcribeAbort = useRef<AbortController | null>(null);
  /** Shown when the script is asked for while a dub is still making it. */
  const [scriptNotReady, setScriptNotReady] = useState(false);

  const [browserStage, setBrowserStage] = useState<{ label: string; percent: number } | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [jobs, setJobs] = useState<DubJobSnapshot[]>([]);
  const [storage, setStorage] = useState<GenerationStorageStats | null>(null);
  const [lineEditJobId, setLineEditJobId] = useState<string | null>(null);
  const lineEditJob = lineEditJobId ? jobs.find((j) => j.id === lineEditJobId && j.editable) ?? null : null;
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [gateOpen, setGateOpen] = useState(false);
  const [gateAction, setGateAction] = useState("run AI dubbing");
  /**
   * The script lines this tab paid the script step for, and when: translating them again is free for a day
   * (components/tool/video/dub/script-cover.ts follows the worker's rule), so "Translate again" can say so.
   */
  const [coveredLines, setCoveredLines] = useState<CoveredLines>(() => new Map());
  const noteCovered = useCallback((texts: string[]) => {
    setCoveredLines((prev) => withCoveredLines(prev, texts));
  }, []);
  /** The worker said 402: shown in the gate with both numbers. Nothing is sent again by itself. */
  const [shortfall, setShortfall] = useState<CreditShortfall | null>(null);
  /** The worker said 409: the step costs more than shown. It goes again only from the gate's "Run it". */
  const [priceAsk, setPriceAsk] = useState<PriceAsk | null>(null);
  /** The voices the consent box was ticked for: changing any voice takes the tick back. */
  const [consentGivenFor, setConsentGivenFor] = useState<string | null>(null);
  const credits = useCredits();
  /** Opens the gate's "new price" question for a 409, with the action it is about; true when it was one. */
  const showPriceAsk = (ask: PriceAsk | null, action: string): boolean => {
    if (!ask) return false;
    setGateAction(action);
    setPriceAsk(ask);
    setGateOpen(true);
    return true;
  };
  /** Opens the gate in its "not enough credits" mode when `err` is a 402; true when it was one. */
  const showShortfall = (err: unknown, action: string): boolean => {
    const short = creditShortfall(err);
    if (!short) return false;
    setGateAction(action);
    setShortfall(short);
    setGateOpen(true);
    void credits.refresh();
    return true;
  };

  // Preview A/B & caption mode
  const [previewTrack, setPreviewTrack] = useState<"original" | "dubbed">("original");
  const [captionMode, setCaptionMode] = useState<OverlayCaptionMode>("translated");
  const [activeDubJobId, setActiveDubJobId] = useState<string | null>(null);
  const [dubPickerDismissed, setDubPickerDismissed] = useState(false);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [mediaCurrentSec, setMediaCurrentSec] = useState(0);
  const [mediaPeaks, setMediaPeaks] = useState<number[]>([]);

  // Bind modal job
  const [bindModalJob, setBindModalJob] = useState<DubJobSnapshot | null>(null);
  /** Every finished language of a multi-language run, when all of them go into the video at once. */
  const [bindModalGroup, setBindModalGroup] = useState<DubJobSnapshot[] | null>(null);
  const [groupZipping, setGroupZipping] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const fetchStatus = useCallback(async (opts?: { wake?: boolean }) => {
    try {
      const qs = opts?.wake ? "?wake=1" : "";
      const res = await apiFetch(`/api/video/dub/status${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      // Any field may be missing: the worker can answer with a coarse status only.
      const data = (await res.json()) as {
        jobs?: DubJobSnapshot[];
        storage?: GenerationStorageStats | null;
      };
      if (Array.isArray(data.jobs)) setJobs(data.jobs);
      if (data.storage !== undefined) setStorage(data.storage);
    } catch {
      // Keep what is shown until the next check.
    } finally {
      setJobsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    if (prevOwnerRef.current !== ownerUserId) {
      prevOwnerRef.current = ownerUserId;
      setJobs([]);
      setStorage(null);
      setActiveDubJobId(null);
      setActiveCloneId(null);
      setSavedClones(loadSavedClonedVoices(ownerUserId));
      setJobsLoading(Boolean(isSignedIn));
    }
    // Signed out, the worker is not asked at all.
    if (isSignedIn) void fetchStatus({ wake: true });
    else setJobsLoading(false);
  }, [isLoaded, isSignedIn, ownerUserId, fetchStatus]);

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => ACTIVE_DUB_STATUSES.has(j.status) || j.editing),
    [jobs],
  );

  useEffect(() => {
    if (!isSignedIn || !hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void fetchStatus();
    }, 2400);
    return () => window.clearInterval(timer);
  }, [isSignedIn, hasActiveJobs, fetchStatus]);

  // Only attach a completed dub to the video player when the user explicitly selects it
  // (or starts a new dub in this session) — never auto-attach an old generation on file load.
  const latestCompletedForMedia = useMemo(() => {
    if (!activeDubJobId) return null;
    return jobs.find((j) => j.id === activeDubJobId && j.status === "completed") ?? null;
  }, [jobs, activeDubJobId]);

  const pickerCandidateDubs = useMemo(() => {
    const completed = jobs.filter((j) => j.status === "completed" && Boolean(j.audioUrl));
    if (!media) return completed;
    const targetName = media.name.toLowerCase();
    return [...completed].sort((a, b) => {
      const aMatch = a.sourceVideoName.toLowerCase() === targetName ? 1 : 0;
      const bMatch = b.sourceVideoName.toLowerCase() === targetName ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return b.createdAt - a.createdAt;
    });
  }, [jobs, media]);

  const activeDubAudioUrl = latestCompletedForMedia?.audioUrl ?? null;

  // Keep synced external dubbed <audio> locked tightly to <video> when user toggles Dubbed A/B preview
  useEffect(() => {
    const vEl = videoElRef.current;
    const aEl = syncedAudioRef.current;
    if (!vEl) return;

    const usingSeparateAudioSync = previewTrack === "dubbed" && Boolean(activeDubAudioUrl);
    vEl.muted = usingSeparateAudioSync;
    if (!aEl || !usingSeparateAudioSync) {
      aEl?.pause();
      return;
    }

    const onPlay = () => {
      aEl.currentTime = vEl.currentTime;
      void aEl.play().catch(() => {});
    };
    const onPause = () => aEl.pause();
    const onSeeked = () => {
      aEl.currentTime = vEl.currentTime;
    };
    const onRateChange = () => {
      aEl.playbackRate = vEl.playbackRate;
    };

    vEl.addEventListener("play", onPlay);
    vEl.addEventListener("pause", onPause);
    vEl.addEventListener("seeked", onSeeked);
    vEl.addEventListener("ratechange", onRateChange);

    if (!vEl.paused) onPlay();

    return () => {
      vEl.removeEventListener("play", onPlay);
      vEl.removeEventListener("pause", onPause);
      vEl.removeEventListener("seeked", onSeeked);
      vEl.removeEventListener("ratechange", onRateChange);
    };
  }, [previewTrack, activeDubAudioUrl]);

  useEffect(() => {
    return () => {
      if (media?.url) URL.revokeObjectURL(media.url);
    };
  }, [media?.url]);

  // Audio files show their waveform where a video shows its picture. Skipped for
  // very long files: decoding those would cost more memory than the picture is worth.
  useEffect(() => {
    setMediaPeaks([]);
    if (!media || media.kind !== "audio" || media.size > 60 * 1024 * 1024 || media.duration > 20 * 60) return;
    let cancelled = false;
    void (async () => {
      try {
        const context = new AudioContext();
        const decoded = await context.decodeAudioData(await media.file.arrayBuffer());
        await context.close();
        if (!cancelled) setMediaPeaks(computePeaks(decoded.getChannelData(0)));
      } catch {
        // The flat line stays; playback and dubbing do not need the picture.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [media?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  useFileIntake((files) => {
    if (files[0]) void ingestMediaFile(files[0]);
  }, setDragging);

  useHeldFile(media?.file ?? null, (file, held) => {
    if (held && typeof held === "object") setSettings((current) => ({ ...current, ...(held as DubSettings) }));
    void ingestMediaFile(file);
  });

  function patchSettings(next: Partial<DubSettings>) {
    setSettings((cur) => ({ ...cur, ...next }));
  }

  async function ingestMediaFile(file: File) {
    setLoadError(null);
    setStatusError(null);

    const kind = detectMediaKind(file);
    if (!kind) {
      setLoadError(
        "Unsupported file type. Choose Video (MP4, MOV, WebM, MKV, AVI) or Audio (MP3, WAV, M4A, FLAC, OGG).",
      );
      return;
    }

    if (file.size > maxSizeMB * 1024 * 1024) {
      setLoadError(`File is ${formatBytes(file.size)} — maximum local file size is ${maxSizeMB} MB.`);
      return;
    }

    let duration = 0;
    let width = 0;
    let height = 0;

    try {
      const meta = await probeMediaFile(file);
      duration = meta.duration;
      width = meta.width;
      height = meta.height;
    } catch {
      // Some containers (MKV/AVI/unusual codecs) aren't directly playable by HTMLVideoElement;
      // allow ingesting them so browser FFmpeg WASM extracts the normalized audio cleanly.
      duration = 0;
    }

    if (duration > MAX_DUB_DURATION_SEC + 5) {
      setLoadError("Media exceeds the maximum 2-hour (120 minute) limit. Trim it shorter and try again.");
      return;
    }

    if (media?.url) URL.revokeObjectURL(media.url);
    normalizedAudioRef.current = null;
    setSpeakerRef((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setSegments([]);
    setDetectedLangLabel(null);
    setActiveDubJobId(null);
    setDubPickerDismissed(false);
    setPreviewTrack("original");

    setMedia({
      file,
      kind,
      url: URL.createObjectURL(file),
      name: file.name,
      size: file.size,
      duration,
      width,
      height,
    });
  }

  async function ensureNormalizedBrowserAudio(targetMedia: LoadedMedia): Promise<NormalizedBrowserAudio> {
    if (normalizedAudioRef.current) {
      return normalizedAudioRef.current;
    }

    setBrowserStage({ label: "Extracting audio in browser (video stays local)...", percent: 8 });
    try {
      const normalized = await extractAndNormalizeAudioForServer(
        targetMedia.file,
        targetMedia.duration,
        (label, percent) => setBrowserStage({ label, percent }),
      );
      normalizedAudioRef.current = normalized;

      if (!targetMedia.duration && normalized.durationSeconds > 0) {
        setMedia((cur) => (cur ? { ...cur, duration: normalized.durationSeconds } : cur));
      }
      return normalized;
    } finally {
      setBrowserStage(null);
    }
  }

  async function handleCustomVoiceUpload(file: File) {
    setStatusError(null);
    setCustomUploadLoading(true);
    try {
      const ref = await normalizeCustomCloneAudioFile(file, (label) =>
        setBrowserStage({ label, percent: 25 }),
      );
      setCustomUploadRef((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return ref;
      });
      setCustomUploadFileName(file.name);
      setActiveCloneId(null);
      patchSettings({ voiceMode: "clone", cloneSource: "custom_upload" });
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Could not process custom voice clip.");
    } finally {
      setBrowserStage(null);
      setCustomUploadLoading(false);
    }
  }

  /**
   * The script step (transcribe and translate). Each part ("trip") of a long file is its own paid request, with
   * its own price as the ceiling: the price on screen for a file sent in one part, else that part's length.
   * `resume` carries on from a part the server priced higher, once the person said yes to that price.
   */
  async function runServerDeepgramTranscription(
    targetMedia = media,
    resume?: TranscribeResume,
  ): Promise<DubSegment[] | null> {
    if (!targetMedia) return null;
    if (!isSignedIn) {
      setGateAction("transcribe this file");
      setGateOpen(true);
      return null;
    }

    setStatusError(null);
    /** The part being sent, for a 409 to carry on from. */
    let progress: TranscribeResume | null = null;
    try {
      const normalized = await ensureNormalizedBrowserAudio(targetMedia);
      const tripsToRun =
        normalized.trips.length > 0
          ? normalized.trips
          : [
              {
                tripIndex: 0,
                totalTrips: 1,
                startSec: 0,
                endSec: normalized.durationSeconds || targetMedia.duration || 0,
                durationSec: normalized.durationSeconds || targetMedia.duration || 0,
                label: "Trip 1/1",
                blob: normalized.uploadBlob,
                fileName: normalized.uploadFileName,
                mimeType: normalized.uploadMimeType,
              },
            ];

      setTranscribing(true);
      const abort = new AbortController();
      transcribeAbort.current = abort;
      // One key per click; each trip is its own request, so each gets its own key under it.
      const clickKey = resume?.clickKey ?? newIdempotencyKey();
      const mergedSegments: DubSegment[] = resume ? [...resume.merged] : [];
      let detectedLang: string | undefined = resume?.detectedLang;
      let totalDurationMeasured = targetMedia.duration || normalized.durationSeconds || 0;
      let capturedSpeakerRef: ExtractedSpeakerRef | null = resume?.speakerRef ?? null;
      const knownSec = targetMedia.duration > 0 ? targetMedia.duration : normalized.durationSeconds;
      const tripCeiling = (t: number): number => {
        if (resume && t === resume.fromTrip) return resume.ceiling;
        const sec = tripsToRun.length === 1 ? knownSec : tripsToRun[t].durationSec;
        return ceilingFor(dubScriptCost({ durationSec: Number.isFinite(sec) && sec > 0 ? sec : 0 }));
      };

      for (let t = resume?.fromTrip ?? 0; t < tripsToRun.length; t += 1) {
        const trip = tripsToRun[t];
        const basePct = 18 + Math.round((t / tripsToRun.length) * 76);
        setBrowserStage({
          label: `${trip.label}: Deepgram ASR + Nemotron 3 Ultra translation...`,
          percent: basePct,
        });

        const ceiling = tripCeiling(t);
        progress = {
          clickKey,
          fromTrip: t,
          ceiling,
          merged: [...mergedSegments],
          detectedLang,
          speakerRef: capturedSpeakerRef,
        };
        const request = dubTranscribeRequest(
          {
            audio: trip.blob,
            fileName: trip.fileName,
            sourceLanguage: settings.sourceLanguage,
            targetLanguage: settings.targetLanguage,
            tone: settings.tone,
            tripOffsetSec: trip.startSec,
            skipVad: Boolean(capturedSpeakerRef),
          },
          { maxCredits: ceiling, idempotencyKey: `${clickKey}_${t}`, signal: abort.signal },
        );
        const res = await apiFetch(request.path, request.init);
        const data = await readWorkerJson<{
          ok?: boolean;
          detectedLanguage?: string;
          durationSeconds?: number;
          segments?: DubSegment[];
          speakerRef?: (VadReferenceInfo & { audioBase64: string }) | null;
        }>(res);

        if (!data.segments) {
          throw new Error(`Transcription failed on ${trip.label}.`);
        }
        // This part's script step is paid: its lines can be translated again free for a day.
        noteCovered(data.segments.map((seg) => seg.sourceText));

        if (data.detectedLanguage && !detectedLang) {
          detectedLang = data.detectedLanguage;
          setDetectedLangLabel(data.detectedLanguage);
        }
        if (data.durationSeconds && tripsToRun.length === 1) {
          totalDurationMeasured = Math.max(totalDurationMeasured, data.durationSeconds);
        }
        if (data.speakerRef && !capturedSpeakerRef) {
          capturedSpeakerRef = vadServerRefToExtracted(data.speakerRef);
          setSpeakerRef((prev) => {
            if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
            return capturedSpeakerRef;
          });
        }

        for (const seg of data.segments) {
          mergedSegments.push({
            ...seg,
            id: `seg_${mergedSegments.length + 1}`,
          });
        }
        setSegments([...mergedSegments]);
      }

      if (totalDurationMeasured > 1 && (!targetMedia.duration || targetMedia.duration < 1)) {
        setMedia((cur) => (cur ? { ...cur, duration: totalDurationMeasured } : cur));
      }

      if (!capturedSpeakerRef && normalized.audioBuffer && mergedSegments.length > 0) {
        const fallbackRef = buildVad20sReferenceFromBuffer(normalized.audioBuffer, mergedSegments);
        if (fallbackRef) {
          setSpeakerRef((prev) => {
            if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
            return fallbackRef;
          });
        }
      }

      if (mergedSegments.length === 0) {
        setStatusError(
          "No clear speech was detected. You can add dialogue lines manually or import an SRT/VTT file.",
        );
      }
      void credits.refresh();
      return mergedSegments;
    } catch (err) {
      void credits.refresh();
      if (isAbort(err)) return null;
      const at = progress;
      if (at) {
        const several = (normalizedAudioRef.current?.trips.length ?? 1) > 1;
        const ask = priceAskFor(
          err,
          at.ceiling,
          (next) => void handlersRef.current.transcribe(targetMedia, { ...at, ceiling: next }),
          several ? `The server measured part ${at.fromTrip + 1} of your file` : "The server measured your file",
        );
        if (showPriceAsk(ask, "transcribe this file")) return null;
      }
      if (showShortfall(err, "transcribe this file")) return null;
      if (isAuthRequired(err)) {
        setGateAction("transcribe this file");
        setGateOpen(true);
        return null;
      }
      setStatusError(errorText(err, "Audio transcription failed."));
      return null;
    } finally {
      transcribeAbort.current = null;
      setTranscribing(false);
      setBrowserStage(null);
    }
  }

  /**
   * Translates the script again. Its ceiling is the price on its key ("free" sends 0), or `confirmed`, the price
   * the person said yes to after the server asked for more (409).
   */
  async function handleTranslateOnly(segsInput?: DubSegment[], confirmed?: number): Promise<DubSegment[] | null> {
    if (!isSignedIn) {
      setGateAction("translate the script");
      setGateOpen(true);
      return null;
    }

    const list = segsInput ?? segments;
    if (list.length === 0) {
      setStatusError("Transcribe audio or import an SRT/VTT file before translating.");
      return null;
    }

    setStatusError(null);
    setTranslating(true);
    const ceiling = confirmed ?? ceilingFor(scriptTranslateCost(list, coveredLines, Date.now()));
    try {
      const request = dubTranslateRequest(
        {
          segments: list,
          sourceLanguage: settings.sourceLanguage,
          targetLanguage: settings.targetLanguage,
          tone: settings.tone,
        },
        { maxCredits: ceiling, idempotencyKey: newIdempotencyKey() },
      );
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{
        segments?: DubSegment[];
        detectedLanguage?: string;
        credits?: { amount?: number; state?: string };
      }>(res);
      if (!data.segments) throw new Error("Translation failed.");
      // Paid as the script step this time: these lines can be translated again free for a day.
      if (data.credits && data.credits.state !== "free" && (data.credits.amount ?? 0) > 0) noteCovered(list.map((seg) => seg.sourceText));
      setSegments(data.segments);
      if (data.detectedLanguage) setDetectedLangLabel(data.detectedLanguage);
      void credits.refresh();
      return data.segments;
    } catch (err) {
      const ask = priceAskFor(
        err,
        ceiling,
        (next) => void handlersRef.current.translate(list, next),
        "The server checked which lines are new",
      );
      if (showPriceAsk(ask, "translate the script")) return null;
      if (showShortfall(err, "translate the script")) return null;
      if (isAuthRequired(err)) {
        setGateAction("translate the script");
        setGateOpen(true);
        return null;
      }
      setStatusError(errorText(err, "Could not translate segments."));
      return null;
    } finally {
      setTranslating(false);
    }
  }

  /**
   * Dubs the file into the picked languages. The ceiling is the price on screen (every language together), or
   * `confirmed`, the price the person said yes to after the server asked for more (409). A cast that copies a
   * voice goes only with the consent tick.
   */
  async function handleStartDubbing(confirmed?: number) {
    if (!media) return;
    if (!isSignedIn) {
      setGateAction("dub this file");
      setGateOpen(true);
      return;
    }
    if (dubCopiesVoice && !dubConsented) {
      setStatusError(VOICE_CONSENT_MESSAGE);
      return;
    }

    setStatusError(null);
    setSubmitting(true);
    // One key per click: a resent request still starts one dub.
    const idempotencyKey = newIdempotencyKey();
    /** The ceiling the run went with, for a 409 to compare against. */
    let ceilingSent: number | null = null;

    try {
      // 1. Always extract & normalize ONLY audio in browser (never send video file to server)
      const normalized = await ensureNormalizedBrowserAudio(media);
      const effectiveDuration = media.duration || normalized.durationSeconds || 30;
      if (effectiveDuration > MAX_DUB_DURATION_SEC + 5) {
        throw new Error("Media duration exceeds the maximum 2-hour (120 minute) limit.");
      }

      // 2. Resolve custom voice if chosen (Saved clone > Uploaded custom clip > 20s VAD speaker ref)
      let refToSend: { name: string; audioBase64: string; text: string } | null = null;
      let vadInfoToSend: VadReferenceInfo | null = null;

      if (activeCloneId) {
        const saved = savedClones.find((c) => c.id === activeCloneId);
        if (saved) {
          refToSend = { name: saved.name, audioBase64: saved.audioBase64, text: saved.text };
        }
      } else if (settings.voiceMode === "clone") {
        if (settings.cloneSource === "custom_upload" && customUploadRef) {
          refToSend = {
            name: customUploadFileName?.replace(/\.[^/.]+$/, "").slice(0, 30) || "Custom voice",
            audioBase64: customUploadRef.audioBase64,
            text: customUploadRef.text,
          };
        } else if (speakerRef) {
          refToSend = {
            name: `${media.name.replace(/\.[^/.]+$/, "").slice(0, 22)} (20s VAD)`,
            audioBase64: speakerRef.audioBase64,
            text: speakerRef.text,
          };
          vadInfoToSend = {
            startSec: speakerRef.startSec,
            endSec: speakerRef.endSec,
            durationSec: speakerRef.durationSeconds,
            text: speakerRef.text,
          };
        }
      }

      // The audio always goes along: anyone not on the cast is cloned from it, and it carries the background.
      const needServerSourceAudio = true;
      const speakerVoices = castToSpeakerVoices(cast, savedClones);
      const firstStudio = cast.find((c) => c.voice.kind === "studio")?.voice;

      let res: Response;
      const payload = {
        sourceVideoName: media.name,
        mediaKind: media.kind,
        durationSeconds: effectiveDuration,
        sourceLanguage: settings.sourceLanguage,
        targetLanguage: settings.targetLanguage,
        // One upload, several languages: the voice is separated and transcribed once for all of them.
        targetLanguages: pickedLanguages,
        voiceMode: speakerVoices.every((v) => v.source === "studio") ? "preset" : "clone",
        cloneSource: "auto_vad",
        voiceId: firstStudio && firstStudio.kind === "studio" ? firstStudio.voiceId : settings.voiceId,
        customVoice: null,
        speakerVoices,
        tone: settings.tone,
        keepBackground: settings.keepBackground,
        backgroundLevel: settings.backgroundLevel,
        syncToTimeline: settings.syncToTimeline,
        preferredStudio: settings.preferredStudio,
        segments,
        vadReferenceInfo: null,
      };
      void refToSend;
      void vadInfoToSend;

      // Every language together, as on the button; for a file whose length only the extraction found, its price.
      const ceiling =
        confirmed ??
        ceilingFor(dubRunCost ?? dubCost({ durationSec: effectiveDuration, languages: pickedLanguages.length }));
      ceilingSent = ceiling;
      if (needServerSourceAudio) {
        setBrowserStage({ label: "Uploading compact audio to dubbing pipeline...", percent: 88 });
      }
      const request = dubJobRequest(
        {
          payload,
          audio: needServerSourceAudio ? { blob: normalized.uploadBlob, fileName: normalized.uploadFileName } : null,
        },
        { voiceConsent: dubCopiesVoice && dubConsented },
        { maxCredits: ceiling, idempotencyKey },
      );
      res = await apiFetch(request.path, request.init);

      const data = await readWorkerJson<{ job?: DubJobSnapshot; jobs?: DubJobSnapshot[] }>(res);
      if (!data.job) throw new Error("Could not start dubbing job.");

      const started = data.jobs && data.jobs.length > 0 ? data.jobs : [data.job];
      const startedIds = new Set(started.map((j) => j.id));
      setJobs((cur) => [...started, ...cur.filter((x) => !startedIds.has(x.id))]);
      setActiveDubJobId(started[0].id);
      setPreviewTrack("dubbed");
      // The dub's credits are held now.
      void credits.refresh();
    } catch (err) {
      const ask =
        ceilingSent === null
          ? null
          : priceAskFor(err, ceilingSent, (next) => void handlersRef.current.dub(next), "The server measured your file");
      if (showPriceAsk(ask, "dub this file")) {
        // Nothing started; the gate shows the new price.
      } else if (showShortfall(err, "dub this file")) {
        // Nothing started; the gate says why.
      } else if (isAuthRequired(err)) {
        setGateAction("dub this file");
        setGateOpen(true);
      } else {
        setStatusError(errorText(err, "Failed to start AI dubbing."));
      }
    } finally {
      setBrowserStage(null);
      setSubmitting(false);
    }
  }

  async function handleImportCaptions(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseSubtitleText(text);
      if (parsed.length === 0) {
        setStatusError("Could not find timed subtitle blocks inside that file.");
        return;
      }
      setSegments(parsed);
      setStatusError(null);
      if (media) {
        const normalized = await ensureNormalizedBrowserAudio(media);
        if (normalized.audioBuffer) {
          const refClip = buildVad20sReferenceFromBuffer(normalized.audioBuffer, parsed);
          if (refClip) {
            setSpeakerRef((prev) => {
              if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
              return refClip;
            });
          }
        }
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Failed to read caption file.");
    }
  }

  function insertExpressionTagIntoFocused(tag: string) {
    const targetId = focusedSegmentIdRef.current ?? segments[0]?.id;
    if (!targetId) return;
    setSegments((cur) =>
      cur.map((seg) => {
        if (seg.id !== targetId) return seg;
        const base = (seg.translatedText || "").trim();
        const isWrapper = tag === "<emphasis>" || tag === "<slow>" || tag === "<fast>";
        const nextText = isWrapper
          ? base
            ? `${tag}${base}${tag.replace("<", "</")}`
            : `${tag}text${tag.replace("<", "</")}`
          : base
            ? `${tag} ${base}`
            : `${tag} `;
        return { ...seg, translatedText: nextText };
      }),
    );
  }

  function downloadTextBlob(content: string, filename: string, mime = "text/plain;charset=utf-8") {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleDeleteJob(jobId: string) {
    try {
      const res = await apiFetch(`/api/video/dub/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
      await readWorkerJson<Record<string, unknown>>(res);
    } catch (err) {
      if (isAuthRequired(err)) {
        setGateAction("manage your dubs");
        setGateOpen(true);
      } else {
        setStatusError(errorText(err, "Could not delete this dub. Try again."));
      }
      return;
    }
    setJobs((cur) => cur.filter((j) => j.id !== jobId));
    if (activeDubJobId === jobId) setActiveDubJobId(null);
  }

  /** Several languages of one run; the ones still waiting go first so none of them starts. */
  async function handleDeleteJobs(list: DubJobSnapshot[]) {
    const order = [...list].sort((a, b) => b.groupOrder - a.groupOrder);
    for (const job of order) await handleDeleteJob(job.id);
  }

  const activeCaptionSegment = useMemo(() => {
    if (captionMode === "off") return null;
    const list: DubSegment[] =
      latestCompletedForMedia && previewTrack === "dubbed"
        ? latestCompletedForMedia.segments
        : segments;
    return list.find((s) => {
      const aligned = s as DubSegment & { alignedStartSec?: number; alignedEndSec?: number };
      const start = previewTrack === "dubbed" ? (aligned.alignedStartSec ?? s.startSec) : s.startSec;
      const end = previewTrack === "dubbed" ? (aligned.alignedEndSec ?? s.endSec) : s.endSec;
      return mediaCurrentSec >= start - 0.05 && mediaCurrentSec <= end + 0.15;
    });
  }, [captionMode, latestCompletedForMedia, previewTrack, segments, mediaCurrentSec]);

  const translatedCount = useMemo(
    () => segments.filter((s) => s.translatedText.trim().length > 0).length,
    [segments],
  );
  const pickedLanguages = [
    settings.targetLanguage,
    ...(settings.extraTargetLanguages ?? []).filter((c) => c !== settings.targetLanguage),
  ];
  /** What the dub costs: per started minute and language, from the decoded length (the worker measures it again). */
  const mediaSec = media?.duration ?? 0;
  const dubPerMinute = dubCost({ durationSec: 60, languages: 1 });
  const dubRunCost = mediaSec > 0 ? dubCost({ durationSec: mediaSec, languages: pickedLanguages.length }) : null;
  /** Credits failed dubs are giving back that the balance on screen doesn't show yet. */
  const creditsBackFor = useCreditsBack(jobs, (job) => job.status === "failed");
  const dubBack = Math.min(
    credits.balance?.held ?? 0,
    jobs.reduce((sum, job) => sum + creditsBackFor(job), 0),
  );
  const dubRunCredits = useRunCredits(
    dubRunCost,
    mediaSec > 0 ? dubCost({ durationSec: Math.max(0, mediaSec - 1.5), languages: pickedLanguages.length }) : null,
    dubBack,
  );
  /** "Show the script" (transcribe and translate) is its own step, priced by length. */
  const scriptCost = mediaSec > 0 ? dubScriptCost({ durationSec: mediaSec }) : null;
  const scriptCostText = !CREDITS_LIVE
    ? FREE_FOR_NOW.toLowerCase()
    : scriptCost !== null
      ? `≈ ${creditWord(scriptCost)}`
      : `${creditWord(dubScriptCost({ durationSec: 60 }))} per minute`;
  /** "Translate again": free for lines this tab paid the script step for today (and small edits), else those lines' price. */
  const translateCost = segments.length === 0 ? null : scriptTranslateCost(segments, coveredLines, nowMs);
  /** "2 min × 6 × 2 languages", shown with the dub's price. */
  const dubDetail = mediaSec > 0 ? minutesDetail(mediaSec, dubPerMinute, pickedLanguages.length) : null;
  // A dub (or a line re-voice) that ends settles its credits: read the balance again.
  useRefreshWhenJobsEnd(jobs, (job) => ACTIVE_DUB_STATUSES.has(job.status) || job.editing);
  /** The newest handlers, for a step said yes to from the gate (409): they see the page as it is then. */
  const handlersRef = useRef({
    transcribe: runServerDeepgramTranscription,
    translate: handleTranslateOnly,
    dub: handleStartDubbing,
  });
  handlersRef.current = {
    transcribe: runServerDeepgramTranscription,
    translate: handleTranslateOnly,
    dub: handleStartDubbing,
  };

  const targetLabel =
    pickedLanguages.length > 1
      ? `${pickedLanguages.length} languages`
      : getDubLanguageLabel(settings.targetLanguage);
  const needsSignIn = isLoaded && !isSignedIn;
  const blockLabel = media && !needsSignIn ? dubRunCredits.blockLabel : null;
  /** Short of credits for several languages: one language may fit. */
  const cheaperDub = (() => {
    const total = dubRunCredits.total;
    if (!dubRunCredits.short || pickedLanguages.length < 2 || mediaSec <= 0 || total === null) return null;
    const one = dubCost({ durationSec: mediaSec, languages: 1 });
    if (one > total) return null;
    return {
      label: `${getDubLanguageLabel(settings.targetLanguage)} only costs ${creditWord(one)}`,
      onSwitch: () => patchSettings({ extraTargetLanguages: [] }),
    };
  })();

  /** The dub started (or opened) from the file on the stage. */
  const stageJob = activeDubJobId ? (jobs.find((j) => j.id === activeDubJobId) ?? null) : null;
  /** Every language of the run on the stage, when it was dubbed into several at once. */
  const stageGroup = stageJob?.groupId ? sortGroup(jobs.filter((j) => j.groupId === stageJob.groupId)) : [];
  const groupRunning = stageGroup.filter(isDubRunning);
  const groupDone = stageGroup.filter((j) => j.status === "completed" && j.audioUrl);
  // In a run, the language being worked on now drives the steps (the waiting ones have nothing to show).
  const runningJob =
    stageGroup.length > 1
      ? (groupRunning.find((j) => j.status !== "queued") ?? groupRunning[0] ?? null)
      : stageJob && ACTIVE_DUB_STATUSES.has(stageJob.status)
        ? stageJob
        : null;
  const scriptSpeakers: ScriptSpeaker[] = (() => {
    const by = new Map<number, ScriptSpeaker>();
    for (const seg of segments) {
      if (typeof seg.speaker !== "number") continue;
      const cur = by.get(seg.speaker);
      if (cur) cur.lines += 1;
      else by.set(seg.speaker, { speaker: seg.speaker, firstSec: seg.startSec, lines: 1 });
    }
    return Array.from(by.values()).sort((a, b) => a.speaker - b.speaker);
  })();
  /** A cast that copies anyone's voice needs the consent box, ticked for exactly these voices. */
  const dubCopiesVoice = castCopiesVoice(cast, scriptSpeakers);
  const dubVoiceKey = castVoiceKey(cast);
  const dubConsented = consentFor(consentGivenFor, dubVoiceKey);
  const dubNeedsConsent = Boolean(isSignedIn) && dubCopiesVoice && !dubConsented;
  const resultJob =
    stageJob && stageJob.status === "completed" && stageJob.audioUrl ? stageJob : null;

  /**
   * "Show the script": with no dub running it transcribes the file; while a dub runs it shows that dub's
   * own script once it exists, and otherwise says it is not ready yet. It never transcribes twice.
   */
  const showScript = () => {
    if (runningJob) {
      if (runningJob.segments.length > 0) {
        setSegments(runningJob.segments.map((s) => ({ ...s })));
        setScriptNotReady(false);
      } else {
        setScriptNotReady(true);
      }
      return;
    }
    setScriptNotReady(false);
    void runServerDeepgramTranscription(media);
  };
  const failedJob = stageJob && stageJob.status === "failed" ? stageJob : null;

  // One pipeline: upload (0) → separate (1) → transcribe (2) → translate (3) → voices (4) → mix (5).
  const uploadingAudio = submitting && Boolean(browserStage) && (browserStage?.percent ?? 0) >= 88;
  let activeStep: number | null = null;
  let stepLabel = "";
  if (customUploadLoading) {
    stepLabel = "Preparing voice sample";
  } else if (transcribing) {
    activeStep = 2;
    stepLabel = "Transcribing and translating";
  } else if (translating) {
    activeStep = 3;
    stepLabel = "Translating";
  } else if (browserStage) {
    activeStep = 0;
    stepLabel = uploadingAudio ? "Uploading audio" : "Extracting audio on your device";
  } else if (submitting) {
    activeStep = 0;
    stepLabel = "Starting the dub";
  } else if (runningJob) {
    const byStatus: Record<string, number> = {
      queued: 0,
      separating: 1,
      transcribing: 2,
      translating: 3,
      waiting_for_server: 4,
      synthesizing: 4,
      mixing: 5,
    };
    activeStep = byStatus[runningJob.status] ?? 0;
    stepLabel =
      stageGroup.length > 1
        ? `${getDubLanguageLabel(runningJob.targetLanguage)} (${runningJob.groupOrder + 1} of ${stageGroup.length}) · ${dubStatusLabel(runningJob)}`
        : dubStatusLabel(runningJob);
  }
  const stepPercent = browserStage
    ? browserStage.percent
    : !submitting && !transcribing && !translating && runningJob
      ? runningJob.progress
      : null;
  const stepDetail = browserStage ? plainStageDetail(browserStage.label) : "";
  const stepTitle = browserStage?.label ?? runningJob?.stageLabel;
  const stepsDone = resultJob
    ? 6
    : segments.length > 0
      ? translatedCount === segments.length
        ? 4
        : 3
      : 0;

  /** What the player can show and play besides the plain file. */
  const hasCaptions = media?.kind === "video" && (segments.length > 0 || Boolean(latestCompletedForMedia));
  const hasPreviewControls = hasCaptions || Boolean(activeDubAudioUrl);

  const pipelineBusy = submitting || transcribing || translating || Boolean(browserStage);
  /** A dub into the language now selected is still running, so the button tracks it. */
  const actionJob =
    runningJob && (stageGroup.length > 1 || runningJob.targetLanguage === settings.targetLanguage) ? runningJob : null;
  const downloadJob =
    !pipelineBusy && resultJob?.downloadUrl && resultJob.targetLanguage === settings.targetLanguage
      ? resultJob
      : null;

  const railAction =
    stageGroup.length > 1 && groupRunning.length === 0 && groupDone.length > 0 && !pipelineBusy ? (
      <>
        <DownloadAction
          onClick={() => {
            setStatusError(null);
            void downloadDubsZip(groupDone, setGroupZipping).catch((err) =>
              setStatusError(err instanceof Error ? err.message : "Could not make the zip."),
            );
          }}
          disabled={Boolean(groupZipping)}
          label={groupZipping ? "Zipping…" : `Download all ${groupDone.length} languages`}
          hint={
            groupZipping ??
            `${groupDone.map((j) => getDubLanguageLabel(j.targetLanguage)).join(", ")} · zip with subtitles`
          }
        />
        <ActionRow>
          <SecondaryAction
            onClick={() => {
              setBindModalGroup(groupDone);
              setBindModalJob(groupDone[0]);
            }}
            icon={<Film size={13} aria-hidden />}
          >
            Add to video
          </SecondaryAction>
          <SecondaryAction
            onClick={() => setActiveDubJobId(null)}
            icon={<RotateCcw size={13} aria-hidden />}
          >
            Dub again
          </SecondaryAction>
        </ActionRow>
      </>
    ) : downloadJob && downloadJob.downloadUrl && stageGroup.length <= 1 ? (
      <>
        <DownloadAction
          href={downloadJob.downloadUrl}
          filename={downloadJob.fileName}
          label="Download dubbed audio"
          hint={`${getDubLanguageLabel(downloadJob.targetLanguage)} · MP3${
            downloadJob.byteLength ? ` · ${formatBytes(downloadJob.byteLength)}` : ""
          }`}
        />
        <ActionRow>
          <SecondaryAction
            onClick={() => {
              setBindModalGroup(null);
              setBindModalJob(downloadJob);
            }}
            icon={<Film size={13} aria-hidden />}
          >
            Add to video
          </SecondaryAction>
          <SecondaryAction
            onClick={() => setActiveDubJobId(null)}
            icon={<RotateCcw size={13} aria-hidden />}
          >
            Dub again
          </SecondaryAction>
        </ActionRow>
      </>
    ) : (
      <>
      <PrimaryAction
        label={media && needsSignIn ? "Sign in to dub" : (blockLabel ?? `Dub into ${targetLabel}`)}
        busyLabel={`${stepLabel || "Working"}…`}
        icon={
          media && needsSignIn ? <Lock size={18} aria-hidden /> : <Languages size={19} aria-hidden />
        }
        busy={pipelineBusy || Boolean(actionJob)}
        progress={stepPercent === null ? undefined : stepPercent / 100}
        disabled={!media || customUploadLoading || Boolean(blockLabel) || dubNeedsConsent}
        onClick={() => void handleStartDubbing()}
        hint={
          !media ? (
            "Add a video or audio file to get started"
          ) : dubRunCost === null ? (
            CREDITS_LIVE ? `${creditWord(dubPerMinute)} per minute per language` : FREE_FOR_NOW
          ) : (
            // "≈ 12 credits (2 min × 6)": per started minute, so a file a little over a minute pays for two.
            <RunCost cost={dubRunCost} estimate detail={dubDetail} />
          )
        }
      />
      {media && isSignedIn && dubCopiesVoice && !actionJob ? (
        <VoiceConsent
          checked={dubConsented}
          onChange={(on) => {
            setConsentGivenFor(on ? dubVoiceKey : null);
            if (on) setStatusError((current) => (current === VOICE_CONSENT_MESSAGE ? null : current));
          }}
          className="mt-2.5"
        />
      ) : null}
      {dubRunCredits.notice && dubRunCost !== null && !actionJob && !pipelineBusy ? (
        <CreditShortNotice cost={dubRunCost} estimate cheaper={cheaperDub} className="mt-2.5" />
      ) : null}
      {actionJob || transcribing ? (
        <ActionRow>
          <SecondaryAction
            onClick={() => {
              if (transcribing) {
                transcribeAbort.current?.abort();
                return;
              }
              if (stageGroup.length > 1) {
                if (
                  window.confirm(
                    "Cancel the languages that are not finished? They stop now; finished languages are kept.",
                  )
                ) {
                  void handleDeleteJobs(groupRunning);
                }
                return;
              }
              if (actionJob && window.confirm("Cancel this dub? It stops now and nothing of it is kept.")) {
                void handleDeleteJob(actionJob.id);
              }
            }}
            icon={<X size={13} aria-hidden />}
          >
            {transcribing ? "Stop the script" : stageGroup.length > 1 ? "Cancel the rest" : "Cancel dub"}
          </SecondaryAction>
        </ActionRow>
      ) : null}
      </>
    );

  return (
    <>
      <StudioFrame
        id="video-dubbing"
        label="Video dubbing studio"
        fill={false}
        gridClassName={`${STUDIO_GRID} lg:grid-rows-[auto_1fr]`}
      >
        {/* 1 · File in, preview, pipeline, script */}
        <StudioStage flush className={`lg:row-start-1 ${LEFT_COLUMN} ${STAGE_FILL}`}>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,audio/*,.mp4,.mov,.webm,.mkv,.avi,.m4v,.mp3,.wav,.m4a,.aac,.flac,.ogg"
            tabIndex={-1}
            aria-label="Choose a video or audio file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void ingestMediaFile(file);
            }}
            className="sr-only"
          />
          <input
            ref={captionInputRef}
            type="file"
            accept=".srt,.vtt,text/vtt"
            tabIndex={-1}
            aria-label="Choose a subtitle file"
            onChange={(e) => void handleImportCaptions(e)}
            className="sr-only"
          />

          {!media ? (
            <>
              {/* Drives the finished / problem sounds */}
              <span aria-hidden className="hidden" data-success={resultJob?.id} data-error={failedJob?.id ?? loadError ?? statusError ?? undefined} />
              <StageNotes
                className="p-3 pb-0 sm:p-4 sm:pb-0"
                failed={failedJob ? `${failedJob.error || "The dub failed."} You can try again.` : null}
                loadError={loadError}
                statusError={statusError}
                onDismiss={() => setStatusError(null)}
              />
              <Dropzone
                title="Drop a video to dub"
                description="Translate the speech into another language, in the speaker's own voice. Audio files work too."
                buttonLabel="Choose a file"
                limits="MP4, MOV, WebM, MKV, MP3, WAV, M4A and more · up to 2 hours"
                note="Your video stays on this device. Only its audio is uploaded."
                onChoose={() => fileInputRef.current?.click()}
                dragging={dragging}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void ingestMediaFile(file);
                }}
              />
            </>
          ) : (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div className={`flex min-h-0 flex-1 flex-col gap-3 py-3 sm:py-6 ${SOUND_COLUMN}`}>

              <StageNotes
                failed={failedJob ? `${failedJob.error || "The dub failed."} You can try again.` : null}
                loadError={loadError}
                statusError={statusError}
                onDismiss={() => setStatusError(null)}
              />

              {!activeDubJobId && !runningJob && !dubPickerDismissed && pickerCandidateDubs.length > 0 ? (
                <div className={`shrink-0 py-3 pl-4 pr-3 sm:pl-5 ${CARD}`}>
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <p className="text-[14px] font-medium">Preview an earlier dub with this file?</p>
                    <button
                      type="button"
                      onClick={() => setDubPickerDismissed(true)}
                      className="h-9 rounded-md px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-ink"
                    >
                      Start fresh
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {pickerCandidateDubs.slice(0, 4).map((cand) => {
                      const sameFile = cand.sourceVideoName.toLowerCase() === media.name.toLowerCase();
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => {
                            setActiveDubJobId(cand.id);
                            setPreviewTrack("dubbed");
                            setDubPickerDismissed(true);
                            if (segments.length === 0 && cand.segments.length > 0) {
                              setSegments(cand.segments);
                            }
                          }}
                          className="inline-flex min-h-[36px] max-w-full items-center gap-2 rounded-full bg-hover px-3.5 py-1.5 text-left text-[13px] transition-colors hover:bg-active max-lg:min-h-[40px]"
                        >
                          <span className="shrink-0 font-medium">{getDubLanguageLabel(cand.targetLanguage)}</span>
                          <span className="truncate text-muted">{sameFile ? "Same file" : cand.sourceVideoName}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className={`shrink-0 overflow-hidden ${CARD}`}>
              <FileRow
                flush
                className="py-0.5 sm:px-1"
                icon={
                  media.kind === "video" ? (
                    <Film size={18} strokeWidth={1.9} aria-hidden />
                  ) : (
                    <FileAudio size={18} strokeWidth={1.9} aria-hidden />
                  )
                }
                name={media.name}
                meta={[
                  media.duration ? durationText(media.duration) : null,
                  media.kind === "video" && media.width > 0 ? `${media.width} × ${media.height}` : null,
                  formatBytes(media.size),
                  detectedLangLabel ? `${detectedLangLabel} detected` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onReplace={() => fileInputRef.current?.click()}
              />
              <VideoDeck
                videoRef={videoElRef}
                src={media.url}
                kind={media.kind}
                duration={media.duration}
                peaks={mediaPeaks}
                title={media.name}
                marks={segments.map((seg) => ({ id: seg.id, start: seg.startSec, end: seg.endSec, label: seg.sourceText }))}
                onTime={setMediaCurrentSec}
                onVolume={(value) => {
                  if (syncedAudioRef.current) syncedAudioRef.current.volume = value;
                }}
                ratio={media.width > 0 && media.height > 0 ? media.width / media.height : undefined}
                controls={
                  hasPreviewControls ? (
                    <>
                      {activeDubAudioUrl && previewTrack === "dubbed" ? <AiLabel className="max-sm:order-last" /> : null}
                      {activeDubAudioUrl ? (
                        <ToolTabs
                          label="Preview audio"
                          options={[
                            { value: "original", label: "Original" },
                            {
                              value: "dubbed",
                              label: "Dubbed",
                              title: getDubLanguageLabel(
                                latestCompletedForMedia?.targetLanguage || settings.targetLanguage,
                              ),
                            },
                          ]}
                          value={previewTrack}
                          onChange={setPreviewTrack}
                        />
                      ) : null}
                      {groupDone.length > 1 && activeDubAudioUrl ? (
                        <select
                          aria-label="Dubbed language to preview"
                          value={latestCompletedForMedia?.id ?? ""}
                          onChange={(e) => {
                            setActiveDubJobId(e.target.value);
                            setPreviewTrack("dubbed");
                          }}
                          className="fb-input !h-9 !w-auto max-w-full cursor-pointer !pr-8 !text-[13px] max-lg:!h-10"
                        >
                          {groupDone.map((j) => (
                            <option key={j.id} value={j.id}>
                              {getDubLanguageLabel(j.targetLanguage)}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      {hasCaptions ? (
                        <select
                          aria-label="Preview caption language"
                          value={captionMode}
                          onChange={(e) => setCaptionMode(e.target.value as OverlayCaptionMode)}
                          className="fb-input !h-9 !w-auto max-w-full cursor-pointer !pr-8 !text-[13px] max-lg:!h-10"
                        >
                          <option value="translated">Captions: translated</option>
                          <option value="original">Captions: original</option>
                          <option value="dual">Captions: both</option>
                          <option value="off">Captions: off</option>
                        </select>
                      ) : null}
                    </>
                  ) : null
                }
                captions={
                  activeCaptionSegment && captionMode !== "off" ? (
                    <div className="max-w-[92%] rounded-lg bg-black/75 px-3.5 py-1.5 text-center text-white">
                      {(captionMode === "translated" || captionMode === "dual") && (
                        <p className="text-[clamp(14px,1.25vw,20px)] font-medium leading-snug">
                          {stripDramaTagsForSubtitles(
                            activeCaptionSegment.translatedText || activeCaptionSegment.sourceText,
                          )}
                        </p>
                      )}
                      {(captionMode === "original" || captionMode === "dual") && activeCaptionSegment.sourceText && (
                        <p
                          className={
                            captionMode === "dual"
                              ? "mt-0.5 text-[clamp(12.5px,1vw,16px)] leading-snug text-white/75"
                              : "text-[clamp(14px,1.25vw,20px)] font-medium leading-snug"
                          }
                        >
                          {stripDramaTagsForSubtitles(activeCaptionSegment.sourceText)}
                        </p>
                      )}
                    </div>
                  ) : null
                }
              >
                {activeDubAudioUrl ? <audio ref={syncedAudioRef} src={activeDubAudioUrl} preload="auto" /> : null}
              </VideoDeck>
              </div>

              {/* The steps only matter while something is happening. */}
              {runningJob || browserStage || transcribing || translating || submitting ? (
              <DubStepper
                activeStep={activeStep}
                stepsDone={stepsDone}
                label={stepLabel}
                detail={stepDetail}
                percent={stepPercent}
                title={stepTitle}
              />
              ) : null}

              {segments.length === 0 ? (
                <section
                  aria-label="Script"
                  className={`flex shrink-0 flex-wrap items-center gap-x-3 gap-y-3 p-4 sm:pl-5 ${CARD}`}
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-hover text-muted">
                    <Captions size={18} strokeWidth={1.9} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1 basis-[220px]">
                    <h3 className="text-[14px] font-semibold">
                      Script <span className="font-normal text-faint">optional</span>
                    </h3>
                    <p
                      className="mt-0.5 text-[13px] leading-snug text-muted"
                      role={scriptNotReady && runningJob ? "status" : undefined}
                    >
                      {scriptNotReady && runningJob
                        ? "The script isn\u2019t ready yet. The dub that is running is still making it."
                        : "Read and edit the words before you dub."}
                    </p>
                  </div>
                  <span className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>*]:w-full max-sm:[&>*]:justify-center">
                    <ToolText
                      onClick={() => captionInputRef.current?.click()}
                      icon={<Captions size={15} aria-hidden />}
                      className={KEY}
                    >
                      Import subtitles
                    </ToolText>
                    <ToolText
                      onClick={showScript}
                      disabled={Boolean(browserStage) || transcribing || submitting}
                      title={runningJob ? undefined : `Transcribe and translate: ${scriptCostText}`}
                      className={KEY}
                      icon={
                        transcribing ? (
                          <Loader2 size={15} className="animate-spin" aria-hidden />
                        ) : (
                          <Wand2 size={15} aria-hidden />
                        )
                      }
                    >
                      Show the script
                      {runningJob ? null : <span className="font-normal text-muted">{scriptCostText}</span>}
                    </ToolText>
                  </span>
                </section>
              ) : (
                <section aria-label="Script" className={`flex shrink-0 flex-col overflow-hidden ${CARD}`}>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pb-1 pt-3.5 sm:px-5">
                    <h3 className="text-[15px] font-semibold">
                      Script{" "}
                      <span className="fb-num pl-1 text-[13px] font-normal text-faint">
                        {segments.length} {segments.length === 1 ? "line" : "lines"}
                      </span>
                    </h3>
                    <span className="flex flex-wrap items-center gap-2">
                      {/* Starts a paid step: the price is on the key (free for a day after it was paid). */}
                      <PaidText
                        label="Translate again"
                        cost={translateCost}
                        estimate
                        onRun={() => void handleTranslateOnly()}
                        disabled={translating}
                        className={KEY}
                        icon={
                          translating ? (
                            <Loader2 size={14} className="animate-spin" aria-hidden />
                          ) : (
                            <Languages size={14} aria-hidden />
                          )
                        }
                      />
                      <ToolText
                        icon={<Plus size={14} aria-hidden />}
                        className={KEY}
                        onClick={() => {
                          const lastEnd = segments[segments.length - 1]?.endSec ?? 0;
                          const maxDur = media.duration || Math.max(lastEnd + 10, 60);
                          const startSec = Number(Math.min(Math.max(0, maxDur - 2), lastEnd + 0.2).toFixed(2));
                          const endSec = Number(Math.min(maxDur, startSec + 3).toFixed(2));
                          const newId = `seg_${Date.now().toString(36)}`;
                          focusedSegmentIdRef.current = newId;
                          setSegments((cur) => [
                            ...cur,
                            {
                              id: newId,
                              startSec,
                              endSec,
                              sourceText: "",
                              translatedText: "",
                            },
                          ]);
                        }}
                      >
                        Add a line
                      </ToolText>
                    </span>
                  </div>

                  <div
                    role="group"
                    aria-label="Add a delivery cue"
                    className="flex items-center gap-1.5 border-b border-line px-4 pb-3.5 pt-2 sm:px-5 max-lg:overflow-x-auto max-lg:[scrollbar-width:none] lg:flex-wrap"
                  >
                    <span
                      className="mr-1.5 shrink-0 text-[13px] text-muted"
                      title="Cues shape how a line is spoken. They never appear in subtitles."
                    >
                      Add a cue
                    </span>
                    {DUB_EXPRESSION_TAGS.map((t) => (
                      <button
                        key={t.tag}
                        type="button"
                        onClick={() => insertExpressionTagIntoFocused(t.tag)}
                        title={`Insert ${t.tag} into the selected line`}
                        className={`${CUE_PILL} lg:!h-7 lg:!px-2.5 lg:!text-[12.5px]`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  <div
                    aria-hidden
                    className={`hidden px-5 pb-1.5 pt-3 text-[12.5px] text-faint sm:grid ${LINE_GRID}`}
                  >
                    <span className="pl-2.5">Time</span>
                    <span className="pl-3">Original</span>
                    <span className="truncate pl-3">{targetLabel}</span>
                  </div>

                  <ol className="studio-main max-h-[min(70vh,680px)] overflow-y-auto pb-2">
                    {segments.map((seg, idx) => {
                      const live = mediaCurrentSec >= seg.startSec && mediaCurrentSec <= seg.endSec;
                      return (
                        <li
                          key={seg.id}
                          className={`relative grid gap-x-2 gap-y-1 px-4 py-1.5 transition-colors sm:px-5 max-sm:border-b max-sm:border-line max-sm:py-3 max-sm:last:border-b-0 ${LINE_GRID} ${
                            live ? "bg-hover" : ""
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2 max-sm:pr-10 sm:flex-col sm:items-start sm:gap-0">
                            <button
                              type="button"
                              title="Play from this line"
                              className="fb-num inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-md px-2.5 text-[13px] text-muted transition-colors hover:bg-active hover:text-ink max-sm:-ml-2.5 max-sm:h-10"
                              onClick={() => {
                                const el = videoElRef.current;
                                if (el) {
                                  el.currentTime = seg.startSec;
                                  void el.play().catch(() => {});
                                }
                              }}
                            >
                              <svg aria-hidden width="9" height="9" viewBox="0 0 12 12" fill="currentColor">
                                <path d="M2 .8 11 6l-9 5.2z" />
                              </svg>
                              {formatTime(seg.startSec, true)}–{formatTime(seg.endSec, true)}
                            </button>
                            {typeof seg.speaker === "number" && (
                              <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-muted sm:pl-2">
                                <VoiceFace name={`Speaker ${seg.speaker + 1}`} className="h-[18px] w-[18px] text-[10px]">
                                  {seg.speaker + 1}
                                </VoiceFace>
                                <span className="truncate">Speaker {seg.speaker + 1}</span>
                              </span>
                            )}
                          </div>

                          <textarea
                            rows={1}
                            value={seg.sourceText}
                            aria-label={`Original text, line ${idx + 1}`}
                            placeholder="Original line"
                            onChange={(e) => {
                              const val = e.target.value;
                              setSegments((cur) => cur.map((x) => (x.id === seg.id ? { ...x, sourceText: val } : x)));
                            }}
                            className={`${LINE_INPUT} border-transparent bg-transparent text-muted hover:border-line-strong focus:bg-raised focus:text-ink max-sm:!px-0`}
                          />
                          <textarea
                            rows={1}
                            value={seg.translatedText}
                            aria-label={`${targetLabel} translation, line ${idx + 1}`}
                            onFocus={() => {
                              focusedSegmentIdRef.current = seg.id;
                            }}
                            placeholder={`${targetLabel} translation`}
                            onChange={(e) => {
                              const val = e.target.value;
                              setSegments((cur) =>
                                cur.map((x) => (x.id === seg.id ? { ...x, translatedText: val } : x)),
                              );
                            }}
                            className={`${LINE_INPUT} border-line bg-raised hover:border-line-strong`}
                          />
                          <ToolIcon
                            label={`Remove segment ${idx + 1}`}
                            slot="line-remove"
                            className="max-sm:absolute max-sm:right-2 max-sm:top-3 max-sm:!h-10 max-sm:!w-10"
                            onClick={() => setSegments((cur) => cur.filter((x) => x.id !== seg.id))}
                          >
                            <Trash2 size={15} aria-hidden />
                          </ToolIcon>
                        </li>
                      );
                    })}
                  </ol>

                  <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line px-4 py-3 text-[13px] text-muted sm:px-5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="mr-0.5">Download subtitles</span>
                      <ToolText
                        className={KEY}
                        onClick={() =>
                          downloadTextBlob(
                            buildSrtFromSegments(segments, false),
                            `${media.name.replace(/\.[^/.]+$/, "")}-original.srt`,
                          )
                        }
                      >
                        Original
                      </ToolText>
                      <ToolText
                        className={KEY}
                        onClick={() =>
                          downloadTextBlob(
                            buildSrtFromSegments(segments, translatedCount > 0),
                            `${media.name.replace(/\.[^/.]+$/, "")}-${settings.targetLanguage}.srt`,
                          )
                        }
                      >
                        Translated
                      </ToolText>
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="mr-0.5">Replace this script</span>
                      <ToolText
                        onClick={() => captionInputRef.current?.click()}
                        icon={<Captions size={14} aria-hidden />}
                        className={KEY}
                      >
                        Import
                      </ToolText>
                      {/* Transcribing pays again: the price is on the key. */}
                      <PaidText
                        label="Transcribe again"
                        cost={scriptCost}
                        estimate
                        onRun={showScript}
                        disabled={Boolean(browserStage) || transcribing || submitting || Boolean(runningJob)}
                        title={runningJob ? "The dub that is running makes its own script" : undefined}
                        className={KEY}
                        icon={
                          transcribing ? (
                            <Loader2 size={14} className="animate-spin" aria-hidden />
                          ) : (
                            <Wand2 size={14} aria-hidden />
                          )
                        }
                      />
                    </span>
                  </div>
                </section>
              )}
              </div>

              {dragging ? <DropOver label="Drop to replace" /> : null}
            </div>
          )}
        </StudioStage>

        {/* 2 · Action + settings (sticky on desktop, docked on phones) */}
        <DubControls
          action={railAction}
          settings={settings}
          onChange={patchSettings}
          cast={cast}
          onCast={(next) => {
            setCast(next);
            // A change to the voices takes the consent tick back.
            if (castVoiceKey(next) !== castVoiceKey(cast)) setConsentGivenFor(null);
          }}
          savedCustomVoices={savedClones}
          scriptSpeakers={scriptSpeakers}
          onSeek={(sec) => {
            const el = videoElRef.current;
            if (!el) return;
            el.currentTime = sec;
            void el.play().catch(() => {});
          }}
        />

        {/* 3 · Everything dubbed in the last 24 hours */}
        <div className={`min-w-0 border-t border-line lg:row-start-2 ${LEFT_COLUMN}`}>
          <HistorySection
            className={`${SOUND_COLUMN} ${HISTORY_CARDS}`}
            title="Your dubs"
            label="Your dubbed audio"
            count={jobs.length}
            note={
              storage
                ? `Kept for ${storage.ttlHours} hours. Older items may be cleared sooner when space is needed.`
                : undefined
            }
          >
            {jobsLoading && jobs.length === 0 ? (
              <HistorySkeleton rows={3} />
            ) : jobs.length === 0 ? (
              isLoaded && !isSignedIn ? (
                <HistoryEmpty>
                  <span>
                    Sign in to dub and keep your tracks and subtitles here for 24 hours.{" "}
                    <button
                      type="button"
                      onClick={() => {
                        setGateAction("dub videos and keep them for 24 hours");
                        setGateOpen(true);
                      }}
                      className="font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
                    >
                      Sign in or create a free account
                    </button>
                  </span>
                </HistoryEmpty>
              ) : (
                <HistoryEmpty>Nothing here yet. Finished dubs show up in this list with their subtitles.</HistoryEmpty>
              )
            ) : (
              <HistoryList>
                {jobs.map((job) => {
                  if (job.groupId && jobs.some((j) => j.groupId === job.groupId && j.id !== job.id)) {
                    const members = jobs.filter((j) => j.groupId === job.groupId);
                    // The run is shown once, where its first listed language is.
                    if (members[0].id !== job.id) return null;
                    return (
                      <DubLanguageGroupRow
                        key={job.groupId}
                        jobs={members}
                        active={Boolean(stageJob && stageJob.groupId === job.groupId)}
                        nowMs={nowMs}
                        canPlayWithVideo={Boolean(media)}
                        statusLabel={dubStatusLabel}
                        onPlayWithVideo={(picked) => {
                          setActiveDubJobId(picked.id);
                          setPreviewTrack("dubbed");
                        }}
                        onAddToVideo={(picked) => {
                          setBindModalGroup(null);
                          setBindModalJob(picked);
                        }}
                        onAddAllToVideo={(done) => {
                          setBindModalGroup(done.length > 1 ? done : null);
                          setBindModalJob(done[0]);
                        }}
                        onDelete={(list) => {
                          const running = list.some(isDubRunning);
                          if (
                            window.confirm(
                              running
                                ? `Cancel and delete all ${list.length} languages? Nothing of them is kept.`
                                : `Delete all ${list.length} languages?`,
                            )
                          ) {
                            void handleDeleteJobs(list);
                          }
                        }}
                        onDownloadText={downloadTextBlob}
                        onEditLines={(picked) => setLineEditJobId(picked.id)}
                        zipOnStage={
                          stageJob?.groupId === job.groupId && groupRunning.length === 0 && groupDone.length > 0 && !pipelineBusy
                        }
                      />
                    );
                  }
                  const isRunning = ACTIVE_DUB_STATUSES.has(job.status);
                  const stem = job.sourceVideoName.replace(/\.[^/.]+$/, "") || "media";
                  const sourceSrt =
                    job.sourceSrtText || (job.segments.length > 0 ? buildSrtFromSegments(job.segments, false) : "");
                  const dualSrt =
                    job.dualSrtText || (job.segments.length > 0 ? buildDualSrtFromSegments(job.segments) : "");
                  const voiceName = job.voiceLabel.replace(/\s*\(20s VAD\)\s*$/i, "");

                  return (
                    <HistoryRow
                      key={job.id}
                      active={stageJob?.id === job.id}
                      thumb={
                        <HistoryThumb>
                          {isRunning ? (
                            <Loader2 size={18} className="animate-spin" aria-hidden />
                          ) : (
                            <Film size={18} aria-hidden />
                          )}
                        </HistoryThumb>
                      }
                      title={`${job.sourceVideoName} → ${getDubLanguageLabel(job.targetLanguage)}`}
                      badge={
                        job.status === "completed" ? (
                          <>
                            <GenerationExpiryBadge expiresAt={job.expiresAt} nowMs={nowMs} />
                            <AiLabel />
                          </>
                        ) : null
                      }
                      metaTitle={job.stageLabel}
                      meta={[
                        dubStatusLabel(job),
                        voiceName || null,
                        job.vadReferenceInfo
                          ? `voice sample ${formatTime(job.vadReferenceInfo.startSec, false)}–${formatTime(job.vadReferenceInfo.endSec, false)}`
                          : null,
                        formatTime(job.elapsedMs / 1000, false),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      progress={isRunning ? Math.round(job.progress) : undefined}
                      progressLabel={dubStatusLabel(job)}
                      progressTitle={job.stageLabel}
                      error={job.status === "failed" ? job.error : undefined}
                      actions={
                        <>
                          {job.status === "completed" && job.audioUrl ? (
                            <>
                              {job.videoDownloadUrl ? (
                                <HistoryButton href={job.videoDownloadUrl} icon={<Download size={14} aria-hidden />}>
                                  Saved video
                                </HistoryButton>
                              ) : null}
                              <HistoryButton
                                onClick={() => {
                                  setBindModalGroup(null);
                                  setBindModalJob(job);
                                }}
                                icon={<Film size={14} aria-hidden />}
                              >
                                Add to video
                              </HistoryButton>
                              {/* The dub on the stage already has the big download key in view. */}
                              {job.downloadUrl && !(job.id === downloadJob?.id && stageGroup.length <= 1) ? (
                                <HistoryButton
                                  href={job.downloadUrl}
                                  filename={job.fileName}
                                  icon={<Download size={14} aria-hidden />}
                                >
                                  Audio
                                </HistoryButton>
                              ) : null}
                            </>
                          ) : null}
                          <ToolIcon
                            label="Delete dubbing job"
                            slot="history-remove"
                            onClick={() => void handleDeleteJob(job.id)}
                          >
                            <Trash2 size={15} aria-hidden />
                          </ToolIcon>
                        </>
                      }
                    >
                      {job.status === "completed" && job.audioUrl ? (
                        <div className="space-y-3 px-4 pb-4">
                          <AudioPlayer
                            quiet
                            src={job.audioUrl}
                            duration={Math.max(1, job.durationSeconds)}
                            peaks={job.peaks}
                            fileName={job.fileName}
                            formatLabel={`MP3${job.byteLength ? ` · ${formatBytes(job.byteLength)}` : ""}`}
                            compact
                          />
                          <LineEditState job={job} />
                          <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
                            {media && (
                              <ToolText
                                onClick={() => {
                                  setActiveDubJobId(job.id);
                                  setPreviewTrack("dubbed");
                                }}
                                icon={<RefreshCw size={14} aria-hidden />}
                              >
                                Play with the video
                              </ToolText>
                            )}
                            {job.editable && (
                              <ToolText
                                onClick={() => setLineEditJobId(job.id)}
                                disabled={job.editing}
                                icon={<Pencil size={14} aria-hidden />}
                              >
                                Edit lines
                              </ToolText>
                            )}
                            {(job.srtText || sourceSrt || dualSrt) && <span className="ml-1">Subtitles</span>}
                            {job.srtText && (
                              <ToolText
                                title="Download translated subtitles"
                                onClick={() => downloadTextBlob(job.srtText, `${stem}-${job.targetLanguage}.srt`)}
                              >
                                Translated
                              </ToolText>
                            )}
                            {sourceSrt && (
                              <ToolText
                                title="Download original subtitles"
                                onClick={() => downloadTextBlob(sourceSrt, `${stem}-original.srt`)}
                              >
                                Original
                              </ToolText>
                            )}
                            {dualSrt && (
                              <ToolText
                                title="Download subtitles in both languages"
                                onClick={() => downloadTextBlob(dualSrt, `${stem}-dual.srt`)}
                              >
                                Both
                              </ToolText>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </HistoryRow>
                  );
                })}
              </HistoryList>
            )}
          </HistorySection>
        </div>
      </StudioFrame>

      {lineEditJob && (
        <DubLineEditor
          job={lineEditJob}
          onClose={() => setLineEditJobId(null)}
          onStarted={(updated) => {
            setJobs((cur) => cur.map((j) => (j.id === updated.id ? updated : j)));
            void credits.refresh();
          }}
          onAuthRequired={() => {
            setGateAction("voice the changed lines");
            setGateOpen(true);
          }}
          onShortfall={(short) => {
            setGateAction("voice the changed lines");
            setShortfall(short);
            setGateOpen(true);
            void credits.refresh();
          }}
        />
      )}

      <BindVideoModal
        job={bindModalJob}
        groupJobs={bindModalGroup}
        loadedVideoFile={media?.kind === "video" ? media.file : null}
        onAuthRequired={() => {
          setGateAction("save the video");
          setGateOpen(true);
        }}
        onClose={() => {
          setBindModalJob(null);
          setBindModalGroup(null);
        }}
        onDownloadText={downloadTextBlob}
        onSavedToVault={(updated) => {
          setJobs((cur) => cur.map((j) => (j.id === updated.id ? updated : j)));
        }}
      />

      <CreditGate
        open={gateOpen}
        onClose={() => {
          setGateOpen(false);
          setShortfall(null);
          setPriceAsk(null);
        }}
        shortfall={shortfall}
        priceChange={priceAsk}
        onConfirmPrice={() => {
          const ask = priceAsk;
          setPriceAsk(null);
          setGateOpen(false);
          ask?.run(ask.required);
        }}
        action={gateAction}
        cost={
          /translate/.test(gateAction)
            ? translateCost
            : /transcribe/.test(gateAction)
              ? scriptCost
              : /voice the changed|save the video|manage/.test(gateAction)
                ? null
                : dubRunCost
        }
        estimate
        file={media?.file}
        settings={settings}
      />
    </>
  );
}

function StageNotes({
  failed,
  loadError,
  statusError,
  onDismiss,
  className = "",
}: {
  failed: string | null;
  loadError: string | null;
  statusError: string | null;
  onDismiss: () => void;
  className?: string;
}) {
  if (!failed && !loadError && !statusError) return null;
  return (
    <div className={`shrink-0 space-y-2 ${className}`}>
      {failed ? <Note tone="error">{failed}</Note> : null}
      {loadError ? <Note tone="error">{loadError}</Note> : null}
      {statusError ? (
        <Note tone="error">
          {statusError}{" "}
          <button type="button" onClick={onDismiss} className="font-semibold underline underline-offset-2">
            Dismiss
          </button>
        </Note>
      ) : null}
    </div>
  );
}

const DUB_STEPS = ["Upload", "Separate", "Transcribe", "Translate", "Voices", "Mix"] as const;

/** What is happening now, one progress line, and where that is on the way. */
function DubStepper({
  activeStep,
  stepsDone,
  label,
  detail,
  percent,
  title,
}: {
  activeStep: number | null;
  stepsDone: number;
  label: string;
  detail: string;
  percent: number | null;
  title?: string;
}) {
  return (
    <div className={`shrink-0 px-4 pb-4 pt-4 sm:px-5 ${CARD}`}>
      {label ? (
        <div role="status" title={title}>
          <div className="flex items-baseline justify-between gap-3 text-[14px]">
            <span className="min-w-0 truncate font-semibold">
              {label}
              {detail ? <span className="font-normal text-muted"> · {detail}</span> : null}
            </span>
            {percent !== null ? <span className="fb-num shrink-0 font-medium">{Math.round(percent)}%</span> : null}
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-active">
            <div
              className={`h-full rounded-full bg-accent transition-[width] duration-[1200ms] ease-linear motion-reduce:transition-none ${percent === null ? "motion-safe:animate-pulse" : ""}`}
              style={{ width: percent === null ? "100%" : `${Math.max(4, Math.min(100, percent))}%` }}
            />
          </div>
        </div>
      ) : null}

      <ol className={`grid grid-cols-6 ${label ? "mt-5" : ""}`} aria-label="Dubbing steps">
        {DUB_STEPS.map((name, index) => {
          const active = activeStep === index;
          const done = !active && ((activeStep !== null && index < activeStep) || index < stepsDone);
          return (
            <li
              key={name}
              aria-current={active ? "step" : undefined}
              className={`relative flex min-w-0 flex-col items-center gap-1.5 text-center text-[12.5px] leading-[17px] ${
                active ? "font-medium text-ink" : done ? "text-muted" : "text-faint"
              }`}
            >
              {/* The way here from the step before. */}
              {index > 0 ? (
                <span
                  aria-hidden
                  className={`absolute right-[calc(50%+17px)] top-[11px] h-0.5 w-[calc(100%-34px)] rounded-full ${done || active ? "bg-ink" : "bg-line-strong"}`}
                />
              ) : null}
              <span
                aria-hidden
                className={`fb-num grid h-6 w-6 place-items-center rounded-full text-[12px] font-semibold ${
                  done
                    ? "bg-ink text-on-ink"
                    : active
                      ? "text-ink ring-2 ring-inset ring-ink"
                      : "text-faint ring-1 ring-inset ring-line-strong"
                }`}
              >
                {done ? (
                  <Check size={13} strokeWidth={3} />
                ) : active ? (
                  <Loader2 size={13} strokeWidth={2.6} className="animate-spin" />
                ) : (
                  index + 1
                )}
              </span>
              {/* On phones the line above names the step it is on. */}
              <span className="max-sm:sr-only">{name}</span>
              {done ? <span className="sr-only"> (done)</span> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
