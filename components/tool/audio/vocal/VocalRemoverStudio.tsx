"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { AudioLines, Download, Lock, Plus, RefreshCw, RotateCcw, SlidersHorizontal, Trash2, X, Zap } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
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
import { AudioFileMeta } from "@/components/tool/audio/AudioFileMeta";
import { FileChip } from "@/components/tool/viewer/StageHead";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { RoomNote, SoundStage } from "@/components/tool/audio/SoundStage";
import { useAudioFile, type AudioItem } from "@/components/tool/audio/useAudioFile";
import { GenerationExpiryBadge } from "@/components/tool/GenerationRetentionBadge";
import {
  ActionRow,
  DownloadAction,
  PrimaryAction,
  STUDIO_GRID,
  SecondaryAction,
  StudioFrame,
  StudioStage,
  ToolIcon,
} from "@/components/tool/kit";
import { Dropzone } from "@/components/tool/kit/Dropzone";
import { Outcome } from "@/components/tool/kit/Outcome";
import { Working } from "@/components/tool/kit/Working";
import {
  HistoryButton,
  HistoryEmpty,
  HistoryList,
  HistoryPager,
  HistoryRow,
  HistorySection,
  HistorySkeleton,
} from "@/components/tool/kit/History";
import { EngineRow } from "@/components/tool/paid/EngineRow";
import { CreditGate } from "@/components/tool/paid/CreditGate";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { asFileList } from "@/lib/held-file";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { vocalJobRequest, vocalRetryRequest } from "@/lib/worker/paid-requests";
import {
  DEFAULT_VOCAL_SETTINGS,
  formatBytes,
  formatElapsedClock,
  formatTime,
  type VocalJobSnapshot,
  type VocalSettings,
} from "./model";
import { buildDemoSongItem } from "./demo";
import { Mixer } from "./Mixer";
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
/** The room is at least a screen tall. Earlier tracks are listed under it. */
const STAGE_FILL = "lg:min-h-[max(528px,calc(100dvh-var(--fb-bar)-var(--fb-head)-12px))]";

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
  const [retrying, setRetrying] = useState(false);
  const retryBusy = useRef(false);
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
  /** A failed run whose message was closed. */
  const [closedFailure, setClosedFailure] = useState<string | null>(null);

  const [page, setPage] = useState(1);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const stagedAudio = audioFile.item ?? demoItem;

  useHeldFile(stagedAudio?.file ?? null, (file, held, more) => {
    if (held && typeof held === "object") setSettings((current) => ({ ...current, ...(held as VocalSettings) }));
    audioFile.accept(asFileList(file, more));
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
    };
  }, []);

  useEffect(() => {
    if (audioFile.item && demoUrlRef.current) {
      URL.revokeObjectURL(demoUrlRef.current);
      demoUrlRef.current = null;
      setDemoItem(null);
    }
  }, [audioFile.item]);

  // The clocks of running jobs and the hours finished ones have left.
  const listed = jobs.length > 0;
  useEffect(() => {
    if (!listed) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [listed]);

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

  // A new track takes the stage from the mixer.
  const stagedId = stagedAudio?.id;
  useEffect(() => {
    if (stagedId) setMixerJobId(null);
  }, [stagedId]);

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
  // The track that was just split opens in the mixer.
  const finishedId = finishedJob?.id;
  useEffect(() => {
    if (finishedId) setMixerJobId(finishedId);
  }, [finishedId]);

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
    // Every request is a paid run of its own: a second click must not send a second one.
    if (retryBusy.current) return;
    retryBusy.current = true;
    setRetrying(true);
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
    } finally {
      retryBusy.current = false;
      setRetrying(false);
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
    if (mixerJobId === id) setMixerJobId(null);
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

  /** Opening the mixer from the history list brings it into view at the top. */
  function showMixer(job: VocalJobSnapshot) {
    setMixerJobId(job.id);
    scrollToStageTop();
  }

  /** The job the stage shows at work: this track's own, or with nothing loaded the newest one. */
  const jobOnStage = runningJob ?? (!stagedAudio && latestJob && ACTIVE_STATUSES.has(latestJob.status) ? latestJob : null);
  /** Another track being split while this one is on the stage. */
  const jobBeside = !jobOnStage && latestJob && ACTIVE_STATUSES.has(latestJob.status) ? latestJob : null;
  const failedJob = latestJob?.status === "failed" && latestJob.id !== closedFailure ? latestJob : null;

  const failure = failedJob ? (
    <RoomNote
      onClose={() => setClosedFailure(failedJob.id)}
      action={
        // A new paid run, with its price on the key.
        <PaidText
          label="Try again"
          cost={vocalJobCredits(failedJob)}
          back={creditsBackFor(failedJob)}
          onRun={() => void handleRetryJob(failedJob.id, ceilingFor(vocalJobCredits(failedJob)))}
          disabled={retrying}
          icon={<RotateCcw size={15} aria-hidden />}
          className="snd-key !text-inherit"
        />
      }
    >
      {stagedAudio?.name === failedJob.sourceFileName ? null : `${failedJob.sourceFileName}: `}
      {failedJob.error || "This track could not be split."}
    </RoomNote>
  ) : null;

  const problem = errorMsg ?? audioFile.error;
  const problemNote = problem ? (
    <RoomNote
      onClose={() => {
        setErrorMsg(null);
        audioFile.setError(null);
      }}
    >
      {problem}
    </RoomNote>
  ) : null;

  const addTrack = (
    <button type="button" onClick={audioFile.openPicker} className="snd-key is-pill">
      <Plus size={17} aria-hidden />
      Add another track
    </button>
  );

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
        <StudioStage flush className={`lg:row-start-1 ${LEFT_COLUMN} ${STAGE_FILL}`}>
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
          <span aria-hidden className="hidden" data-success={finishedJob?.id} data-error={problem ?? undefined} />

          {!stagedAudio && !mixerJob && !jobOnStage ? (
            <div
              data-room={failure ? "audio" : undefined}
              className={`flex flex-1 flex-col ${failure ? "in-room rounded-[22px] bg-[var(--room)] max-lg:m-2" : ""}`}
            >
              {failure}
              <Dropzone
                className={failure ? "!m-0" : ""}
                title={problem ? "Not that one." : "Drop a song to split it"}
                description={problem ?? "You get the voice and the music as two tracks to play, mix and save."}
                buttonLabel="Choose audio"
                limits={`MP3, WAV, M4A or OGG · up to ${maxSizeMB} MB · 30 minutes`}
                note="Your tracks stay in your account for 24 hours."
                onChoose={audioFile.openPicker}
                dragging={audioFile.dragging}
                onDragOver={audioFile.onDragOver}
                onDragLeave={audioFile.onDragLeave}
                onDrop={handleDropAudio}
              >
                <button type="button" onClick={handleLoadDemoSong} className="snd-key !px-5">
                  Try a 6-second demo
                </button>
              </Dropzone>
              {problem ? (
                <p role="alert" className="sr-only">
                  {problem}
                </p>
              ) : null}
            </div>
          ) : (
            <SoundStage
              dragging={audioFile.dragging}
              onDragOver={audioFile.onDragOver}
              onDragLeave={audioFile.onDragLeave}
              onDrop={handleDropAudio}
              note={problemNote ?? failure}
              head={
                mixerJob ? (
                  <div className="vw-head">
                    <FileChip
                      name={mixerJob.sourceFileName}
                      meta={[mixerJob.durationSec > 0 ? formatTime(mixerJob.durationSec) : null, mixerJob.vocalsUrl && mixerJob.instrumentalUrl ? "two tracks" : "one track"].filter(Boolean).join(" · ")}
                      onReplace={audioFile.openPicker}
                      onRemove={() => setMixerJobId(null)}
                      removeLabel="Close mixer"
                      removeTitle="Close mixer"
                      className="ppr-cream"
                    />
                  </div>
                ) : stagedAudio ? (
                  <AudioFileMeta
                    item={stagedAudio}
                    onReplace={audioFile.openPicker}
                    onRemove={() => {
                      audioFile.clear();
                      setDemoItem(null);
                    }}
                  >
                    {jobBeside ? <JobBeside job={jobBeside} /> : null}
                  </AudioFileMeta>
                ) : null
              }
              cover={
                jobOnStage && !mixerJob ? (
                  <Working
                    label={jobOnStage.stageLabel || "Splitting your track"}
                    detail={
                      <span className="fb-num">
                        {jobOnStage.sourceFileName} · {formatElapsedClock(nowMs - jobOnStage.createdAt)}
                      </span>
                    }
                    progress={jobOnStage.progress / 100}
                  >
                    {addTrack}
                  </Working>
                ) : null
              }
            >
              {mixerJob ? (
                <Mixer key={mixerJob.id} job={mixerJob} onError={setErrorMsg} />
              ) : stagedAudio ? (
                <AudioPlayer
                  src={stagedAudio.url}
                  duration={stagedAudio.duration}
                  peaks={stagedAudio.peaks}
                  fileName={stagedAudio.name}
                  job={submitting ? { value: null, label: "Sending your track" } : null}
                />
              ) : null}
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
        <div className={`min-w-0 lg:row-start-2 ${LEFT_COLUMN}`}>
          <HistorySection
            className="px-2 pb-8 pt-4 sm:px-3"
            title="Your tracks"
            label="Your separated tracks"
            count={jobs.length}
            note="Kept for 24 hours. Older ones can go sooner if space runs out."
            pager={
              jobs.length > ITEMS_PER_PAGE ? <HistoryPager page={safePage} pages={totalPages} onPage={setPage} /> : null
            }
          >
            {!isLoaded ? (
              <HistorySkeleton rows={3} />
            ) : !isSignedIn ? (
              <HistoryEmpty>
                <span>
                  Sign in to split tracks and find them here.{" "}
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
                Nothing yet. Every song you split stays here for a day, ready to play and save.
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
                      error={isFailed ? job.error || "This track could not be split." : undefined}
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
                        <div className="px-4 pb-3">
                          {job.vocalsUrl ? (
                            <StemRow
                              label="Vocals"
                              url={job.vocalsUrl}
                              downloadUrl={job.vocalsDownloadUrl}
                              fileName={job.vocalsFileName}
                              byteLength={job.vocalsByteLength}
                              peaks={job.vocalsPeaks}
                              duration={job.durationSec || 1}
                            />
                          ) : null}
                          {job.instrumentalUrl ? (
                            <StemRow
                              label="Instrumental"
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
        hint={
          <Outcome
            value={first.bytes ?? job.durationSec}
            figure={first.bytes ? formatBytes(first.bytes) : formatTime(job.durationSec)}
            word={vocals ? "voice" : "music"}
            line={`${job.format === "mp3" ? `MP3 ${job.bitrate} kbps` : "WAV"} · ${Math.round(job.sampleRate / 100) / 10} kHz`}
          />
        }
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

/** Another track at work, small beside the one on the stage. */
function JobBeside({ job }: { job: VocalJobSnapshot }) {
  return (
    <p role="status" title={job.stageLabel} className="mix-beside">
      <span aria-hidden className="mix-beside-dot" style={{ ["--done" as string]: `${job.progress}%` }} />
      <span className="truncate">{job.sourceFileName}</span>
      <span className="fb-num shrink-0">{Math.round(job.progress)}%</span>
    </p>
  );
}

/** One finished track in the list: its name, the player and the download. */
function StemRow({
  label,
  url,
  downloadUrl,
  fileName,
  byteLength,
  peaks,
  duration,
}: {
  label: string;
  url: string;
  downloadUrl: string | null;
  fileName: string | null;
  byteLength: number | null;
  peaks: number[];
  duration: number;
}) {
  return (
    <div className="flex items-center gap-x-3 max-sm:flex-wrap">
      <span className="w-[92px] shrink-0 text-[14px] font-medium max-sm:order-1 max-sm:flex-1">{label}</span>
      <AudioPlayer src={url} duration={duration} peaks={peaks} fileName={fileName ?? label} compact flush quiet className="flex-1 max-sm:order-3 max-sm:basis-full max-sm:!px-0" />
      {downloadUrl ? (
        <a
          href={downloadUrl}
          download={fileName ?? undefined}
          aria-label={`Download ${label.toLowerCase()}`}
          className="inline-flex h-10 shrink-0 items-center justify-end gap-2 rounded-full px-3.5 text-[13.5px] font-medium transition-colors hover:bg-hover max-sm:order-2 sm:w-[112px]"
        >
          <Download size={15} aria-hidden />
          <span className="fb-num">{byteLength ? formatBytes(byteLength) : "Save"}</span>
        </a>
      ) : null}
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
