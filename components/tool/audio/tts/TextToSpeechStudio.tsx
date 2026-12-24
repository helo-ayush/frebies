"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  AudioLines,
  ChevronRight,
  Download,
  Loader2,
  Lock,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { HISTORY_CARDS, SOUND_COLUMN, VoiceFace } from "@/components/tool/audio/SoundStage";
import { formatBytes, formatTime } from "@/components/tool/audio/format";
import { GenerationExpiryBadge } from "@/components/tool/GenerationRetentionBadge";
import {
  ActionRow,
  DownloadAction,
  Note,
  PrimaryAction,
  STUDIO_GRID,
  STUDIO_HEIGHT,
  SecondaryAction,
  StageFoot,
  StudioFrame,
  StudioStage,
  ToolIcon,
  ToolText,
} from "@/components/tool/kit";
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
import { CreditGate } from "@/components/tool/paid/CreditGate";
import { AiLabel } from "@/components/tool/paid/AiLabel";
import { VoiceConsent, consentFor } from "@/components/tool/paid/VoiceConsent";
import { useCredits } from "@/components/billing/CreditsProvider";
import {
  CreditShortNotice,
  FREE_FOR_NOW,
  PaidText,
  RunCost,
  againLabel,
  ceilingFor,
  priceAskFor,
  useCreditsBack,
  useRefreshWhenJobsEnd,
  useRunCredits,
  type PriceAsk,
} from "@/components/billing/RunCredits";
import { ttsCost } from "@/lib/billing/prices";
import { CREDITS_LIVE } from "@/lib/site/business";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import type { PoolStatusSnapshot, TtsJobSnapshot } from "@/lib/audio/tts-manager";
import type { GenerationStorageStats } from "@/lib/storage/generation-store";
import {
  CueBar,
  MoodPanel,
  OutputPanel,
  SettingsTabs,
  TabPanel,
  VoicePanel,
  type SettingsTab,
} from "./TtsControls";
import { VoiceClonePanel } from "./VoiceClonePanel";
import {
  DEFAULT_TTS_SETTINGS,
  SAMPLE_SCRIPT,
  TTS_LANGUAGES,
  TTS_MAX_CHARS,
  TTS_STYLES,
  VOICES,
  estimateSpeechSeconds,
  formatElapsedClock,
  voiceMeta,
  type SavedCustomVoice,
  type TtsSettings,
  type VoiceId,
} from "./model";

const PRESET_VOICE_NAMES = new Set(VOICES.map((voice) => voice.name));

/**
 * What trying a failed voiceover again costs: what its run held, while the media server still says, else the
 * price of its characters (with the cloned-voice extra when its voice isn't one of the studio voices).
 */
function ttsJobCredits(job: TtsJobSnapshot): number | null {
  if (job.credits) {
    if (job.credits.state === "free") return null;
    if (job.credits.amount > 0) return job.credits.amount;
  }
  if (!job.charCount) return null;
  return ttsCost({ characters: job.charCount, customVoice: !PRESET_VOICE_NAMES.has(job.voiceName) });
}
import { loadSavedClonedVoices, persistSavedClonedVoices } from "./voice-clone-utils";
import { apiFetch, newIdempotencyKey } from "@/lib/worker/client";
import {
  VOICE_CONSENT_MESSAGE,
  creditShortfall,
  errorText,
  isAuthRequired,
  readWorkerJson,
  type CreditShortfall,
} from "@/lib/worker/errors";
import { ttsJobRequest, ttsRetryRequest } from "@/lib/worker/paid-requests";

/** How the server prices a voiceover, for the "new price" question. */
const PRICE_REASON = "The server counted your script";

const ACTIVE_STATUSES = new Set([
  "queued",
  "waiting_for_server",
  "synthesizing",
  "processing_audio",
]);

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function friendlyJobStage(job: TtsJobSnapshot): string {
  switch (job.status) {
    case "waiting_for_server":
      return "Getting things ready…";
    case "queued":
      return job.queuePosition && job.queuePosition > 1
        ? `Waiting in line (#${job.queuePosition})…`
        : "Getting things ready…";
    case "synthesizing":
      return job.chunksTotal > 1
        ? `Generating part ${Math.min(job.chunksTotal, job.chunksDone + 1)} of ${job.chunksTotal}…`
        : "Generating your audio…";
    case "processing_audio":
      return `Finishing ${job.format.toUpperCase()} audio file…`;
    case "completed":
      return "Ready to play and download";
    case "failed":
      return "Generation failed";
  }
}

/** The voice pool's status. The worker may send only a coarse state, so every detail is optional. */
type PoolStatus = Partial<Omit<PoolStatusSnapshot, "poolState">> & {
  poolState?: PoolStatusSnapshot["poolState"];
  state?: PoolStatusSnapshot["poolState"];
};

function friendlyJobError(raw: string | null | undefined): string {
  if (!raw) return "Could not create this voice clip. Please try again.";
  if (
    /<html|<!doctype|AudioTTS|ModelScope|Gradio|Tengine|nginx|gateway|HTTP 50[0-4]|\b(studio|server|worker|gpu|space|backend)\b/i.test(
      raw,
    )
  ) {
    return "Generation timed out before finishing. Please click Try again.";
  }
  return raw;
}

const DRAFT_SCRIPT_STORAGE_KEY = "frebies.tts.draftScript.v1";

/** The script keeps a readable line length on wide screens, and everything under it lines up with it. */
const WRITING_PAD = "px-[max(clamp(16px,3.2vw,44px),calc((100%-760px)/2))]";

/** Both left-hand blocks (script, history) share the column beside the sticky rail. */
const LEFT_COLUMN = "lg:col-start-1 lg:self-stretch";

export function TextToSpeechStudio() {
  const { isLoaded, isSignedIn, user } = useAuthSession();
  const ownerUserId = isSignedIn ? user?.id ?? null : null;

  const [text, setText] = useState("");
  const [gateOpen, setGateOpen] = useState(false);
  /** The worker said 402: shown in the gate with both numbers. Nothing is sent again by itself. */
  const [shortfall, setShortfall] = useState<CreditShortfall | null>(null);
  /** The worker said 409: the run costs more than shown. It goes again only from the gate's "Run it". */
  const [priceAsk, setPriceAsk] = useState<PriceAsk | null>(null);
  /** The cloned voice the consent box was ticked for: picking another voice takes the tick back. */
  const [consentGivenFor, setConsentGivenFor] = useState<string | null>(null);
  const creditsState = useCredits();
  /** The job started from exactly this script and these settings. */
  const [lastRun, setLastRun] = useState<{ id: string; key: string } | null>(null);
  const [settings, setSettings] = useState<TtsSettings>(DEFAULT_TTS_SETTINGS);
  const [savedClones, setSavedClones] = useState<SavedCustomVoice[]>([]);
  const [activeCloneId, setActiveCloneId] = useState<string | null>(null);
  const [clonerOpen, setClonerOpen] = useState(false);

  const customVoice = useMemo(
    () => savedClones.find((entry) => entry.id === activeCloneId) ?? null,
    [savedClones, activeCloneId],
  );
  /** A cloned voice copies someone's voice: a run with it needs the consent box ticked for this very voice. */
  const copiesVoice = Boolean(customVoice);
  const voiceConsented = consentFor(consentGivenFor, customVoice?.id ?? null);

  // Settings panel
  const [activeTab, setActiveTab] = useState<SettingsTab>("voice");

  const [pool, setPool] = useState<PoolStatus | null>(null);
  const [jobs, setJobs] = useState<TtsJobSnapshot[]>([]);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [storage, setStorage] = useState<GenerationStorageStats | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [submitting, setSubmitting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const prevOwnerIdRef = useRef<string | null | undefined>(undefined);
  const draftHydratedRef = useRef(false);
  const deletedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (draftHydratedRef.current) return;
    draftHydratedRef.current = true;
    try {
      const savedDraft = window.sessionStorage.getItem(DRAFT_SCRIPT_STORAGE_KEY);
      if (savedDraft) setText(savedDraft);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    if (!draftHydratedRef.current) return;
    try {
      if (text.trim()) {
        window.sessionStorage.setItem(DRAFT_SCRIPT_STORAGE_KEY, text);
      } else {
        window.sessionStorage.removeItem(DRAFT_SCRIPT_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, [text]);

  const patch = useCallback((next: Partial<TtsSettings>) => {
    setSettings((prev) => ({ ...prev, ...next }));
  }, []);

  const handleSaveClone = useCallback(
    (voice: SavedCustomVoice) => {
      if (!ownerUserId) {
        setGateOpen(true);
        return;
      }
      setSavedClones((prev) => {
        const next = [voice, ...prev.filter((item) => item.id !== voice.id)].slice(0, 4);
        persistSavedClonedVoices(next, ownerUserId);
        return next;
      });
      setActiveCloneId(voice.id);
      setClonerOpen(false);
    },
    [ownerUserId],
  );

  const handleDeleteClone = useCallback(
    (id: string) => {
      setSavedClones((prev) => {
        const next = prev.filter((item) => item.id !== id);
        if (ownerUserId) {
          persistSavedClonedVoices(next, ownerUserId);
        }
        return next;
      });
      setActiveCloneId((prev) => (prev === id ? null : prev));
    },
    [ownerUserId],
  );

  const applySync = useCallback(
    (
      nextPool: PoolStatus | null | undefined,
      nextJobs: TtsJobSnapshot[] | null | undefined,
      nextStorage?: GenerationStorageStats | null,
    ) => {
      if (!mountedRef.current) return;
      const now = Date.now();
      if (nextPool) setPool(nextPool);
      // A reply without a job list leaves the list as it is.
      const listed = Array.isArray(nextJobs) ? nextJobs : null;
      if (listed) setJobs((prev) => {
        const byId = new Map<string, TtsJobSnapshot>();
        for (const j of listed) {
          if (!deletedIdsRef.current.has(j.id)) {
            byId.set(j.id, j);
          }
        }
        for (const p of prev) {
          if (
            ACTIVE_STATUSES.has(p.status) &&
            !deletedIdsRef.current.has(p.id) &&
            !byId.has(p.id) &&
            now - p.createdAt < 25 * 60 * 1000
          ) {
            byId.set(p.id, p);
          }
        }
        return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
      });
      setJobsLoading(false);
      if (nextStorage !== undefined) {
        setStorage(nextStorage);
      }
      setLastSyncAt(now);
      setNowMs(now);
    },
    [],
  );

  useEffect(() => {
    if (!ownerUserId) return;
    try {
      const key = `frebies:tts-active:${ownerUserId}`;
      const active = jobs.filter((j) => ACTIVE_STATUSES.has(j.status));
      if (active.length > 0) {
        window.sessionStorage.setItem(key, JSON.stringify(active));
      } else {
        window.sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [jobs, ownerUserId]);

  const fetchStatus = useCallback(
    async (opts?: { wake?: boolean; force?: boolean }) => {
      const qs = new URLSearchParams();
      if (opts?.wake) qs.set("wake", "1");
      if (opts?.force) qs.set("force", "1");
      const query = qs.toString();
      const url = `/api/audio/tts/status${query ? `?${query}` : ""}`;
      const res = await apiFetch(url, { cache: "no-store" });
      const data = await readWorkerJson<{
        pool?: PoolStatus;
        jobs?: TtsJobSnapshot[];
        storage?: GenerationStorageStats | null;
      }>(res);
      applySync(data.pool, data.jobs, data.storage);
      return data;
    },
    [applySync],
  );

  // Sync user-scoped workspace & auto-wake only when an authenticated session is active
  useEffect(() => {
    mountedRef.current = true;
    if (!isLoaded) return;

    if (prevOwnerIdRef.current !== ownerUserId) {
      prevOwnerIdRef.current = ownerUserId;
      deletedIdsRef.current.clear();
      setCurrentPage(1);
      setStorage(null);
      setSubmitError(null);
      setActiveCloneId(null);
      setClonerOpen(false);
      setSavedClones(loadSavedClonedVoices(ownerUserId));

      let cachedActive: TtsJobSnapshot[] = [];
      if (ownerUserId) {
        try {
          const raw = window.sessionStorage.getItem(`frebies:tts-active:${ownerUserId}`);
          if (raw) {
            const parsed = JSON.parse(raw) as TtsJobSnapshot[];
            if (Array.isArray(parsed)) {
              cachedActive = parsed.filter(
                (j) => j?.id && ACTIVE_STATUSES.has(j.status) && Date.now() - j.createdAt < 25 * 60 * 1000,
              );
            }
          }
        } catch {
          // ignore
        }
      }
      setJobs(cachedActive);
      setJobsLoading(Boolean(isSignedIn));
    }

    // Signed out, the worker is not asked at all: there is nothing of theirs to show.
    if (!isSignedIn) {
      setPool(null);
      setJobsLoading(false);
    } else {
      fetchStatus({ wake: true }).catch((err) => {
        if (!mountedRef.current) return;
        setJobsLoading(false);
        if (isAuthRequired(err)) return;
        setSubmitError(friendlyJobError(errorText(err, "Could not load the voice tool. Please try again.")));
      });
    }
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [isLoaded, isSignedIn, ownerUserId, fetchStatus]);

  const hasActiveJobs = useMemo(
    () => jobs.some((job) => ACTIVE_STATUSES.has(job.status)),
    [jobs],
  );

  const poolState = pool?.poolState ?? pool?.state;
  const isBooting =
    Boolean(isSignedIn) &&
    (poolState === "booting" ||
      (pool?.bootingCount ?? 0) > 0 ||
      jobs.some((job) => job.status === "waiting_for_server"));

  // Adaptive polling while signed in: fast during generation/boot, relaxed when idle
  useEffect(() => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    if (!isLoaded || !isSignedIn) return;
    const intervalMs = hasActiveJobs || isBooting ? 2500 : 12000;
    pollTimerRef.current = setTimeout(() => {
      fetchStatus({ wake: false }).catch(() => {
        // Keep last state until next check
      });
    }, intervalMs);

    return () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [isLoaded, isSignedIn, pool, jobs, hasActiveJobs, isBooting, fetchStatus]);

  const hasExpiringSoon = useMemo(
    () =>
      jobs.some(
        (job) => job.expiresAt !== null && job.expiresAt > nowMs && job.expiresAt - nowMs <= 120_000,
      ),
    [jobs, nowMs],
  );

  // Smooth tick for elapsed boot timer, active clocks, and 24h remaining countdown badges
  useEffect(() => {
    if (!hasActiveJobs && !isBooting && jobs.length === 0) return;
    const stepMs = hasActiveJobs || isBooting || hasExpiringSoon ? 1000 : 30_000;
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, stepMs);
    return () => clearInterval(id);
  }, [hasActiveJobs, isBooting, hasExpiringSoon, jobs.length]);

  const driftMs = Math.max(0, nowMs - lastSyncAt);
  const poolBootMs = pool?.bootElapsedMs ?? 0;
  const displayBootElapsedMs = pool && (poolBootMs > 0 || isBooting) ? poolBootMs + driftMs : 0;

  const trimmed = text.trim();
  const charCount = text.length;
  const wordCount = countWords(text);
  const hasText = trimmed.length > 0;
  const overLimit = charCount > TTS_MAX_CHARS;
  const estSeconds = estimateSpeechSeconds(text, settings.speed);

  const readyCount = pool?.readyCount ?? (poolState === "ready" ? 1 : 0);

  const voiceLabel = customVoice ? customVoice.name : voiceMeta(settings.voice).name;
  const langLabel =
    TTS_LANGUAGES.find((l) => l.value === settings.language)?.label ?? settings.language;
  const styleLabel = TTS_STYLES.find((s) => s.value === settings.style)?.label ?? settings.style;

  const insertExpressionTag = useCallback((tag: string) => {
    const el = textareaRef.current;
    setText((prev) => {
      if (!el) {
        return prev.trim() ? `${prev.trimEnd()} ${tag} ` : `${tag} `;
      }
      const start = el.selectionStart ?? prev.length;
      const end = el.selectionEnd ?? start;
      const before = prev.slice(0, start);
      const after = prev.slice(end);
      const prefix = before.length > 0 && !/\s$/.test(before) ? " " : "";
      const suffix = after.length === 0 || !/^\s/.test(after) ? " " : "";
      const next = `${before}${prefix}${tag}${suffix}${after}`;
      requestAnimationFrame(() => {
        el.focus();
        const cursor = before.length + prefix.length + tag.length + suffix.length;
        el.setSelectionRange(cursor, cursor);
      });
      return next;
    });
  }, []);

  const openSettings = useCallback((tab: SettingsTab) => {
    setActiveTab(tab);
    requestAnimationFrame(() => {
      document.getElementById("tts-settings-panel")?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    });
  }, []);

  const scrollToResults = () => {
    requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  const runKey = JSON.stringify([trimmed, settings, customVoice?.name ?? null]);
  const lastJob = lastRun && lastRun.key === runKey ? (jobs.find((job) => job.id === lastRun.id) ?? null) : null;
  const runningJob = lastJob && ACTIVE_STATUSES.has(lastJob.status) ? lastJob : null;
  const finishedJob = lastJob && lastJob.status === "completed" && lastJob.downloadUrl ? lastJob : null;

  /**
   * A new voiceover of the script. `confirmed` is the price the person said yes to after the server asked for
   * more (409); otherwise the ceiling is the price on screen. A cloned voice goes only with the consent tick.
   */
  const handleGenerate = async (confirmed?: number) => {
    if (!isLoaded || runningJob) return;
    if (!isSignedIn) {
      setGateOpen(true);
      return;
    }
    if (!hasText || overLimit || submitting) return;
    if (copiesVoice && !voiceConsented) {
      // Ctrl + Enter gets here too: the box next to the button has to be ticked first.
      setSubmitError(VOICE_CONSENT_MESSAGE);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    // One key per click: a resent request still starts one job.
    const idempotencyKey = newIdempotencyKey();
    const ceiling = confirmed ?? ceilingFor(runCost);

    try {
      const request = ttsJobRequest(
        {
          text: trimmed,
          voice: settings.voice,
          language: settings.language,
          style: settings.style,
          speed: settings.speed,
          pitch: settings.pitch,
          format: settings.format,
          bitrate: settings.bitrate,
          metadata: settings.metadata,
          paragraphPauses: settings.paragraphPauses,
          emphasizeNumbers: settings.emphasizeNumbers,
          temperature: settings.temperature,
          topP: settings.topP,
          preferredStudio: settings.preferredStudio,
          customVoice: customVoice
            ? {
                name: customVoice.name,
                audioBase64: customVoice.audioBase64,
                text: customVoice.text,
              }
            : null,
        },
        { voiceConsent: copiesVoice && voiceConsented },
        { maxCredits: ceiling, idempotencyKey },
      );
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{
        job?: TtsJobSnapshot;
        pool?: PoolStatus;
        storage?: GenerationStorageStats;
      }>(res);
      const job = data.job;
      if (!job) throw new Error("Could not generate audio.");

      setCurrentPage(1);
      setLastRun({ id: job.id, key: runKey });
      const nextJobs = [job, ...jobs.filter((j) => j.id !== job.id)];
      if (data.pool) {
        applySync(data.pool, nextJobs, data.storage);
      } else {
        setJobs(nextJobs);
        if (data.storage) setStorage(data.storage);
      }
      scrollToResults();
      // The run's credits are held now.
      void creditsState.refresh();
    } catch (err) {
      const ask = priceAskFor(err, ceiling, (next) => void handlersRef.current.generate(next), PRICE_REASON);
      const short = creditShortfall(err);
      if (ask) {
        setPriceAsk(ask);
        setGateOpen(true);
      } else if (short) {
        setShortfall(short);
        setGateOpen(true);
        void creditsState.refresh();
      } else if (isAuthRequired(err)) setGateOpen(true);
      else setSubmitError(errorText(err, "Could not generate audio."));
    } finally {
      setSubmitting(false);
    }
  };

  /** Tries a voiceover again as a new job, for `ceiling` at most: the price its key showed, or one said yes to. */
  const handleRetry = async (jobId: string, ceiling: number) => {
    if (!isSignedIn) {
      setGateOpen(true);
      return;
    }
    setRetryingId(jobId);
    setSubmitError(null);
    try {
      const request = ttsRetryRequest(jobId, { maxCredits: ceiling, idempotencyKey: newIdempotencyKey() });
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{
        job?: TtsJobSnapshot;
        pool?: PoolStatus;
        storage?: GenerationStorageStats;
      }>(res);
      const job = data.job;
      if (!job) throw new Error("Retry failed.");
      const nextJobs = [job, ...jobs.filter((j) => j.id !== job.id)];
      if (data.pool) {
        applySync(data.pool, nextJobs, data.storage);
      } else {
        setJobs(nextJobs);
        if (data.storage) setStorage(data.storage);
      }
      void creditsState.refresh();
    } catch (err) {
      const ask = priceAskFor(err, ceiling, (next) => void handlersRef.current.retry(jobId, next), PRICE_REASON);
      const short = creditShortfall(err);
      if (ask) {
        setPriceAsk(ask);
        setGateOpen(true);
      } else if (short) {
        setShortfall(short);
        setGateOpen(true);
        void creditsState.refresh();
      } else if (isAuthRequired(err)) setGateOpen(true);
      else setSubmitError(errorText(err, "Retry failed."));
    } finally {
      setRetryingId(null);
    }
  };
  /** The newest handlers, for a run said yes to from the gate (their job list is the one on screen then). */
  const handlersRef = useRef({ generate: handleGenerate, retry: handleRetry });
  handlersRef.current = { generate: handleGenerate, retry: handleRetry };

  const handleDeleteJob = async (jobId: string) => {
    if (!isSignedIn) {
      setGateOpen(true);
      return;
    }
    setDeletingId(jobId);
    try {
      const res = await apiFetch(`/api/audio/tts/jobs/${encodeURIComponent(jobId)}`, {
        method: "DELETE",
      });
      const data = await readWorkerJson<{ storage?: GenerationStorageStats }>(res);
      deletedIdsRef.current.add(jobId);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      if (data.storage) setStorage(data.storage);
    } catch (err) {
      if (isAuthRequired(err)) setGateOpen(true);
      else setSubmitError(errorText(err, "Could not delete this clip. Try again."));
    } finally {
      setDeletingId(null);
    }
  };

  const handleEditorKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void handleGenerate();
    }
  };

  const queueing = isBooting && readyCount === 0;

  const signedOut = isLoaded && !isSignedIn;
  /** What this script costs: the worker counts the same trimmed characters, so the number is exact. */
  const runCost = ttsCost({ characters: trimmed.length, customVoice: Boolean(customVoice) });
  /** Credits a failed voiceover is giving back that the balance on screen doesn't show yet. */
  const creditsBackFor = useCreditsBack(jobs, (job) => job.status === "failed");
  const latestJob = jobs[0] ?? null;
  const runCredits = useRunCredits(hasText ? runCost : null, hasText ? runCost : null, creditsBackFor(latestJob));
  const blockLabel = hasText && !signedOut ? runCredits.blockLabel : null;
  /** A cloned voice and no tick yet: the run stays off (the box is next to the button). */
  const needsConsent = Boolean(isSignedIn) && copiesVoice && !voiceConsented;
  const tickConsent = (on: boolean) => {
    setConsentGivenFor(on ? (customVoice?.id ?? null) : null);
    if (on) setSubmitError((current) => (current === VOICE_CONSENT_MESSAGE ? null : current));
  };
  // A finished or failed voiceover settles its credits: read the balance again.
  useRefreshWhenJobsEnd(jobs, (job) => ACTIVE_STATUSES.has(job.status));
  const ttlHours = storage?.ttlHours ?? 24;

  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(jobs.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const visibleJobs = jobs.slice(startIndex, startIndex + pageSize);

  return (
    <>
      <StudioFrame
        id="text-to-speech"
        label="Text to speech studio"
        fill={false}
        gridClassName={`${STUDIO_GRID} lg:grid-rows-[auto_1fr]`}
      >
        {/* ============================================================ */}
        {/* 1 · Script                                                    */}
        {/* ============================================================ */}
        <StudioStage flush className={`!bg-panel lg:row-start-1 ${LEFT_COLUMN} ${STUDIO_HEIGHT}`}>
          {/* Scroll target: the newest clip and any error show up right here. */}
          <div ref={resultsRef} aria-hidden className="h-0 scroll-mt-24" />

          {/* Drives the finished / problem sounds */}
          <span aria-hidden className="hidden" data-success={finishedJob?.id} data-error={submitError ?? undefined} />
          {pool && (pool.configured === false || poolState === "unconfigured") && (
            <Note tone="error" className="m-3 shrink-0">
              Voice generation is temporarily unavailable. Please try again shortly.
            </Note>
          )}

          {pool && pool.configured !== false && poolState !== "unconfigured" && queueing && (
            <Note tone="warn" className="m-3 shrink-0">
              Getting things ready… You can submit your script now and it will begin automatically.
            </Note>
          )}

          {submitError && (
            <Note tone="error" className="m-3 shrink-0">
              {submitError}
            </Note>
          )}

          {latestJob && (latestJob.status !== "completed" || latestJob.id === lastRun?.id) && (
            <div className={`shrink-0 pt-3 sm:pt-6 ${WRITING_PAD}`}>
            <LatestJob
              job={latestJob}
              elapsedMs={
                ACTIVE_STATUSES.has(latestJob.status)
                  ? latestJob.elapsedMs + driftMs
                  : latestJob.elapsedMs
              }
              retrying={retryingId === latestJob.id}
              retryCost={ttsJobCredits(latestJob)}
              retryBack={creditsBackFor(latestJob)}
              onRetry={() => handleRetry(latestJob.id, ceilingFor(ttsJobCredits(latestJob)))}
            />
            </div>
          )}

          <div className="relative flex min-h-[260px] flex-1 flex-col lg:min-h-0">
            <textarea
              id="tts-script-input"
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleEditorKeyDown}
              placeholder="Type or paste what you want spoken…"
              rows={8}
              aria-label="Script to turn into speech"
              aria-invalid={overLimit || undefined}
              className={`studio-main block w-full flex-1 resize-none bg-transparent pb-4 pt-6 text-[17px] leading-[1.7] outline-none placeholder:text-faint focus-visible:!outline-none sm:pt-10 lg:text-[18px] ${WRITING_PAD}`}
            />
            {/* The next step sits under the empty line, where the eye already is. */}
            {hasText ? null : (
              <div className={`pointer-events-none absolute inset-x-0 top-[68px] sm:top-[86px] ${WRITING_PAD}`}>
                <ToolText
                  className="pointer-events-auto"
                  icon={<Play size={14} aria-hidden />}
                  onClick={() => {
                    setText(SAMPLE_SCRIPT);
                    setSubmitError(null);
                  }}
                >
                  Try a sample
                </ToolText>
              </div>
            )}
            <div className={`shrink-0 pb-3 pt-1 ${WRITING_PAD}`}>
              <CueBar onInsertTag={insertExpressionTag} />
            </div>
          </div>

          {overLimit && (
            <Note tone="error" className="m-3 mt-1 shrink-0">
              Keep your script under {TTS_MAX_CHARS.toLocaleString()} characters.
            </Note>
          )}

          <StageFoot className={`flex min-h-[56px] items-center justify-between gap-3 py-2 ${WRITING_PAD}`}>
            <span className="fb-num flex min-w-0 flex-wrap items-baseline gap-x-2.5 text-[13px] text-muted">
              <span className={overLimit ? "font-semibold text-danger" : "font-medium text-ink"}>
                {charCount.toLocaleString()} / {TTS_MAX_CHARS.toLocaleString()}
              </span>
              {wordCount > 0 ? (
                <span>
                  {wordCount.toLocaleString()} {wordCount === 1 ? "word" : "words"}, about {formatTime(estSeconds)} of
                  audio
                </span>
              ) : (
                <span>characters</span>
              )}
            </span>
            {hasText ? (
              <span className="flex shrink-0 items-center gap-3">
                <span className="hidden text-[13px] text-faint xl:block">Ctrl + Enter to generate</span>
                <ToolText
                  quiet
                  className="-mr-2.5"
                  onClick={() => {
                    setText("");
                    setSubmitError(null);
                  }}
                >
                  Clear
                </ToolText>
              </span>
            ) : null}
          </StageFoot>

          {/* Phones: the settings sit below the script, so offer a jump to them. */}
          <button
            type="button"
            onClick={() => openSettings("voice")}
            className="flex min-h-[60px] shrink-0 items-center gap-3 border-t border-line bg-panel px-4 py-2.5 text-left transition-colors hover:bg-hover lg:hidden"
          >
            <VoiceFace name={voiceLabel} className="h-10 w-10 text-[14px]">
              {voiceLabel.slice(0, 1).toUpperCase()}
            </VoiceFace>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold">
                {voiceLabel}
                {customVoice ? " (cloned)" : ""}
              </span>
              <span className="block truncate text-[13px] text-muted">
                {langLabel} · {styleLabel} · {settings.speed.toFixed(2)}× · {settings.format.toUpperCase()}
              </span>
            </span>
            <span className="shrink-0 text-[13px] font-medium text-muted">Change</span>
            <ChevronRight size={16} className="-ml-2 shrink-0 text-muted" aria-hidden />
          </button>
        </StudioStage>

        {/* ============================================================ */}
        {/* 2 · Action + settings (sticky on desktop, docked on phones)   */}
        {/* ============================================================ */}
        <StudioRail
          sticky
          label="Voice and output settings"
          className="lg:col-start-2 lg:row-span-2 lg:row-start-1"
          action={
            finishedJob ? (
              <>
                <DownloadAction
                  label={`Download ${finishedJob.format.toUpperCase()}`}
                  href={finishedJob.downloadUrl ?? undefined}
                  filename={finishedJob.fileName}
                  hint={[
                    finishedJob.voiceName,
                    finishedJob.durationSeconds ? formatTime(finishedJob.durationSeconds) : null,
                    finishedJob.byteLength ? formatBytes(finishedJob.byteLength) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
                <ActionRow>
                  {/* A new paid run of the same script: its price is on the key, not in a tooltip phones never show. */}
                  <SecondaryAction
                    onClick={() => void handleGenerate()}
                    disabled={submitting || runCredits.blocked || needsConsent}
                    icon={<AudioLines size={15} aria-hidden />}
                  >
                    {againLabel("Another take", runCost, runCredits)}
                  </SecondaryAction>
                </ActionRow>
                {copiesVoice && isSignedIn ? (
                  <VoiceConsent
                    checked={voiceConsented}
                    onChange={tickConsent}
                    className="mt-2.5"
                  />
                ) : null}
                {runCredits.notice && !submitting ? <CreditShortNotice cost={runCost} className="mt-2.5" /> : null}
              </>
            ) : (
              <>
              <PrimaryAction
                label={signedOut ? "Sign in to generate" : (blockLabel ?? "Generate speech")}
                busyLabel={
                  runningJob
                    ? runningJob.status === "waiting_for_server" || runningJob.status === "queued"
                      ? "Getting things ready…"
                      : runningJob.status === "processing_audio"
                        ? "Finishing audio…"
                        : "Generating audio…"
                    : "Getting things ready…"
                }
                progress={runningJob ? runningJob.progress / 100 : undefined}
                icon={
                  signedOut ? <Lock size={18} aria-hidden /> : <AudioLines size={19} aria-hidden />
                }
                busy={submitting || Boolean(runningJob)}
                disabled={!isLoaded || (isSignedIn && !hasText) || overLimit || Boolean(blockLabel) || needsConsent}
                onClick={() => void handleGenerate()}
                hint={
                  overLimit ? (
                    <span className="text-danger">
                      {(charCount - TTS_MAX_CHARS).toLocaleString()} characters over the limit
                    </span>
                  ) : hasText ? (
                    <>
                      <span className="max-lg:hidden">{voiceLabel}</span>
                      <span aria-hidden className="max-lg:hidden">·</span>
                      <span className="tabular-nums">{trimmed.length.toLocaleString()} characters</span>
                      <span aria-hidden>·</span>
                      <RunCost cost={runCost} />
                    </>
                  ) : CREDITS_LIVE ? (
                    `${ttsCost({ characters: 1, customVoice: false })} credit per 500 characters`
                  ) : (
                    FREE_FOR_NOW
                  )
                }
              />
              {copiesVoice && isSignedIn ? (
                <VoiceConsent
                  checked={voiceConsented}
                  onChange={tickConsent}
                  className="mt-2.5"
                />
              ) : null}
              {runCredits.notice && hasText && !runningJob && !submitting ? (
                <CreditShortNotice cost={runCost} className="mt-2.5" />
              ) : null}
              </>
            )
          }
        >
          <div id="tts-settings-panel" className="scroll-mt-20 space-y-6">
            <SettingsTabs value={activeTab} onChange={setActiveTab} />

            <TabPanel tab="voice" active={activeTab}>
              <VoicePanel
                settings={settings}
                activeCloneId={activeCloneId}
                savedClones={savedClones}
                clonerOpen={clonerOpen}
                onPickPreset={(id: VoiceId) => {
                  setActiveCloneId(null);
                  // A new voice choice takes the consent tick back.
                  setConsentGivenFor(null);
                  patch({ voice: id });
                }}
                onPickClone={(id) => {
                  if (id !== activeCloneId) setConsentGivenFor(null);
                  setActiveCloneId(id);
                }}
                onDeleteClone={handleDeleteClone}
                onToggleCloner={() => {
                  if (!isSignedIn) {
                    setGateOpen(true);
                    return;
                  }
                  setClonerOpen((v) => !v);
                }}
                onPatch={patch}
                cloner={
                  <VoiceClonePanel
                    open={clonerOpen}
                    customVoices={savedClones}
                    activeVoiceId={activeCloneId}
                    showSavedList={false}
                    onSelectVoice={(voice) => {
                      if (voice.id !== activeCloneId) setConsentGivenFor(null);
                      setActiveCloneId(voice.id);
                    }}
                    onSaveVoice={handleSaveClone}
                    onDeleteVoice={handleDeleteClone}
                    onClose={() => setClonerOpen(false)}
                  />
                }
              />
            </TabPanel>

            <TabPanel tab="mood" active={activeTab}>
              <MoodPanel settings={settings} onPatch={patch} />
            </TabPanel>

            <TabPanel tab="output" active={activeTab}>
              <OutputPanel settings={settings} onPatch={patch} />
            </TabPanel>
          </div>
        </StudioRail>

        {/* ============================================================ */}
        {/* 3 · Everything generated so far                               */}
        {/* ============================================================ */}
        <div className={`min-w-0 border-t border-line lg:row-start-2 ${LEFT_COLUMN}`}>
          <HistorySection
            className={`${SOUND_COLUMN} ${HISTORY_CARDS}`}
            title="Your audio"
            label="Your generated audio"
            count={jobs.length}
            note={`Kept for ${ttlHours} hours. Older clips can be cleared sooner if space runs out.`}
            pager={totalPages > 1 ? <HistoryPager page={safePage} pages={totalPages} onPage={setCurrentPage} /> : null}
          >
            {jobsLoading && jobs.length === 0 && isSignedIn ? (
              <HistorySkeleton rows={3} />
            ) : jobs.length === 0 ? (
              signedOut ? (
                <HistoryEmpty>
                  <span>
                    Sign in to generate speech. Your clips and cloned voices stay private to your account.{" "}
                    <button
                      type="button"
                      onClick={() => setGateOpen(true)}
                      className="font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
                    >
                      Sign in or create a free account
                    </button>
                  </span>
                </HistoryEmpty>
              ) : (
                <HistoryEmpty>
                  Nothing generated yet. Clips you make appear here with a player and a download button.
                </HistoryEmpty>
              )
            ) : (
              <HistoryList>
                {visibleJobs.map((job) => {
                  const isActive = ACTIVE_STATUSES.has(job.status);
                  const canDelete = job.status !== "synthesizing" && job.status !== "processing_audio";
                  const liveJobElapsed = isActive ? job.elapsedMs + driftMs : job.elapsedMs;
                  const format = job.format.toUpperCase();
                  const facts = [
                    job.voiceName,
                    format,
                    job.status === "completed" && job.durationSeconds ? formatTime(job.durationSeconds, true) : null,
                    job.status === "completed" && job.byteLength ? formatBytes(job.byteLength) : null,
                    isActive ? formatElapsedClock(liveJobElapsed) : null,
                  ].filter(Boolean);

                  return (
                    <HistoryRow
                      key={job.id}
                      thumb={
                        <VoiceFace name={job.voiceName} className="h-9 w-9 self-start text-[13px]">
                          {job.voiceName.slice(0, 1).toUpperCase()}
                        </VoiceFace>
                      }
                      title={job.textPreview}
                      badge={
                        <>
                          {job.status === "failed" ? (
                            <span className="inline-flex h-6 items-center rounded-full bg-danger-soft px-2.5 text-[12px] font-medium text-danger">
                              Failed
                            </span>
                          ) : null}
                          {job.status === "completed" && job.expiresAt ? (
                            <GenerationExpiryBadge expiresAt={job.expiresAt} nowMs={nowMs} />
                          ) : null}
                          {job.status === "completed" ? <AiLabel /> : null}
                        </>
                      }
                      meta={facts.join(" · ")}
                      progress={isActive ? job.progress : undefined}
                      progressLabel={friendlyJobStage(job)}
                      actions={
                        <>
                          {/* The clip on the stage already has the big download key in view. */}
                          {job.status === "completed" && job.downloadUrl && job.id !== finishedJob?.id ? (
                            <HistoryButton
                              href={job.downloadUrl}
                              filename={job.fileName}
                              icon={<Download size={14} aria-hidden />}
                            >
                              {format}
                            </HistoryButton>
                          ) : null}
                          {canDelete ? (
                            <ToolIcon
                              label="Remove audio item"
                              slot="history-remove"
                              disabled={deletingId === job.id}
                              onClick={() => handleDeleteJob(job.id)}
                            >
                              <Trash2 size={15} aria-hidden />
                            </ToolIcon>
                          ) : null}
                        </>
                      }
                    >
                      {job.status === "completed" && job.audioUrl ? (
                        <div className="-mt-2 px-1.5 pb-1.5">
                          <AudioPlayer
                            src={job.audioUrl}
                            duration={Math.max(1, job.durationSeconds ?? 1)}
                            peaks={job.peaks}
                            fileName={job.fileName}
                            compact
                            flush
                            quiet
                          />
                        </div>
                      ) : null}
                      {job.status === "failed" ? (
                        <div className="px-4 pb-4">
                          <FailedNote
                            message={friendlyJobError(job.error)}
                            retrying={retryingId === job.id}
                            retryCost={ttsJobCredits(job)}
                            retryBack={creditsBackFor(job)}
                            onRetry={() => handleRetry(job.id, ceilingFor(ttsJobCredits(job)))}
                          />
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
        action="generate speech"
        cost={hasText ? runCost : null}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Presentational pieces                                               */
/* ------------------------------------------------------------------ */

/** Why a voiceover failed, with the key that tries it again. */
function FailedNote({
  message,
  retrying,
  retryCost,
  retryBack = 0,
  onRetry,
  className = "",
}: {
  message: string;
  retrying: boolean;
  /** What trying again costs (a new run), shown on the key. */
  retryCost: number | null;
  /** Credits this failed run is giving back that the balance doesn't show yet. */
  retryBack?: number;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <Note tone="error" className={className}>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="min-w-0 flex-1 basis-[200px] break-words">{message}</span>
        <PaidText
          label="Try again"
          cost={retryCost}
          back={retryBack}
          onRun={onRetry}
          disabled={retrying}
          icon={
            retrying ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <RotateCcw size={14} aria-hidden />
          }
        />
      </span>
    </Note>
  );
}

/** The newest job, pinned above the script: progress, then the clip itself. */
function LatestJob({
  job,
  elapsedMs,
  retrying,
  retryCost,
  retryBack = 0,
  onRetry,
}: {
  job: TtsJobSnapshot;
  elapsedMs: number;
  retrying: boolean;
  retryCost: number | null;
  retryBack?: number;
  onRetry: () => void;
}) {
  if (job.status === "failed") {
    return (
      <FailedNote
        className="shrink-0"
        message={friendlyJobError(job.error)}
        retrying={retrying}
        retryCost={retryCost}
        retryBack={retryBack}
        onRetry={onRetry}
      />
    );
  }

  if (job.status === "completed") {
    if (!job.audioUrl) return null;
    return (
      <div className="fb-unfold rounded-2xl border border-line-strong bg-raised">
        <div className="flex items-center gap-3 pl-3 pr-3.5 pt-3">
          <VoiceFace name={job.voiceName} className="h-9 w-9 text-[13px]">
            {job.voiceName.slice(0, 1).toUpperCase()}
          </VoiceFace>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold">{job.voiceName}</p>
            <p className="fb-num truncate text-[13px] text-muted">
              {[
                job.format.toUpperCase(),
                job.durationSeconds ? formatTime(job.durationSeconds) : null,
                job.byteLength ? formatBytes(job.byteLength) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          {/* Speech the AI made says so, here and in the file's details. */}
          <AiLabel />
        </div>
        <AudioPlayer
          src={job.audioUrl}
          duration={Math.max(1, job.durationSeconds ?? 1)}
          peaks={job.peaks}
          fileName={job.fileName}
          compact
          flush
          className="pb-1"
        />
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3 rounded-2xl border border-line-strong bg-raised p-3 pr-4">
      <VoiceFace name={job.voiceName} className="h-9 w-9 text-[13px] motion-safe:animate-pulse">
        {job.voiceName.slice(0, 1).toUpperCase()}
      </VoiceFace>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 truncate text-[14px] font-medium">{job.textPreview}</p>
          <span className="fb-num shrink-0 text-[13px] text-faint">{formatElapsedClock(elapsedMs)}</span>
        </div>
        <div className="mb-2 mt-0.5 flex items-baseline justify-between gap-3 text-[13px] text-muted">
          <span className="min-w-0 truncate">{friendlyJobStage(job)}</span>
          <span className="fb-num shrink-0">{Math.round(job.progress)}%</span>
        </div>
        <JobBar value={job.progress} label={friendlyJobStage(job)} />
      </div>
    </div>
  );
}
