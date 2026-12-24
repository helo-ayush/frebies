"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  AudioLines,
  Check,
  Download,
  Headphones,
  Loader2,
  Lock,
  Mic,
  Music,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import { durationText } from "@/components/billing/format";
import { minutesDetail } from "@/components/billing/rules";
import {
  CreditShortNotice,
  PaidAgainIcon,
  PaidText,
  RunCost,
  ceilingFor,
  priceAskFor,
  useCreditsBack,
  useRefreshWhenJobsEnd,
  useRunCredits,
  type PriceAsk,
} from "@/components/billing/RunCredits";
import { buttonClasses } from "@/components/ui/Button";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { HISTORY_CARDS, SOUND_CARD, SOUND_COLUMN, SoundStage } from "@/components/tool/audio/SoundStage";
import { Waveform } from "@/components/tool/audio/Waveform";
import { computePeaks, useAudioFile, type AudioItem } from "@/components/tool/audio/useAudioFile";
import { GenerationExpiryBadge } from "@/components/tool/GenerationRetentionBadge";
import {
  ActionRow,
  DownloadAction,
  FileRow,
  Note,
  PrimaryAction,
  ResultButton,
  STUDIO_GRID,
  SecondaryAction,
  StudioFrame,
  StudioStage,
  ToolIcon,
  ToolText,
} from "@/components/tool/kit";
import { Dropzone } from "@/components/tool/kit/Dropzone";
import {
  HistoryButton,
  HistoryEmpty,
  HistoryList,
  HistoryPager,
  HistoryRow,
  HistorySection,
  HistorySkeleton,
  JobBar,
} from "@/components/tool/kit/History";
import { EngineRow } from "@/components/tool/paid/EngineRow";
import { CreditGate } from "@/components/tool/paid/CreditGate";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { asFileList } from "@/lib/held-file";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { vocalJobRequest, vocalRetryRequest } from "@/lib/worker/paid-requests";
import {
  DEFAULT_VOCAL_SETTINGS,
  MIXER_PRESETS,
  formatBytes,
  formatElapsedClock,
  formatTime,
  type MixerPreset,
  type VocalJobSnapshot,
  type VocalSettings,
} from "./model";
import { VocalControls } from "./VocalControls";
import { apiFetch, newIdempotencyKey } from "@/lib/worker/client";
import { creditShortfall, errorText, isAuthRequired, readWorkerJson, type CreditShortfall } from "@/lib/worker/errors";
import { vocalCost } from "@/lib/billing/prices";

/** How the server prices a separation, for the "new price" question. */
const PRICE_REASON = "The server measured your track";

/**
 * What separating a track again costs: what its run held, while the media server still says, else the price
 * of the length the server measured. Null when the server says the run was free.
 */
function vocalJobCredits(job: VocalJobSnapshot & { credits?: { amount: number; state: string } | null }): number | null {
  if (job.credits) {
    if (job.credits.state === "free") return null;
    if (job.credits.amount > 0) return job.credits.amount;
  }
  return job.durationSec > 0 ? vocalCost({ durationSec: job.durationSec }) : null;
}

/** The engine's status. Only `state` is certain; the worker may leave the details out. */
type GpuStatusPayload = {
  state: "ready" | "booting" | "sleeping" | "error";
  warmupState?: "ready" | "loading" | "error";
  bootElapsedMs?: number;
};

const ACTIVE_STATUSES = new Set([
  "queued",
  "waiting_for_server",
  "extracting",
  "separating",
  "post_processing",
]);
const ITEMS_PER_PAGE = 5;

/** Both left-hand blocks (track, history) share the column beside the sticky rail. */
const LEFT_COLUMN = "lg:col-start-1 lg:self-stretch";
/** At least a screen tall. With the mixer open the track is one strip, so the list below moves up. */
const STAGE_FILL = "lg:min-h-[max(540px,calc(100dvh-var(--fb-bar)-var(--fb-head)))]";

function encodePcm16Wav(audioBuffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, Math.max(1, audioBuffer.numberOfChannels));
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  const dataSize = length * numChannels * 2;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i] ?? 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}

function buildDemoSongItem(): AudioItem {
  const sampleRate = 44100;
  const duration = 6;
  const totalSamples = sampleRate * duration;
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const bassNotes = [110, 130.81, 98, 123.47];
  const vocalNotes = [440, 493.88, 523.25, 440, 392, 440, 587.33, 523.25];

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const barIdx = Math.min(bassNotes.length - 1, Math.floor((t / duration) * bassNotes.length));
    const bassFreq = bassNotes[barIdx];
    const kickEnv = Math.exp(-((t % 0.5) * 14));
    const kick = Math.sin(2 * Math.PI * (55 + 70 * kickEnv) * (t % 0.5)) * kickEnv * 0.42;
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * 0.25;

    const noteIdx = Math.min(vocalNotes.length - 1, Math.floor((t / duration) * vocalNotes.length));
    const noteT = t - (noteIdx * duration) / vocalNotes.length;
    const vocalEnv = Math.min(1, noteT * 18) * Math.exp(-noteT * 0.9);
    const vFreq = vocalNotes[noteIdx] * (1 + 0.006 * Math.sin(2 * Math.PI * 5.2 * t));
    const vocal =
      (Math.sin(2 * Math.PI * vFreq * t) * 0.65 +
        Math.sin(2 * Math.PI * vFreq * 2 * t) * 0.24 +
        Math.sin(2 * Math.PI * vFreq * 3 * t) * 0.11) *
      vocalEnv *
      0.34;

    const padL = Math.sin(2 * Math.PI * bassFreq * 2 * t) * 0.1;
    const padR = Math.sin(2 * Math.PI * bassFreq * 2.5 * t) * 0.1;

    left[i] = Math.max(-0.95, Math.min(0.95, vocal + kick + bass + padL));
    right[i] = Math.max(-0.95, Math.min(0.95, vocal + kick + bass + padR));
  }

  const numChannels = 2;
  const dataSize = totalSamples * numChannels * 2;
  const wavBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuffer);
  const writeStr = (off: number, s: string) => {
    for (let j = 0; j < s.length; j++) view.setUint8(off + j, s.charCodeAt(j));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let off = 44;
  for (let i = 0; i < totalSamples; i++) {
    view.setInt16(off, Math.round(left[i] * 32767), true);
    view.setInt16(off + 2, Math.round(right[i] * 32767), true);
    off += 4;
  }

  const blob = new Blob([wavBuffer], { type: "audio/wav" });
  const file = new File([blob], "demo-vocal-synth-mix.wav", { type: "audio/wav" });
  const peaks = computePeaks(left);

  return {
    id: `demo_${Date.now()}`,
    file,
    url: URL.createObjectURL(blob),
    name: file.name,
    size: file.size,
    duration,
    sampleRate,
    channels: 2,
    peaks,
    channelPeaks: [peaks, computePeaks(right)],
    decoding: false,
  };
}

export function VocalRemoverStudio({ maxSizeMB }: { maxSizeMB: number }) {
  const { isSignedIn, isLoaded } = useAuthSession();
  const audioFile = useAudioFile({ maxSizeMB, maxDurationMin: 30 });

  const [settings, setSettings] = useState<VocalSettings>(DEFAULT_VOCAL_SETTINGS);
  const [demoItem, setDemoItem] = useState<AudioItem | null>(null);
  const demoUrlRef = useRef<string | null>(null);

  const [gpuStatus, setGpuStatus] = useState<GpuStatusPayload | null>(null);
  const [jobs, setJobs] = useState<VocalJobSnapshot[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [wakingGpu, setWakingGpu] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showCreditGate, setShowCreditGate] = useState(false);
  /** The worker said 402: shown in the gate with both numbers. Nothing is sent again by itself. */
  const [shortfall, setShortfall] = useState<CreditShortfall | null>(null);
  /** The worker said 409: the run costs more than shown. It goes again only from the gate's "Run it". */
  const [priceAsk, setPriceAsk] = useState<PriceAsk | null>(null);
  const credits = useCredits();
  /** The job started from exactly this track and these settings. */
  const [lastRun, setLastRun] = useState<{ id: string; key: string } | null>(null);

  const [mixerJobId, setMixerJobId] = useState<string | null>(null);
  const [vocalsGain, setVocalsGain] = useState(1.0);
  const [instGain, setInstGain] = useState(1.0);
  const [vocalsMuted, setVocalsMuted] = useState(false);
  const [instMuted, setInstMuted] = useState(false);
  const [vocalsSolo, setVocalsSolo] = useState(false);
  const [instSolo, setInstSolo] = useState(false);

  const [mixerLoading, setMixerLoading] = useState(false);
  const [mixerPlaying, setMixerPlaying] = useState(false);
  const [mixerDuration, setMixerDuration] = useState(0);
  const [mixerCurrentTime, setMixerCurrentTime] = useState(0);
  const [exportingMix, setExportingMix] = useState(false);

  const [page, setPage] = useState(1);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Synchronized Web Audio Mixer refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const vocalsBufRef = useRef<AudioBuffer | null>(null);
  const instBufRef = useRef<AudioBuffer | null>(null);
  const vocalsGainNodeRef = useRef<GainNode | null>(null);
  const instGainNodeRef = useRef<GainNode | null>(null);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const playStartCtxTimeRef = useRef<number>(0);
  const playOffsetRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const loadedMixerUrlsRef = useRef<string>("");

  const stagedAudio = audioFile.item ?? demoItem;

  useHeldFile(stagedAudio?.file ?? null, (file, held) => {
    if (held && typeof held === "object") setSettings((current) => ({ ...current, ...(held as VocalSettings) }));
    audioFile.accept(asFileList(file));
  });

  // Top of the stage: where the newest job and the mixer appear.
  const stageTopRef = useRef<HTMLDivElement>(null);
  const scrollToStageTop = useCallback(() => {
    requestAnimationFrame(() => {
      stageTopRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }, []);

  useEffect(() => {
    return () => {
      if (demoUrlRef.current) URL.revokeObjectURL(demoUrlRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      activeSourcesRef.current.forEach((s) => {
        try {
          s.stop();
        } catch {
          // Ignore stop race
        }
      });
      void audioCtxRef.current?.close();
    };
  }, []);

  useEffect(() => {
    if (audioFile.item && demoUrlRef.current) {
      URL.revokeObjectURL(demoUrlRef.current);
      demoUrlRef.current = null;
      setDemoItem(null);
    }
  }, [audioFile.item]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const hasActiveJobs = useMemo(
    () => jobs.some((job) => ACTIVE_STATUSES.has(job.status)),
    [jobs],
  );

  const fetchStatus = useCallback(async (force = false) => {
    // The engine is only asked about by someone who can use it.
    if (!isSignedIn) return;
    try {
      const res = await apiFetch(`/api/audio/vocal/status${force ? "?force=1" : ""}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { status?: GpuStatusPayload };
      if (data.status?.state) setGpuStatus(data.status);
    } catch {
      // Ignore transient status polling error
    }
  }, [isSignedIn]);

  const fetchJobs = useCallback(async () => {
    if (!isSignedIn) {
      setJobs([]);
      return;
    }
    try {
      const res = await apiFetch("/api/audio/vocal/jobs", { cache: "no-store" });
      if (res.status === 401 || !res.ok) return;
      const data = (await res.json()) as {
        jobs?: VocalJobSnapshot[];
        status?: GpuStatusPayload;
      };
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs);
      }
      if (data.status?.state) setGpuStatus(data.status);
    } catch {
      // Ignore transient polling error
    }
  }, [isSignedIn]);

  useEffect(() => {
    if (!isLoaded) return;
    if (isSignedIn) {
      void fetchStatus(false);
      setLoadingJobs(true);
      void fetchJobs().finally(() => setLoadingJobs(false));
    } else {
      setJobs([]);
      setGpuStatus(null);
      setLoadingJobs(false);
    }
  }, [fetchStatus, fetchJobs, isLoaded, isSignedIn]);

  useEffect(() => {
    // Signed out, nothing is polled: the engine is not theirs to watch.
    if (!isSignedIn) return;
    const intervalMs = hasActiveJobs ? 1000 : gpuStatus?.state === "booting" ? 4000 : 25000;
    const timer = window.setInterval(() => {
      void fetchJobs();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [fetchJobs, gpuStatus?.state, hasActiveJobs, isSignedIn]);

  const mixerJob = useMemo(() => {
    if (mixerJobId) {
      return jobs.find((j) => j.id === mixerJobId && j.status === "completed") ?? null;
    }
    return null;
  }, [jobs, mixerJobId]);

  const effectiveVocalsGain = useMemo(() => {
    if (vocalsMuted) return 0;
    if (instSolo && !vocalsSolo) return 0;
    return vocalsGain;
  }, [instSolo, vocalsGain, vocalsMuted, vocalsSolo]);

  const effectiveInstGain = useMemo(() => {
    if (instMuted) return 0;
    if (vocalsSolo && !instSolo) return 0;
    return instGain;
  }, [instGain, instMuted, instSolo, vocalsSolo]);

  // Apply live gain slider/mute/solo changes immediately during playback
  useEffect(() => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    if (vocalsGainNodeRef.current) {
      vocalsGainNodeRef.current.gain.setTargetAtTime(effectiveVocalsGain, ctx.currentTime, 0.015);
    }
    if (instGainNodeRef.current) {
      instGainNodeRef.current.gain.setTargetAtTime(effectiveInstGain, ctx.currentTime, 0.015);
    }
  }, [effectiveVocalsGain, effectiveInstGain]);

  const stopMixerPlayback = useCallback((resetOffset = false) => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {
        // Already ended
      }
    });
    activeSourcesRef.current = [];

    if (resetOffset) {
      playOffsetRef.current = 0;
      setMixerCurrentTime(0);
    } else if (audioCtxRef.current) {
      const elapsed = audioCtxRef.current.currentTime - playStartCtxTimeRef.current;
      playOffsetRef.current = Math.min(mixerDuration, Math.max(0, playOffsetRef.current + elapsed));
      setMixerCurrentTime(playOffsetRef.current);
    }
    setMixerPlaying(false);
  }, [mixerDuration]);

  // Load selected job stems into Web Audio buffers
  const ensureMixerBuffers = useCallback(async (job: VocalJobSnapshot): Promise<boolean> => {
    const urlKey = `${job.vocalsUrl || ""}|${job.instrumentalUrl || ""}`;
    if (loadedMixerUrlsRef.current === urlKey && (vocalsBufRef.current || instBufRef.current)) {
      return true;
    }

    setMixerLoading(true);
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = audioCtxRef.current ?? new AudioCtx();
      audioCtxRef.current = ctx;

      const decodeOptional = async (url: string | null) => {
        if (!url) return null;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Failed loading stem (HTTP ${res.status})`);
        const arr = await res.arrayBuffer();
        return ctx.decodeAudioData(arr);
      };

      const [vBuf, iBuf] = await Promise.all([
        decodeOptional(job.vocalsUrl),
        decodeOptional(job.instrumentalUrl),
      ]);

      vocalsBufRef.current = vBuf;
      instBufRef.current = iBuf;
      loadedMixerUrlsRef.current = urlKey;
      const dur = Math.max(vBuf?.duration ?? 0, iBuf?.duration ?? 0, job.durationSec || 0);
      setMixerDuration(dur);
      playOffsetRef.current = 0;
      setMixerCurrentTime(0);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not load stems into mixer.");
      return false;
    } finally {
      setMixerLoading(false);
    }
  }, []);

  const startMixerPlayback = useCallback(
    async (job: VocalJobSnapshot, startAtSec?: number) => {
      const ok = await ensureMixerBuffers(job);
      if (!ok) return;
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      if (ctx.state === "suspended") {
        await ctx.resume();
      }

      stopMixerPlayback(false);
      const offset = Math.max(
        0,
        Math.min(
          Math.max(vocalsBufRef.current?.duration ?? 0, instBufRef.current?.duration ?? 0) - 0.02,
          startAtSec ?? playOffsetRef.current,
        ),
      );
      playOffsetRef.current = Number.isFinite(offset) ? offset : 0;

      const newSources: AudioBufferSourceNode[] = [];
      if (vocalsBufRef.current) {
        const src = ctx.createBufferSource();
        src.buffer = vocalsBufRef.current;
        const gainNode = ctx.createGain();
        gainNode.gain.value = effectiveVocalsGain;
        src.connect(gainNode).connect(ctx.destination);
        vocalsGainNodeRef.current = gainNode;
        src.start(0, playOffsetRef.current);
        newSources.push(src);
      }
      if (instBufRef.current) {
        const src = ctx.createBufferSource();
        src.buffer = instBufRef.current;
        const gainNode = ctx.createGain();
        gainNode.gain.value = effectiveInstGain;
        src.connect(gainNode).connect(ctx.destination);
        instGainNodeRef.current = gainNode;
        src.start(0, playOffsetRef.current);
        newSources.push(src);
      }

      activeSourcesRef.current = newSources;
      playStartCtxTimeRef.current = ctx.currentTime;
      setMixerPlaying(true);

      const dur = Math.max(
        vocalsBufRef.current?.duration ?? 0,
        instBufRef.current?.duration ?? 0,
        0.1,
      );

      const tick = () => {
        if (!audioCtxRef.current) return;
        const pos = playOffsetRef.current + (audioCtxRef.current.currentTime - playStartCtxTimeRef.current);
        if (pos >= dur) {
          stopMixerPlayback(true);
          return;
        }
        setMixerCurrentTime(pos);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [effectiveInstGain, effectiveVocalsGain, ensureMixerBuffers, stopMixerPlayback],
  );

  function openJobInMixer(job: VocalJobSnapshot) {
    stopMixerPlayback(true);
    loadedMixerUrlsRef.current = "";
    vocalsBufRef.current = null;
    instBufRef.current = null;
    setVocalsGain(1.0);
    setInstGain(1.0);
    setVocalsMuted(false);
    setInstMuted(false);
    setVocalsSolo(false);
    setInstSolo(false);
    setMixerJobId(job.id);
    setMixerDuration(job.durationSec || 0);
    void ensureMixerBuffers(job);
  }

  function applyMixerPreset(preset: MixerPreset) {
    setVocalsGain(preset.vocalsGain);
    setInstGain(preset.instrumentalGain);
    setVocalsMuted(preset.vocalsMuted);
    setInstMuted(preset.instrumentalMuted);
    setVocalsSolo(false);
    setInstSolo(false);
  }

  async function handleExportCustomMix() {
    if (!mixerJob) return;
    setExportingMix(true);
    setErrorMsg(null);
    try {
      const ok = await ensureMixerBuffers(mixerJob);
      if (!ok) return;
      const vBuf = vocalsBufRef.current;
      const iBuf = instBufRef.current;
      const refBuf = vBuf || iBuf;
      if (!refBuf) throw new Error("No decoded audio stems loaded.");

      const channels = Math.max(vBuf?.numberOfChannels ?? 1, iBuf?.numberOfChannels ?? 1);
      const sampleRate = refBuf.sampleRate;
      const totalFrames = Math.max(vBuf?.length ?? 0, iBuf?.length ?? 0);

      const offline = new OfflineAudioContext(channels, totalFrames, sampleRate);
      if (vBuf && effectiveVocalsGain > 0) {
        const src = offline.createBufferSource();
        src.buffer = vBuf;
        const g = offline.createGain();
        g.gain.value = effectiveVocalsGain;
        src.connect(g).connect(offline.destination);
        src.start(0);
      }
      if (iBuf && effectiveInstGain > 0) {
        const src = offline.createBufferSource();
        src.buffer = iBuf;
        const g = offline.createGain();
        g.gain.value = effectiveInstGain;
        src.connect(g).connect(offline.destination);
        src.start(0);
      }

      const rendered = await offline.startRendering();
      const wavBlob = encodePcm16Wav(rendered);
      const url = URL.createObjectURL(wavBlob);
      const anchor = document.createElement("a");
      anchor.href = url;
      const base = mixerJob.sourceFileName.replace(/\.[^/.]+$/, "");
      anchor.download = `${base}_custom_mix.wav`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not render custom WAV mix.");
    } finally {
      setExportingMix(false);
    }
  }

  function handlePatch(patch: Partial<VocalSettings>) {
    setSettings((cur) => ({ ...cur, ...patch }));
  }

  function handlePickAudio(event: ChangeEvent<HTMLInputElement>) {
    setErrorMsg(null);
    audioFile.onPick(event);
  }

  function handleDropAudio(event: DragEvent<HTMLDivElement>) {
    setErrorMsg(null);
    audioFile.onDrop(event);
  }

  function handleLoadDemoSong() {
    setErrorMsg(null);
    audioFile.clear();
    const demo = buildDemoSongItem();
    if (demoUrlRef.current) URL.revokeObjectURL(demoUrlRef.current);
    demoUrlRef.current = demo.url;
    setDemoItem(demo);
  }

  async function handleWakeGpu() {
    if (!isSignedIn) {
      setShowCreditGate(true);
      return;
    }
    setWakingGpu(true);
    try {
      const res = await apiFetch("/api/audio/vocal/status", { method: "POST" });
      const data = await readWorkerJson<{ status?: GpuStatusPayload }>(res);
      if (data.status?.state) setGpuStatus(data.status);
    } catch (err) {
      if (isAuthRequired(err)) setShowCreditGate(true);
      else setErrorMsg(errorText(err, "Could not wake the engine. Try again."));
    } finally {
      setWakingGpu(false);
    }
  }

  const runKey = stagedAudio ? `${stagedAudio.id}:${JSON.stringify(settings)}` : "";
  const lastJob = lastRun && lastRun.key === runKey ? (jobs.find((job) => job.id === lastRun.id) ?? null) : null;
  const runningJob = lastJob && ACTIVE_STATUSES.has(lastJob.status) ? lastJob : null;
  const finishedJob =
    lastJob && lastJob.status === "completed" && (lastJob.vocalsDownloadUrl || lastJob.instrumentalDownloadUrl)
      ? lastJob
      : null;

  /**
   * Separates the track on the stage. `confirmed` is the price the person said yes to after the server asked
   * for more (409); otherwise the ceiling is the price on screen.
   */
  async function handleSubmitJob(confirmed?: number) {
    if (!stagedAudio || runningJob) return;
    if (!isSignedIn) {
      setShowCreditGate(true);
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    // One key per click: a resent request still starts one job.
    const idempotencyKey = newIdempotencyKey();
    const ceiling = confirmed ?? ceilingFor(runCost);

    try {
      const request = vocalJobRequest({ file: stagedAudio.file, settings }, { maxCredits: ceiling, idempotencyKey });
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{ job?: VocalJobSnapshot }>(res);
      const job = data.job;
      if (!job) throw new Error("Could not submit separation job.");

      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      setLastRun({ id: job.id, key: runKey });
      setPage(1);
      // The queued track shows its progress at the top of the stage.
      scrollToStageTop();
      void fetchJobs();
      // The run's credits are held now.
      void credits.refresh();
    } catch (err) {
      const ask = priceAskFor(err, ceiling, (next) => void handleSubmitJob(next), PRICE_REASON);
      const short = creditShortfall(err);
      if (ask) {
        setPriceAsk(ask);
        setShowCreditGate(true);
      } else if (short) {
        setShortfall(short);
        setShowCreditGate(true);
        void credits.refresh();
      } else if (isAuthRequired(err)) setShowCreditGate(true);
      else setErrorMsg(errorText(err, "Could not submit separation job."));
    } finally {
      setSubmitting(false);
    }
  }

  /** Separates a track again as a new job, for `ceiling` at most: the price its key showed, or one said yes to. */
  async function handleRetryJob(id: string, ceiling: number) {
    if (!isSignedIn) {
      setShowCreditGate(true);
      return;
    }
    setErrorMsg(null);
    try {
      const request = vocalRetryRequest(id, { maxCredits: ceiling, idempotencyKey: newIdempotencyKey() });
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{ job?: VocalJobSnapshot }>(res);
      const job = data.job;
      if (!job) throw new Error("Could not retry vocal separation job.");
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      setPage(1);
      void credits.refresh();
    } catch (err) {
      const ask = priceAskFor(err, ceiling, (next) => void handleRetryJob(id, next), PRICE_REASON);
      const short = creditShortfall(err);
      if (ask) {
        setPriceAsk(ask);
        setShowCreditGate(true);
      } else if (short) {
        setShortfall(short);
        setShowCreditGate(true);
        void credits.refresh();
      } else if (isAuthRequired(err)) setShowCreditGate(true);
      else setErrorMsg(errorText(err, "Could not retry vocal separation job."));
    }
  }

  async function handleDeleteJob(id: string) {
    try {
      const res = await apiFetch(`/api/audio/vocal/jobs/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      await readWorkerJson<Record<string, unknown>>(res);
    } catch (err) {
      if (isAuthRequired(err)) setShowCreditGate(true);
      else setErrorMsg(errorText(err, "Cannot delete job right now."));
      return;
    }
    if (mixerJobId === id) {
      stopMixerPlayback(true);
      setMixerJobId(null);
    }
    setJobs((prev) => prev.filter((j) => j.id !== id));
  }

  const totalPages = Math.max(1, Math.ceil(jobs.length / ITEMS_PER_PAGE));
  const safePage = Math.min(page, totalPages);
  const pagedJobs = jobs.slice((safePage - 1) * ITEMS_PER_PAGE, safePage * ITEMS_PER_PAGE);

  const signedOut = isLoaded && !isSignedIn;
  // A finished or failed separation settles its credits: read the balance again.
  useRefreshWhenJobsEnd(jobs, (job) => ACTIVE_STATUSES.has(job.status));
  /** What this track costs, from its decoded length (the worker measures it again, so "≈"). */
  const trackSec = stagedAudio?.duration ?? 0;
  const runCost = trackSec > 0 ? vocalCost({ durationSec: trackSec }) : null;
  /** Credits a failed separation is giving back that the balance on screen doesn't show yet. */
  const creditsBackFor = useCreditsBack(jobs, (job) => job.status === "failed");
  const runCredits = useRunCredits(
    runCost,
    trackSec > 0 ? vocalCost({ durationSec: Math.max(0, trackSec - 1.5) }) : null,
    creditsBackFor(jobs[0]),
  );
  const blockLabel = stagedAudio && !signedOut ? runCredits.blockLabel : null;
  /** "2 min × 2": a track a little over a minute pays for two started minutes, so say so. */
  const costDetail = trackSec > 0 ? minutesDetail(trackSec, vocalCost({ durationSec: 60 })) : null;
  const latestJob = jobs[0] ?? null;
  const mixerProgress = mixerDuration ? mixerCurrentTime / mixerDuration : 0;

  const stagedMeta = stagedAudio
    ? [
        stagedAudio.duration > 0 ? durationText(stagedAudio.duration) : null,
        stagedAudio.sampleRate > 0 ? `${Math.round(stagedAudio.sampleRate / 100) / 10} kHz` : null,
        stagedAudio.channels > 0 ? (stagedAudio.channels > 1 ? "Stereo" : "Mono") : null,
        formatBytes(stagedAudio.size),
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  function seekMixer(fraction: number) {
    const next = Math.min(1, Math.max(0, fraction)) * (mixerDuration || 0);
    playOffsetRef.current = next;
    setMixerCurrentTime(next);
    if (mixerPlaying && mixerJob) void startMixerPlayback(mixerJob, next);
  }

  /** Opening the mixer from the history list brings it into view at the top. */
  function showMixer(job: VocalJobSnapshot) {
    openJobInMixer(job);
    scrollToStageTop();
  }

  /** The newest job while it runs, or why it failed. */
  const jobPanel = latestJob ? (
    ACTIVE_STATUSES.has(latestJob.status) ? (
      <div className={`p-4 sm:px-5 ${SOUND_CARD}`}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 truncate text-[14px] font-medium">{latestJob.sourceFileName}</p>
          <span className="fb-num shrink-0 text-[13px] text-faint">
            {formatElapsedClock(nowMs - latestJob.createdAt)}
          </span>
        </div>
        <JobBar className="mt-2.5" value={latestJob.progress} label={latestJob.stageLabel || "Separation progress"} />
        <div className="mt-2 flex items-baseline justify-between gap-3 text-[13px] text-muted">
          <span className="min-w-0 truncate">{latestJob.stageLabel}</span>
          <span className="fb-num shrink-0">{Math.round(latestJob.progress)}%</span>
        </div>
      </div>
    ) : latestJob.status === "failed" ? (
      <Note tone="error">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="min-w-0 flex-1 basis-[200px] break-words">
            {latestJob.sourceFileName}: {latestJob.error || "Vocal separation failed."}
          </span>
          {/* A new paid run, with its price on the key. */}
          <PaidText
            label="Try again"
            cost={vocalJobCredits(latestJob)}
            back={creditsBackFor(latestJob)}
            onRun={() => void handleRetryJob(latestJob.id, ceilingFor(vocalJobCredits(latestJob)))}
            icon={<RotateCcw size={14} aria-hidden />}
          />
        </span>
      </Note>
    ) : null
  ) : null;

  const mixerPanel = mixerJob ? (
    <section aria-label="Stem mixer" className={`fb-unfold pb-4 ${SOUND_CARD}`}>
      <div className="flex min-h-[64px] items-center gap-2 border-b border-line py-2.5 pl-4 pr-2 sm:pl-5 sm:pr-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold leading-5">Mixer</h2>
          <p className="truncate text-[13px] text-muted">{mixerJob.sourceFileName}</p>
        </div>
        <ToolText
          disabled={exportingMix || mixerLoading}
          onClick={() => void handleExportCustomMix()}
          icon={
            exportingMix ? (
              <Loader2 size={15} className="animate-spin" aria-hidden />
            ) : (
              <Download size={15} aria-hidden />
            )
          }
          className="!h-9"
        >
          Export mix (WAV)
        </ToolText>
        <ToolIcon
          label="Close mixer"
          onClick={() => {
            stopMixerPlayback(true);
            setMixerJobId(null);
          }}
        >
          <X size={17} aria-hidden />
        </ToolIcon>
      </div>

      {/* One strip per stem */}
      <div className="pt-3">
      {mixerJob.vocalsUrl ? (
        <MixerStrip
          label="Vocals"
          icon={<Mic size={16} aria-hidden />}
          peaks={mixerJob.vocalsPeaks}
          progress={mixerProgress}
          onSeek={seekMixer}
          muted={vocalsMuted}
          solo={vocalsSolo}
          onToggleMute={() => setVocalsMuted((m) => !m)}
          onToggleSolo={() => setVocalsSolo((value) => !value)}
          gain={vocalsGain}
          effectiveGain={effectiveVocalsGain}
          onGain={setVocalsGain}
        />
      ) : null}
      {mixerJob.instrumentalUrl ? (
        <MixerStrip
          label="Instrumental"
          icon={<Music size={16} aria-hidden />}
          peaks={mixerJob.instrumentalPeaks}
          progress={mixerProgress}
          onSeek={seekMixer}
          muted={instMuted}
          solo={instSolo}
          onToggleMute={() => setInstMuted((m) => !m)}
          onToggleSolo={() => setInstSolo((value) => !value)}
          gain={instGain}
          effectiveGain={effectiveInstGain}
          onGain={setInstGain}
        />
      ) : null}

      </div>

      {/* Transport */}
      <div className="mt-2 flex items-center gap-4 px-4 sm:px-5">
        <button
          type="button"
          data-sound="none"
          disabled={mixerLoading}
          data-playing={mixerPlaying || undefined}
          onClick={() => {
            if (mixerPlaying) {
              stopMixerPlayback(false);
            } else {
              void startMixerPlayback(mixerJob);
            }
          }}
          aria-label={mixerPlaying ? "Pause mixer" : "Play mixed stems"}
          className="fb-play h-12 w-12 shrink-0"
        >
          {mixerLoading ? (
            <Loader2 size={17} className="animate-spin" aria-hidden />
          ) : mixerPlaying ? (
            <svg aria-hidden width="16" height="16" viewBox="0 0 12 12" fill="currentColor">
              <path d="M2 1h3v10H2zM7 1h3v10H7z" />
            </svg>
          ) : (
            <svg aria-hidden width="16" height="16" viewBox="0 0 12 12" fill="currentColor">
              <path d="M3 .8 11 6l-8 5.2z" />
            </svg>
          )}
        </button>
        <input
          type="range"
          aria-label="Mixer position"
          min={0}
          max={Math.max(0.1, mixerDuration || 1)}
          step={0.05}
          value={mixerCurrentTime}
          onChange={(e) => seekMixer(Number(e.target.value) / Math.max(0.1, mixerDuration || 1))}
          className="range fb-deck-range min-w-0 flex-1"
          style={fillStyle(mixerProgress)}
        />
        <span className="fb-num shrink-0 text-[13px]">
          <span className="font-medium">{formatTime(mixerCurrentTime)}</span>
          <span className="text-faint"> / {formatTime(mixerDuration)}</span>
        </span>
      </div>
      <div role="group" aria-label="Mix presets" className="mt-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] sm:flex-wrap sm:px-5">
        {MIXER_PRESETS.map((preset) => {
          const active =
            !vocalsSolo &&
            !instSolo &&
            preset.vocalsGain === vocalsGain &&
            preset.instrumentalGain === instGain &&
            preset.vocalsMuted === vocalsMuted &&
            preset.instrumentalMuted === instMuted;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => applyMixerPreset(preset)}
              className={`h-8 shrink-0 whitespace-nowrap rounded-full border px-3 text-[13px] font-medium transition-colors max-lg:h-10 max-lg:px-3.5 ${
                active ? "border-ink bg-active text-ink" : "border-line-strong bg-raised text-muted hover:text-ink"
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
    </section>
  ) : null;

  return (
    <>
      <StudioFrame
        id="vocal-remover"
        label="Vocal remover studio"
        fill={false}
        gridClassName={`${STUDIO_GRID} lg:grid-rows-[auto_1fr]`}
      >
        {/* ============================================================ */}
        {/* 1 · Track in, newest result, mixer                            */}
        {/* ============================================================ */}
        <StudioStage flush className={`lg:row-start-1 ${LEFT_COLUMN} ${mixerJob ? "" : STAGE_FILL}`}>
          <div ref={stageTopRef} aria-hidden className="h-0 scroll-mt-24" />

          <input
            ref={audioFile.inputRef}
            type="file"
            accept="audio/*,video/mp4,video/webm,.mp3,.wav,.m4a,.ogg,.flac"
            tabIndex={-1}
            aria-label="Choose an audio file"
            className="sr-only"
            onChange={handlePickAudio}
          />

          {/* Drives the finished / problem sounds */}
          <span aria-hidden className="hidden" data-success={finishedJob?.id} data-error={errorMsg ?? audioFile.error ?? undefined} />
          {audioFile.error ? <Note tone="error" className="m-3 shrink-0">{audioFile.error}</Note> : null}
          {errorMsg ? <Note tone="error" className="m-3 shrink-0">{errorMsg}</Note> : null}

          {!stagedAudio && (jobPanel || mixerPanel) ? (
            <div className={`shrink-0 space-y-3 pt-3 sm:pt-6 ${SOUND_COLUMN}`}>
              {jobPanel}
              {mixerPanel}
            </div>
          ) : null}

          {!stagedAudio ? (
            <Dropzone
              title="Drop a song to split it"
              description="Get the vocals and the instrumental as two separate tracks you can play, rebalance and download."
              buttonLabel="Choose audio"
              limits={`MP3, WAV, M4A or OGG · up to ${maxSizeMB} MB · 30 minutes`}
              note="Stems stay in your account for 24 hours."
              onChoose={audioFile.openPicker}
              dragging={audioFile.dragging}
              onDragOver={audioFile.onDragOver}
              onDragLeave={audioFile.onDragLeave}
              onDrop={handleDropAudio}
            >
              <ToolText onClick={handleLoadDemoSong}>Try a 6-second demo</ToolText>
            </Dropzone>
          ) : (
            <SoundStage
              dragging={audioFile.dragging}
              onDragOver={audioFile.onDragOver}
              onDragLeave={audioFile.onDragLeave}
              onDrop={handleDropAudio}
            >
              {jobPanel}
              {mixerPanel}
              <div className={`${mixerJob ? "pb-1.5" : ""} ${SOUND_CARD}`}>
                <FileRow
                  flush
                  className="rounded-t-2xl pt-1.5 sm:px-1"
                  icon={<Music size={18} strokeWidth={1.9} aria-hidden />}
                  name={stagedAudio.name}
                  meta={stagedMeta}
                  onReplace={audioFile.openPicker}
                  onRemove={() => {
                    audioFile.clear();
                    setDemoItem(null);
                  }}
                />
                <AudioPlayer
                  key={mixerJob ? "strip" : "full"}
                  src={stagedAudio.url}
                  duration={stagedAudio.duration}
                  peaks={stagedAudio.peaks}
                  fileName={stagedAudio.name}
                  compact={Boolean(mixerJob)}
                  flush
                  quiet={Boolean(mixerJob)}
                  className={mixerJob ? "sm:px-1.5" : ""}
                />
                {mixerJob ? null : <StemsRow settings={settings} finished={Boolean(finishedJob)} />}
              </div>
            </SoundStage>
          )}
        </StudioStage>

        {/* ============================================================ */}
        {/* 2 · Action + settings (sticky on desktop, docked on phones)   */}
        {/* ============================================================ */}
        <StudioRail
          sticky
          label="Separation settings"
          className="lg:col-start-2 lg:row-span-2 lg:row-start-1"
          action={
            finishedJob ? (
              <StemDownloads
                job={finishedJob}
                onMixer={mixerJobId === finishedJob.id ? null : () => showMixer(finishedJob)}
              />
            ) : (
              <>
              <PrimaryAction
                label={stagedAudio && signedOut ? "Sign in to separate" : (blockLabel ?? "Separate vocals")}
                busyLabel={runningJob ? "Separating…" : "Uploading…"}
                progress={runningJob ? runningJob.progress / 100 : undefined}
                icon={
                  stagedAudio && signedOut ? (
                    <Lock aria-hidden />
                  ) : (
                    <AudioLines aria-hidden />
                  )
                }
                busy={submitting || Boolean(runningJob)}
                disabled={!stagedAudio || Boolean(blockLabel)}
                onClick={() => void handleSubmitJob()}
                hint={
                  stagedAudio ? (
                    <>
                      <RunCost
                        cost={runCost}
                        estimate
                        detail={costDetail}
                        fallback={`${vocalCost({ durationSec: 60 })} credits per minute`}
                      />
                      {gpuStatus?.state === "booting" ? (
                        <>
                          <span aria-hidden>·</span>
                          <span className="tabular-nums">
                            engine starting
                            {gpuStatus.bootElapsedMs ? ` ${formatElapsedClock(gpuStatus.bootElapsedMs)}` : "…"}
                          </span>
                        </>
                      ) : null}
                    </>
                  ) : (
                    "Add a track to get started"
                  )
                }
              />
              {runCredits.notice && runCost !== null && !runningJob && !submitting ? (
                <CreditShortNotice cost={runCost} estimate className="mt-2.5" />
              ) : null}
              </>
            )
          }
        >
          <VocalControls
            settings={settings}
            onPatch={handlePatch}
            onReset={() => setSettings(DEFAULT_VOCAL_SETTINGS)}
            disabled={submitting}
          />

          <EngineStatus
            status={gpuStatus}
            signedOut={signedOut}
            waking={wakingGpu}
            onWake={() => void handleWakeGpu()}
            onRefresh={() => void fetchStatus(true)}
            onSignIn={() => setShowCreditGate(true)}
          />
        </StudioRail>

        {/* ============================================================ */}
        {/* 3 · Everything separated in the last 24 hours                 */}
        {/* ============================================================ */}
        <div className={`min-w-0 border-t border-line lg:row-start-2 ${LEFT_COLUMN}`}>
          <HistorySection
            className={`${SOUND_COLUMN} ${HISTORY_CARDS}`}
            title="Your tracks"
            label="Your separated tracks"
            count={jobs.length}
            note="Stems are kept for 24 hours. Older ones can be cleared sooner if space runs out."
            pager={
              jobs.length > ITEMS_PER_PAGE ? <HistoryPager page={safePage} pages={totalPages} onPage={setPage} /> : null
            }
          >
            {!isLoaded ? (
              <HistorySkeleton rows={3} />
            ) : !isSignedIn ? (
              <HistoryEmpty>
                <span>
                  Sign in to separate tracks and find your stems here.{" "}
                  <button
                    type="button"
                    onClick={() => setShowCreditGate(true)}
                    className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
                  >
                    Sign in or create a free account
                  </button>
                </span>
              </HistoryEmpty>
            ) : loadingJobs && jobs.length === 0 ? (
              <HistorySkeleton rows={3} />
            ) : jobs.length === 0 ? (
              <HistoryEmpty>
                Nothing separated yet. Finished tracks appear here with a player and a download for each stem.
              </HistoryEmpty>
            ) : (
              <HistoryList>
                {pagedJobs.map((job) => {
                  const isRunning = ACTIVE_STATUSES.has(job.status);
                  const isFailed = job.status === "failed";
                  const elapsed = isRunning ? nowMs - job.createdAt : job.elapsedMs;

                  return (
                    <HistoryRow
                      key={job.id}
                      active={mixerJobId === job.id}
                      title={job.sourceFileName}
                      badge={
                        job.status === "completed" ? (
                          <GenerationExpiryBadge expiresAt={job.expiresAt} nowMs={nowMs} />
                        ) : null
                      }
                      meta={[
                        job.durationSec > 0 ? formatTime(job.durationSec) : null,
                        job.format === "mp3" ? `MP3 ${job.bitrate} kbps` : "WAV",
                        `${Math.round(job.sampleRate / 100) / 10} kHz`,
                        isRunning ? formatElapsedClock(elapsed) : null,
                        job.modelLabel,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      progress={isRunning ? Math.round(job.progress) : undefined}
                      progressLabel={job.stageLabel}
                      error={isFailed ? job.error || "Vocal separation failed." : undefined}
                      actions={
                        <>
                          {job.status === "completed" && (job.vocalsUrl || job.instrumentalUrl) ? (
                            <HistoryButton
                              onClick={() => showMixer(job)}
                              icon={<SlidersHorizontal size={14} aria-hidden />}
                            >
                              Mixer
                            </HistoryButton>
                          ) : null}
                          {!isRunning ? (
                            <>
                              {/* A new paid run: it asks first, with its price. */}
                              <PaidAgainIcon
                                label={`Separate ${job.sourceFileName} again`}
                                title={`Separate ${job.sourceFileName} again?`}
                                cost={vocalJobCredits(job)}
                                back={creditsBackFor(job)}
                                onRun={() => void handleRetryJob(job.id, ceilingFor(vocalJobCredits(job)))}
                              >
                                <RotateCcw size={15} aria-hidden />
                              </PaidAgainIcon>
                              <ToolIcon
                                label={`Delete ${job.sourceFileName}`}
                                slot="history-remove"
                                onClick={() => void handleDeleteJob(job.id)}
                              >
                                <Trash2 size={15} aria-hidden />
                              </ToolIcon>
                            </>
                          ) : null}
                        </>
                      }
                    >
                      {!isRunning && !isFailed ? (
                        <div className="grid gap-2.5 px-3 pb-3 sm:px-4 sm:pb-4 xl:grid-cols-2">
                          {job.vocalsUrl ? (
                            <StemBlock
                              label="Vocals"
                              icon={<Mic size={15} aria-hidden />}
                              url={job.vocalsUrl}
                              downloadUrl={job.vocalsDownloadUrl}
                              fileName={job.vocalsFileName}
                              byteLength={job.vocalsByteLength}
                              peaks={job.vocalsPeaks}
                              duration={job.durationSec || 1}
                            />
                          ) : null}

                          {job.instrumentalUrl ? (
                            <StemBlock
                              label="Instrumental"
                              icon={<Music size={15} aria-hidden />}
                              url={job.instrumentalUrl}
                              downloadUrl={job.instrumentalDownloadUrl}
                              fileName={job.instrumentalFileName}
                              byteLength={job.instrumentalByteLength}
                              peaks={job.instrumentalPeaks}
                              duration={job.durationSec || 1}
                            />
                          ) : null}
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

      <CreditGate
        open={showCreditGate}
        onClose={() => {
          setShowCreditGate(false);
          setShortfall(null);
          setPriceAsk(null);
        }}
        shortfall={shortfall}
        priceChange={priceAsk}
        onConfirmPrice={() => {
          const ask = priceAsk;
          setPriceAsk(null);
          setShowCreditGate(false);
          ask?.run(ask.required);
        }}
        action="separate vocals"
        cost={runCost}
        estimate
        file={stagedAudio?.file}
        settings={settings}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Presentational pieces                                               */
/* ------------------------------------------------------------------ */

/** The run button once the loaded track is split: one key per stem. */
function StemDownloads({ job, onMixer }: { job: VocalJobSnapshot; onMixer: (() => void) | null }) {
  const vocals = job.vocalsDownloadUrl
    ? { href: job.vocalsDownloadUrl, filename: job.vocalsFileName ?? undefined, bytes: job.vocalsByteLength }
    : null;
  const instrumental = job.instrumentalDownloadUrl
    ? { href: job.instrumentalDownloadUrl, filename: job.instrumentalFileName ?? undefined, bytes: job.instrumentalByteLength }
    : null;
  const first = vocals ?? instrumental;
  if (!first) return null;
  return (
    <>
      <DownloadAction
        label={vocals ? "Download vocals" : "Download instrumental"}
        href={first.href}
        filename={first.filename}
        hint={[job.format.toUpperCase(), first.bytes ? formatBytes(first.bytes) : null].filter(Boolean).join(" · ")}
      />
      <ActionRow>
        {vocals && instrumental ? (
          <a
            href={instrumental.href}
            download={instrumental.filename}
            className={buttonClasses("secondary", "md", "!h-10 px-3")}
          >
            <Download size={14} aria-hidden />
            <span className="truncate">Instrumental</span>
          </a>
        ) : null}
        {onMixer ? (
          <SecondaryAction onClick={onMixer} icon={<SlidersHorizontal size={14} aria-hidden />}>
            Open mixer
          </SecondaryAction>
        ) : null}
      </ActionRow>
    </>
  );
}

/** Sets the filled part of a `.range` input. */
function fillStyle(fraction: number): CSSProperties {
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 10;
  return { "--fill": `${percent}%` } as CSSProperties;
}

/** One stem in the mixer: mute / solo, its waveform and a volume fader. */
function MixerStrip({
  label,
  icon,
  peaks,
  progress,
  onSeek,
  muted,
  solo,
  onToggleMute,
  onToggleSolo,
  gain,
  effectiveGain,
  onGain,
}: {
  label: string;
  icon: ReactNode;
  peaks: number[];
  progress: number;
  onSeek: (fraction: number) => void;
  muted: boolean;
  solo: boolean;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  gain: number;
  effectiveGain: number;
  onGain: (gain: number) => void;
}) {
  const name = label.toLowerCase();
  const key =
    "inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors max-lg:h-10";
  const look = (on: boolean) => (on ? "bg-active text-ink" : "text-muted hover:bg-hover hover:text-ink");
  const silent = effectiveGain === 0;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 sm:px-5">
      <div className={`flex w-[116px] items-center gap-2.5 max-sm:flex-1 ${silent ? "text-faint" : ""}`}>
        <span className="text-muted">{icon}</span>
        <span className="text-[14px] font-medium">{label}</span>
      </div>
      <div className="-ml-1 flex shrink-0 gap-0.5">
        <button
          type="button"
          aria-pressed={muted}
          aria-label={`Mute ${name}`}
          onClick={onToggleMute}
          className={`${key} ${look(muted)}`}
        >
          {muted ? <VolumeX size={15} aria-hidden /> : <Volume2 size={15} aria-hidden />}
          Mute
        </button>
        <button
          type="button"
          aria-pressed={solo}
          aria-label={`Solo ${name}`}
          title={`Hear only the ${name}`}
          onClick={onToggleSolo}
          className={`${key} ${look(solo)}`}
        >
          <Headphones size={15} aria-hidden />
          Solo
        </button>
      </div>
      <Waveform
        peaks={peaks}
        progress={progress}
        onSeek={onSeek}
        className={`!w-auto h-12 min-w-[140px] flex-1 transition-opacity max-sm:basis-full ${silent ? "opacity-40" : ""}`}
      />
      <div className="flex w-[170px] shrink-0 items-center gap-2 max-sm:h-10 max-sm:w-full">
        <input
          type="range"
          aria-label={`${label} volume`}
          min={0}
          max={150}
          step={5}
          value={Math.round(gain * 100)}
          onChange={(e) => onGain(Number(e.target.value) / 100)}
          className="range fb-deck-range min-w-0 flex-1"
          style={fillStyle(gain / 1.5)}
        />
        <span className="fb-num w-11 shrink-0 text-right text-[13px] text-muted">{Math.round(effectiveGain * 100)}%</span>
      </div>
    </div>
  );
}

/** What the track above turns into, as picked in the settings. */
function StemsRow({ settings, finished }: { settings: VocalSettings; finished: boolean }) {
  const kind = settings.format === "mp3" ? `MP3 · ${settings.bitrate} kbps` : "WAV · lossless";
  const stems = [
    { on: settings.stems !== "instrumental", name: "Vocals", Icon: Mic },
    { on: settings.stems !== "vocals", name: "Instrumental", Icon: Music },
  ];
  return (
    <ul aria-label="What you get" className="grid grid-cols-2 border-t border-line">
      {stems.map(({ on, name, Icon }, index) => (
        <li
          key={name}
          className={`flex min-w-0 items-center gap-3 px-4 py-3.5 transition-opacity duration-200 sm:px-6 ${
            index > 0 ? "border-l border-line" : ""
          } ${on ? "" : "opacity-45"}`}
        >
          {finished && on ? (
            <span className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full bg-success-soft text-success">
              <Check size={12} strokeWidth={3} aria-hidden />
            </span>
          ) : (
            <Icon size={18} strokeWidth={1.9} className="shrink-0 text-muted" aria-hidden />
          )}
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-medium">{name}</span>
            <span className="fb-num block truncate text-[12.5px] text-muted">{on ? kind : "Not included"}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One finished stem in the history list: its name, a download and the player. */
function StemBlock({
  label,
  icon,
  url,
  downloadUrl,
  fileName,
  byteLength,
  peaks,
  duration,
}: {
  label: string;
  icon: ReactNode;
  url: string;
  downloadUrl: string | null;
  fileName: string | null;
  byteLength: number | null;
  peaks: number[];
  duration: number;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-raised">
      <div className="flex items-center justify-between gap-2 pl-3.5 pr-2 pt-2">
        <span className="inline-flex min-w-0 items-center gap-2 text-[13.5px] font-medium [&>svg]:text-muted">
          {icon}
          {label}
        </span>
        {downloadUrl ? (
          <HistoryButton
            href={downloadUrl}
            filename={fileName ?? undefined}
            label={`Download ${label.toLowerCase()}`}
            icon={<Download size={14} aria-hidden />}
          >
            {byteLength ? formatBytes(byteLength) : "Download"}
          </HistoryButton>
        ) : null}
      </div>
      <AudioPlayer
        src={url}
        duration={duration}
        peaks={peaks}
        fileName={fileName ?? label}
        compact
        flush
        quiet
      />
    </div>
  );
}

/** Whether the separation engine is awake, with the manual wake / refresh. */
function EngineStatus({
  status,
  signedOut,
  waking,
  onWake,
  onRefresh,
  onSignIn,
}: {
  status: GpuStatusPayload | null;
  signedOut: boolean;
  waking: boolean;
  onWake: () => void;
  onRefresh: () => void;
  onSignIn: () => void;
}) {
  if (signedOut) {
    return (
      <EngineRow
        state="asleep"
        label="Sign in to start the engine."
        actionLabel="Sign in"
        onAction={onSignIn}
        icon={<Lock size={14} aria-hidden />}
      />
    );
  }
  const state = status?.state;
  const asleep = Boolean(status) && state !== "ready";
  return (
    <EngineRow
      state={state === "ready" ? "ready" : state === "booting" ? "booting" : state === "error" ? "error" : "asleep"}
      label={
        state === "ready"
          ? "Engine ready"
          : state === "booting"
            ? status?.bootElapsedMs
              ? `Engine starting · ${formatElapsedClock(status.bootElapsedMs)}`
              : "Engine starting…"
            : "Engine asleep. It wakes when you start."
      }
      actionLabel={asleep ? "Wake now" : "Refresh"}
      onAction={asleep ? onWake : onRefresh}
      busy={waking}
      icon={asleep ? <Zap size={14} aria-hidden /> : <RefreshCw size={14} aria-hidden />}
    />
  );
}
