"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AudioLines, Lock } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { RoomNote, RoomSwitch, VoiceFace } from "@/components/tool/audio/SoundStage";
import { formatBytes, formatTime } from "@/components/tool/audio/format";
import {
  ActionRow,
  DownloadAction,
  PrimaryAction,
  STUDIO_GRID,
  STAGE_HEIGHT,
  SecondaryAction,
  StudioFrame,
  StudioStage,
} from "@/components/tool/kit";
import { HistoryPager, HistorySkeleton } from "@/components/tool/kit/History";
import { Outcome } from "@/components/tool/kit/Outcome";
import { CreditGate } from "@/components/tool/paid/CreditGate";
import { AiLabel } from "@/components/tool/paid/AiLabel";
import { VoiceConsent, consentFor } from "@/components/tool/paid/VoiceConsent";
import { useCredits } from "@/components/billing/CreditsProvider";
import {
  CreditShortNotice,
  FREE_FOR_NOW,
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
import { Reader } from "./Reader";
import { ScriptPage } from "./ScriptPage";
import { TakeRow } from "./TakeRow";
import { TakeStage } from "./TakeStage";
import { MoreSettings, VoicePanel } from "./TtsControls";
import { VoiceClonePanel } from "./VoiceClonePanel";
import { loadSavedClonedVoices, persistSavedClonedVoices } from "./voice-clone-utils";
import {
  DEFAULT_TTS_SETTINGS,
  SAMPLE_SCRIPT,
  TTS_MAX_CHARS,
  VOICES,
  estimateSpeechSeconds,
  voiceMeta,
  type SavedCustomVoice,
  type TtsSettings,
  type VoiceId,
} from "./model";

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
import "./say.css";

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

/** How the server prices a voiceover, for the "new price" question. */
const PRICE_REASON = "The server counted your script";

const ACTIVE_STATUSES = new Set([
  "queued",
  "waiting_for_server",
  "synthesizing",
  "processing_audio",
]);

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
      return `Writing the ${job.format.toUpperCase()} file…`;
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

  /** What the stage shows: the script to write, or the voiceover made from it. */
  const [view, setView] = useState<"script" | "take">("script");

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
  const talkRef = useRef<((share: number, level: number) => void) | null>(null);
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
  const hasText = trimmed.length > 0;
  const overLimit = charCount > TTS_MAX_CHARS;
  const estSeconds = estimateSpeechSeconds(text, settings.speed);

  const readyCount = pool?.readyCount ?? (poolState === "ready" ? 1 : 0);

  const voiceLabel = customVoice ? customVoice.name : voiceMeta(settings.voice).name;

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

  const openSettings = useCallback(() => {
    requestAnimationFrame(() => {
      document.getElementById("tts-settings-panel")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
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
      setView("take");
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
      // The new try takes the place of the one that failed, on the stage too.
      setLastRun((last) => ({ id: job.id, key: last?.id === jobId ? last.key : "" }));
      setView("take");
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

  /** The voiceover on the stage: the one started here, or one that is still going from before. */
  const stageJob =
    latestJob && (ACTIVE_STATUSES.has(latestJob.status) || latestJob.id === lastRun?.id) ? latestJob : null;
  const showTake = view === "take" && stageJob !== null;
  const stageRunning = stageJob !== null && ACTIVE_STATUSES.has(stageJob.status);
  // Someone who comes back while a voiceover is still being made finds it on the stage.
  const wasRunning = useRef<string | null>(null);
  const runningId = stageRunning ? stageJob.id : null;
  useEffect(() => {
    if (runningId && !wasRunning.current && !text) setView("take");
    wasRunning.current = runningId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningId]);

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
        <StudioStage flush className={`!bg-transparent lg:row-start-1 ${LEFT_COLUMN} ${STAGE_HEIGHT}`}>
          {/* Scroll target: the newest clip and any error show up right here. */}
          <div ref={resultsRef} aria-hidden className="h-0 scroll-mt-24" />

          {/* Drives the finished / problem sounds */}
          <span aria-hidden className="hidden" data-success={finishedJob?.id} data-error={submitError ?? undefined} />

          <div data-room="audio" data-clay-area className="snd-room in-room say-room">
            <Reader
              place={showTake ? (stageJob.status === "completed" ? "sound" : "work") : hasText ? "corner" : "empty"}
              job={showTake ? (stageJob.status === "completed" ? 1 : stageRunning ? stageJob.progress / 100 : 0) : 0}
              talk={talkRef}
            />

            <div className="say-head">
              {showTake && stageJob.status === "completed" ? (
                <div className="say-who">
                  <VoiceFace name={stageJob.voiceName} className="h-12 w-12 text-[17px]">
                    {stageJob.voiceName.slice(0, 1).toUpperCase()}
                  </VoiceFace>
                  <span className="snd-name truncate">{stageJob.voiceName}</span>
                  {/* Speech the AI made says so, here and in the file's details. */}
                  <AiLabel className="say-ai" />
                </div>
              ) : (
                <span className="max-sm:hidden" />
              )}
              {stageJob ? (
                <RoomSwitch
                  label="What the stage shows"
                  options={[
                    { value: "script", label: "Script" },
                    { value: "take", label: stageRunning ? `Voiceover ${Math.round(stageJob.progress)}%` : "Voiceover" },
                  ]}
                  value={showTake ? "take" : "script"}
                  onChange={setView}
                />
              ) : (
                <span />
              )}
              {hasText && !showTake ? (
                <button
                  type="button"
                  onClick={() => {
                    setText("");
                    setSubmitError(null);
                    textareaRef.current?.focus();
                  }}
                  className="snd-key is-pill"
                >
                  Clear
                </button>
              ) : (
                <span className="max-sm:hidden" />
              )}
            </div>

            {pool && (pool.configured === false || poolState === "unconfigured") ? (
              <RoomNote>Voices are taking a short break. Please try again in a few minutes.</RoomNote>
            ) : queueing && !showTake ? (
              <RoomNote>The voices are waking up. Send your script now and it starts by itself.</RoomNote>
            ) : null}
            {submitError ? <RoomNote onClose={() => setSubmitError(null)}>{submitError}</RoomNote> : null}
            {!showTake && stageJob?.status === "failed" ? (
              <RoomNote
                action={
                  <button type="button" onClick={() => setView("take")} className="snd-key">
                    See why
                  </button>
                }
              >
                Your voiceover didn&rsquo;t work.
              </RoomNote>
            ) : null}

            {showTake ? (
              <TakeStage
                job={stageJob}
                stage={friendlyJobStage(stageJob)}
                elapsedMs={stageRunning ? stageJob.elapsedMs + driftMs : stageJob.elapsedMs}
                problem={friendlyJobError(stageJob.error)}
                retrying={retryingId === stageJob.id}
                retryCost={ttsJobCredits(stageJob)}
                retryBack={creditsBackFor(stageJob)}
                onRetry={() => handleRetry(stageJob.id, ceilingFor(ttsJobCredits(stageJob)))}
                onEdit={() => setView("script")}
                onTalk={(share, level) => talkRef.current?.(share, level)}
              />
            ) : (
              <ScriptPage
                text={text}
                onText={setText}
                onKeyDown={handleEditorKeyDown}
                onCue={insertExpressionTag}
                onSample={() => {
                  setText(SAMPLE_SCRIPT);
                  setSubmitError(null);
                }}
                inputRef={textareaRef}
                seconds={estSeconds}
                cost={runCost}
              />
            )}

            {/* Phones: the voices are further down, so offer a jump to them. */}
            <button type="button" onClick={openSettings} className="say-voice-key">
              <VoiceFace name={voiceLabel} className="h-11 w-11 text-[15px]">
                {voiceLabel.slice(0, 1).toUpperCase()}
              </VoiceFace>
              <span className="min-w-0 flex-1 truncate text-[16px] font-medium">
                {voiceLabel}
                {customVoice ? " (cloned)" : ""}
              </span>
              <span className="shrink-0 text-[14.5px] font-medium">Change</span>
            </button>
          </div>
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
                  hint={
                    <Outcome
                      value={finishedJob.durationSeconds ?? 0}
                      figure={formatTime(finishedJob.durationSeconds ?? 0)}
                      word="of speech"
                      line={[finishedJob.voiceName, finishedJob.byteLength ? formatBytes(finishedJob.byteLength) : null]
                        .filter(Boolean)
                        .join(", ")}
                    />
                  }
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
                    <RunCost cost={runCost} />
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
          <div id="tts-settings-panel" className="scroll-mt-20 space-y-4">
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
              <MoreSettings settings={settings} onPatch={patch} />
          </div>
        </StudioRail>

        {/* ============================================================ */}
        {/* 3 · Everything generated so far                               */}
        {/* ============================================================ */}
        <section
          aria-label="Your generated audio"
          className={`say-shelf min-w-0 lg:row-start-2 ${LEFT_COLUMN} ${jobs.length === 0 && !signedOut ? "max-lg:hidden" : ""}`}
        >
          <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1.5">
            <h2 className="app-h2">Your voiceovers</h2>
            {jobs.length ? <span className="text-[14px] text-muted">Kept for {ttlHours} hours, or less if space runs out</span> : null}
          </div>
          {jobsLoading && jobs.length === 0 && isSignedIn ? (
            <HistorySkeleton rows={3} />
          ) : jobs.length === 0 ? (
            <p className="px-1.5 text-[15.5px] text-muted">
              {signedOut ? (
                <>
                  <button
                    type="button"
                    onClick={() => setGateOpen(true)}
                    className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
                  >
                    Sign in or create a free account
                  </button>{" "}
                  to make one. Your clips and cloned voices stay private to you.
                </>
              ) : (
                "The ones you make are kept here to play and download."
              )}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {visibleJobs.map((job) => {
                const active = ACTIVE_STATUSES.has(job.status);
                return (
                  <TakeRow
                    key={job.id}
                    job={job}
                    active={active}
                    stage={friendlyJobStage(job)}
                    problem={friendlyJobError(job.error)}
                    elapsedMs={active ? job.elapsedMs + driftMs : job.elapsedMs}
                    nowMs={nowMs}
                    onStage={job.id === finishedJob?.id}
                    deleting={deletingId === job.id}
                    retrying={retryingId === job.id}
                    retryCost={ttsJobCredits(job)}
                    retryBack={creditsBackFor(job)}
                    onRetry={() => handleRetry(job.id, ceilingFor(ttsJobCredits(job)))}
                    onDelete={() => handleDeleteJob(job.id)}
                  />
                );
              })}
            </ul>
          )}
          {totalPages > 1 ? (
            <div className="mt-4">
              <HistoryPager page={safePage} pages={totalPages} onPage={setCurrentPage} />
            </div>
          ) : null}
        </section>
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
