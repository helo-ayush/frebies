"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Columns2,
  Download,
  Image as ImageIcon,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Trash2,
  Zap,
} from "lucide-react";
import { AppIcon } from "@/components/icons/AppIcon";
import { useAuthSession } from "@/components/auth/AuthContext";
import { useCredits } from "@/components/billing/CreditsProvider";
import {
  CreditShortNotice,
  PaidAgainIcon,
  RunCost,
  ceilingFor,
  creditWord,
  priceAskFor,
  useCreditsBack,
  useRefreshWhenJobsEnd,
  useRunCredits,
  type PriceAsk,
} from "@/components/billing/RunCredits";
import {
  ActionRow,
  DownloadAction,
  FileRow,
  Note,
  PrimaryAction,
  STUDIO_GRID,
  STUDIO_HEIGHT,
  SecondaryAction,
  StartOverAction,
  StudioFrame,
  StudioStage,
  ToolIcon,
} from "@/components/tool/kit";
import {
  HistoryButton,
  HistoryEmpty,
  HistoryList,
  HistoryPager,
  HistoryRow,
  HistorySection,
  HistorySkeleton,
  HistoryThumb,
} from "@/components/tool/kit/History";
import { FileThumb } from "@/components/tool/viewer/Filmstrip";
import { ImageViewer, ViewTabs, type ViewMode } from "@/components/tool/viewer/ImageViewer";
import { CreditGate } from "@/components/tool/paid/CreditGate";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { asFileList } from "@/lib/held-file";
import { EngineRow } from "@/components/tool/paid/EngineRow";
import { DoneLine } from "@/components/tool/compress/SizeMeter";
import { StudioDropzone } from "@/components/tool/studio/StudioDropzone";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { formatRemainingHoursVerbose, formatRemainingWindow, getRetentionTone } from "@/lib/storage/retention";
import { upscaleJobRequest, upscaleRetryRequest } from "@/lib/worker/paid-requests";
import type { StudioImage } from "@/components/tool/studio/types";
import { useImageQueue } from "@/components/tool/studio/useImageQueue";
import {
  DEFAULT_UPSCALE_SETTINGS,
  SAMPLE_UPSCALE_IMAGES,
  fitUpscaleSettings,
  formatBytes,
  formatElapsedClock,
  upscaleCredits,
  upscaleJobCredits,
  upscaleTarget,
  validateUpscaleRequest,
  type SampleUpscalePreset,
  type UpscaleJobSnapshot,
  type UpscaleJobStatus,
  type UpscaleSettings,
} from "./model";
import { UpscalerControls } from "./UpscalerControls";
import { apiFetch, newIdempotencyKey } from "@/lib/worker/client";
import { creditShortfall, errorText, isAuthRequired, readWorkerJson, type CreditShortfall } from "@/lib/worker/errors";

/** How the server prices an upscale, for the "new price" question. */
const PRICE_REASON = "The server measured your image";

/** The server's status. Only `state` is certain; the worker may leave the details out. */
type GpuStatusPayload = {
  state: "ready" | "booting" | "sleeping" | "error";
  warmupState?: "ready" | "loading" | "error";
  proUpscalerReady?: boolean;
  bootElapsedMs?: number;
};

const ACTIVE_STATUSES = new Set([
  "queued",
  "waiting_for_server",
  "upscaling",
  "post_processing",
]);
const ITEMS_PER_PAGE = 5;

/** Plain-language job states. The server's own stage text stays in the tooltip. */
const STATUS_LABELS: Record<UpscaleJobStatus, string> = {
  queued: "Queued",
  waiting_for_server: "Starting the server",
  upscaling: "Upscaling",
  post_processing: "Saving",
  completed: "Ready",
  failed: "Failed",
};

/** Both left-hand blocks (tool, history) share the column beside the sticky rail. */
const LEFT_COLUMN = "lg:col-start-1 lg:self-stretch";

function tierLabel(tier: UpscaleJobSnapshot["tier"]) {
  return tier === "pro" ? "Best detail" : "Fast";
}

/** "21h 59m left" at the end of a row; it turns coral, then red, as the file's last hours run out. */
function TimeLeft({ expiresAt, nowMs }: { expiresAt: number; nowMs: number }) {
  const tone = getRetentionTone(expiresAt, nowMs);
  return (
    <span
      title={formatRemainingHoursVerbose(expiresAt, nowMs)}
      className={`whitespace-nowrap ${tone === "healthy" ? "" : tone === "warning" ? "text-accent-text" : "text-danger"}`}
    >
      {formatRemainingWindow(expiresAt, nowMs).replace("remaining", "left")}
    </span>
  );
}

async function buildSampleImageFile(preset: SampleUpscalePreset): Promise<StudioImage> {
  const canvas = document.createElement("canvas");
  canvas.width = preset.width;
  canvas.height = preset.height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    if (preset.id === "portrait-photo") {
      const sky = ctx.createLinearGradient(0, 0, preset.width, preset.height);
      sky.addColorStop(0, "#f5d0a9");
      sky.addColorStop(0.55, "#e09f7d");
      sky.addColorStop(1, "#3b2f4a");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, preset.width, preset.height);

      ctx.fillStyle = "rgba(255, 224, 178, 0.35)";
      ctx.beginPath();
      ctx.arc(preset.width * 0.72, preset.height * 0.25, 42, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#2b2233";
      ctx.beginPath();
      ctx.arc(preset.width * 0.45, preset.height * 0.42, 40, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(preset.width * 0.45, preset.height * 0.88, 72, 54, 0, Math.PI, 0);
      ctx.fill();

      ctx.fillStyle = "#d99b78";
      ctx.beginPath();
      ctx.arc(preset.width * 0.45, preset.height * 0.44, 28, 0, Math.PI * 2);
      ctx.fill();
    } else if (preset.id === "vector-poster") {
      ctx.fillStyle = "#fbfaf6";
      ctx.fillRect(0, 0, preset.width, preset.height);
      ctx.fillStyle = "#141416";
      ctx.fillRect(18, 18, preset.width - 36, 6);
      ctx.fillStyle = "#d95d39";
      ctx.beginPath();
      ctx.arc(preset.width * 0.5, preset.height * 0.5, 62, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fbfaf6";
      ctx.beginPath();
      ctx.arc(preset.width * 0.56, preset.height * 0.46, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#141416";
      ctx.font = "bold 22px system-ui, sans-serif";
      ctx.fillText("STUDIO 04", 20, 56);
      ctx.font = "12px monospace";
      ctx.fillText("4X VECTOR RESTORE", 20, preset.height - 24);
    } else {
      const bg = ctx.createRadialGradient(
        preset.width * 0.5,
        preset.height * 0.45,
        12,
        preset.width * 0.5,
        preset.height * 0.5,
        170,
      );
      bg.addColorStop(0, "#ffffff");
      bg.addColorStop(1, "#e7e2d8");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, preset.width, preset.height);

      ctx.fillStyle = "#1f2421";
      ctx.fillRect(preset.width * 0.42, 34, preset.width * 0.16, 26);
      ctx.fillStyle = "#2b6e5c";
      ctx.beginPath();
      ctx.roundRect(preset.width * 0.34, 62, preset.width * 0.32, 134, 18);
      ctx.fill();
      ctx.fillStyle = "#faf8f3";
      ctx.fillRect(preset.width * 0.37, 96, preset.width * 0.26, 64);
      ctx.fillStyle = "#1f2421";
      ctx.font = "bold 11px sans-serif";
      ctx.fillText("SERUM 4X", preset.width * 0.39, 124);
      ctx.font = "9px monospace";
      ctx.fillText("NET 50 ML", preset.width * 0.39, 144);
    }
  }

  const mimeType = preset.fileName.endsWith(".jpg") ? "image/jpeg" : "image/png";
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas sample generation failed."))),
      mimeType,
      0.72,
    );
  });

  const file = new File([blob], preset.fileName, { type: mimeType });
  return {
    id: `sample_${preset.id}_${Date.now()}`,
    file,
    preview: URL.createObjectURL(blob),
    width: preset.width,
    height: preset.height,
  };
}

export function UpscalerStudio({ maxSizeMB }: { maxSizeMB: number }) {
  const effectiveMaxSizeMB = Math.min(maxSizeMB, 25);
  const { isLoaded, isSignedIn } = useAuthSession();
  const queue = useImageQueue({
    maxFiles: 1,
    maxSizeMB: effectiveMaxSizeMB,
    formatHint: "JPG, PNG, WebP, AVIF, or HEIC",
    noun: "image",
  });

  const [settings, setSettings] = useState<UpscaleSettings>(DEFAULT_UPSCALE_SETTINGS);
  const [sampleItem, setSampleItem] = useState<StudioImage | null>(null);
  const samplePreviewRef = useRef<string | null>(null);

  const [gpuStatus, setGpuStatus] = useState<GpuStatusPayload | null>(null);
  const [jobs, setJobs] = useState<UpscaleJobSnapshot[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [wakingGpu, setWakingGpu] = useState(false);
  /** The job started from the image on the stage, so its progress and result show there. */
  const [featuredJobId, setFeaturedJobId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /** Why the last run didn't start: shown under the run button, where it was pressed. */
  const [runError, setRunError] = useState<string | null>(null);
  const [showCreditGate, setShowCreditGate] = useState(false);
  /** The worker said 402: shown in the gate with both numbers. Nothing is sent again by itself. */
  const [shortfall, setShortfall] = useState<CreditShortfall | null>(null);
  /** The worker said 409: the run costs more than shown. It goes again only from the gate's "Run it". */
  const [priceAsk, setPriceAsk] = useState<PriceAsk | null>(null);
  const credits = useCredits();

  const [compareJobId, setCompareJobId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("compare");
  const [page, setPage] = useState(1);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const stagedSource = queue.activeItem ?? sampleItem;
  const stagedSourceId = stagedSource?.id ?? null;

  useHeldFile(stagedSource?.file ?? null, (file, held) => {
    if (held && typeof held === "object") setSettings((current) => ({ ...current, ...(held as UpscaleSettings) }));
    queue.acceptFiles(asFileList(file));
  });

  // A different image on the stage means the previous run no longer belongs there.
  // Also fit scale and size limit to the image: a limit that wouldn't make it larger is turned off, and a
  // result over ~4K drops to 2× or the 4K limit, so nobody pays for a result no bigger than what they have.
  useEffect(() => {
    setFeaturedJobId(null);
    if (!stagedSource?.width || !stagedSource?.height) return;
    setSettings((cur) => fitUpscaleSettings(stagedSource.width ?? 0, stagedSource.height ?? 0, cur));
  }, [stagedSourceId, stagedSource?.width, stagedSource?.height]);

  useEffect(() => {
    return () => {
      if (samplePreviewRef.current) {
        URL.revokeObjectURL(samplePreviewRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (queue.activeItem && samplePreviewRef.current) {
      URL.revokeObjectURL(samplePreviewRef.current);
      samplePreviewRef.current = null;
      setSampleItem(null);
    }
  }, [queue.activeItem]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const hasActiveJobs = useMemo(
    () => jobs.some((job) => ACTIVE_STATUSES.has(job.status)),
    [jobs],
  );
  // A finished or failed upscale settles its credits: read the balance again.
  useRefreshWhenJobsEnd(jobs, (job) => ACTIVE_STATUSES.has(job.status));

  const fetchStatus = useCallback(async (force = false) => {
    // The server is only asked about by someone who can use it.
    if (!isSignedIn) return;
    try {
      const res = await apiFetch(`/api/image/upscale/status${force ? "?force=1" : ""}`, {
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
      const res = await apiFetch("/api/image/upscale/jobs", { cache: "no-store" });
      if (res.status === 401) return;
      if (!res.ok) return;
      const data = (await res.json()) as {
        jobs?: UpscaleJobSnapshot[];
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
    // Signed out, nothing is polled: the server is not theirs to watch.
    if (!isSignedIn) return;
    const intervalMs = hasActiveJobs ? 1000 : gpuStatus?.state === "booting" ? 4000 : 25000;
    const timer = window.setInterval(() => {
      void fetchJobs();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [fetchJobs, gpuStatus?.state, hasActiveJobs, isSignedIn]);

  const compareJob = useMemo(() => {
    if (!compareJobId) return null;
    return jobs.find((j) => j.id === compareJobId && j.status === "completed") ?? null;
  }, [compareJobId, jobs]);

  const totalPages = Math.max(1, Math.ceil(jobs.length / ITEMS_PER_PAGE));
  const safePage = Math.min(page, totalPages);
  const pagedJobs = jobs.slice((safePage - 1) * ITEMS_PER_PAGE, safePage * ITEMS_PER_PAGE);

  function handlePatch(patch: Partial<UpscaleSettings>) {
    setSettings((cur) => ({ ...cur, ...patch }));
  }

  function handleQueueFileChange(event: ChangeEvent<HTMLInputElement>) {
    setCompareJobId(null);
    setErrorMsg(null);
    queue.onPick(event);
  }

  async function handleSelectSample(preset: SampleUpscalePreset) {
    setCompareJobId(null);
    setErrorMsg(null);
    queue.clearAll();
    try {
      const sample = await buildSampleImageFile(preset);
      if (samplePreviewRef.current) {
        URL.revokeObjectURL(samplePreviewRef.current);
      }
      samplePreviewRef.current = sample.preview;
      setSampleItem(sample);
      setSettings((cur) => ({
        ...cur,
        tier: preset.suggestedTier,
        engineModel: preset.suggestedModel,
        profile: preset.suggestedProfile,
      }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not generate sample image.");
    }
  }

  async function handleWakeGpu() {
    if (!isSignedIn) {
      setShowCreditGate(true);
      return;
    }
    setWakingGpu(true);
    try {
      const res = await apiFetch("/api/image/upscale/status", { method: "POST" });
      const data = await readWorkerJson<{ status?: GpuStatusPayload }>(res);
      if (data.status?.state) setGpuStatus(data.status);
    } catch (err) {
      if (isAuthRequired(err)) setShowCreditGate(true);
      else setErrorMsg(errorText(err, "Could not wake the server. Try again."));
    } finally {
      setWakingGpu(false);
    }
  }

  /**
   * Starts an upscale of the image on the stage. `confirmed` is the price the person said yes to after the
   * server asked for more (409); otherwise the ceiling is the price on screen.
   */
  async function handleSubmitJob(confirmed?: number) {
    if (!stagedSource) return;
    if (!isSignedIn) {
      setShowCreditGate(true);
      return;
    }

    const check = validateUpscaleRequest({
      width: stagedSource.width,
      height: stagedSource.height,
      factor: settings.factor,
      targetPreset: settings.targetPreset,
      byteLength: stagedSource.file.size,
    });
    if (!check.ok) {
      setRunError(check.reason || "Image exceeds upscaler limits.");
      return;
    }

    setErrorMsg(null);
    setRunError(null);
    setSubmitting(true);
    // One key per click: a resent request still starts one job.
    const idempotencyKey = newIdempotencyKey();
    const ceiling = confirmed ?? ceilingFor(creditCost);

    try {
      const request = upscaleJobRequest(
        { file: stagedSource.file, width: stagedSource.width ?? 0, height: stagedSource.height ?? 0, settings },
        { maxCredits: ceiling, idempotencyKey },
      );
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{ job?: UpscaleJobSnapshot }>(res);
      const job = data.job;
      if (!job) throw new Error("Could not submit upscale job.");

      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      setPage(1);
      setFeaturedJobId(job.id);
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
      else setRunError(errorText(err, "Could not submit upscale job."));
    } finally {
      setSubmitting(false);
    }
  }

  /** Runs a job again as a new one, for `ceiling` at most: the price its panel showed, or one said yes to. */
  async function handleRetryJob(id: string, ceiling: number) {
    if (!isSignedIn) {
      setShowCreditGate(true);
      return;
    }
    setErrorMsg(null);
    try {
      const request = upscaleRetryRequest(id, { maxCredits: ceiling, idempotencyKey: newIdempotencyKey() });
      const res = await apiFetch(request.path, request.init);
      const data = await readWorkerJson<{ job?: UpscaleJobSnapshot }>(res);
      const job = data.job;
      if (!job) throw new Error("Could not retry this upscale job.");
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
      else setErrorMsg(errorText(err, "Could not retry this upscale job."));
    }
  }

  async function handleDeleteJob(id: string) {
    try {
      const res = await apiFetch(`/api/image/upscale/jobs/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      await readWorkerJson<Record<string, unknown>>(res);
    } catch (err) {
      if (isAuthRequired(err)) setShowCreditGate(true);
      else setErrorMsg(errorText(err, "Cannot delete job right now."));
      return;
    }
    if (compareJobId === id) setCompareJobId(null);
    setJobs((prev) => prev.filter((j) => j.id !== id));
  }

  const targetDims = upscaleTarget(
    stagedSource?.width ?? 0,
    stagedSource?.height ?? 0,
    settings.factor,
    settings.targetPreset,
  );
  const upscaleValidation = stagedSource
    ? validateUpscaleRequest({
        width: stagedSource.width,
        height: stagedSource.height,
        factor: settings.factor,
        targetPreset: settings.targetPreset,
        byteLength: stagedSource.file.size,
      })
    : null;
  const creditCost = upscaleCredits(
    settings.tier,
    settings.factor,
    targetDims.width,
    targetDims.height,
  );

  const featuredJob = featuredJobId ? (jobs.find((job) => job.id === featuredJobId) ?? null) : null;
  const finishedFeatured =
    featuredJob && featuredJob.status === "completed" && featuredJob.outputUrl ? featuredJob : null;
  /** The finished upscale shown on the stage: one opened from the list, or the run that just ended. */
  const resultJob = compareJob?.outputUrl ? compareJob : finishedFeatured;
  const runningJob =
    !resultJob && featuredJob && ACTIVE_STATUSES.has(featuredJob.status) ? featuredJob : null;
  const failedJob = !resultJob && featuredJob?.status === "failed" ? featuredJob : null;

  const needsSignIn = isLoaded && !isSignedIn;
  const hasTarget = targetDims.width > 0 && targetDims.height > 0;
  const targetText = `${targetDims.width} × ${targetDims.height}`;
  const runLabel = !stagedSource
    ? "Upscale image"
    : needsSignIn
      ? `Sign in to upscale ${settings.factor}×`
      : settings.targetPreset === "exact"
        ? hasTarget
          ? `Upscale ${settings.factor}× to ${targetText}`
          : `Upscale ${settings.factor}×`
        : hasTarget
          ? `Upscale to ${targetText}`
          : "Upscale image";
  /** Credits a failed upscale is giving back that the balance on screen doesn't show yet. */
  const creditsBackFor = useCreditsBack(jobs, (job) => job.status === "failed");
  /** The cost against the balance; a run the balance can't cover (or an account on hold) keeps its button off. */
  const runCredits = useRunCredits(
    stagedSource && hasTarget ? creditCost : null,
    stagedSource && hasTarget ? creditCost : null,
    creditsBackFor(failedJob),
  );
  const blockLabel = stagedSource && !needsSignIn ? runCredits.blockLabel : null;
  /** Short of credits: a cheaper setting for the same image that the balance covers (Fast, then 2×). */
  const cheaper = (() => {
    const total = runCredits.total;
    if (!runCredits.short || !stagedSource?.width || !stagedSource.height || total === null) return null;
    if (settings.tier === "pro") {
      const fast = upscaleCredits("free", settings.factor, targetDims.width, targetDims.height);
      if (fast < creditCost && fast <= total) {
        return {
          label: `Fast costs ${creditWord(fast)}`,
          onSwitch: () =>
            handlePatch({ tier: "free", engineModel: settings.engineModel === "seedvr2_3b" ? "ultrasharp_v2_lite" : settings.engineModel }),
        };
      }
    }
    if (settings.factor === 4 && settings.targetPreset === "exact") {
      const twoX = upscaleTarget(stagedSource.width, stagedSource.height, 2, "exact");
      const cost = upscaleCredits(settings.tier, 2, twoX.width, twoX.height);
      if (cost < creditCost && cost <= total) return { label: `2× costs ${creditWord(cost)}`, onSwitch: () => handlePatch({ factor: 2 }) };
    }
    return null;
  })();

  const serverState = gpuStatus?.state ?? null;
  const serverText = needsSignIn
    ? "Sign in to start the server."
    : !gpuStatus
      ? "Checking the server…"
      : serverState === "ready"
        ? "Server ready"
        : serverState === "booting"
          ? gpuStatus.bootElapsedMs
            ? `Server starting · ${formatElapsedClock(gpuStatus.bootElapsedMs)}`
            : "Server starting…"
          : serverState === "error"
            ? "Server hit an error. Try waking it."
            : "Server asleep. It wakes when you upscale.";
  function dismissResult() {
    setCompareJobId(null);
    setFeaturedJobId(null);
  }

  function clearSource() {
    queue.clearAll();
    setSampleItem(null);
    setRunError(null);
  }

  function startOver() {
    dismissResult();
    clearSource();
  }

  return (
    <>
      <StudioFrame
        id="image-upscaler"
        label="Image upscaler studio"
        fill={false}
        gridClassName={`${STUDIO_GRID} lg:grid-rows-[auto_1fr]`}
      >
        {/* 1 · Image in, compare, result */}
        <StudioStage flush className={`lg:row-start-1 ${LEFT_COLUMN} ${STUDIO_HEIGHT}`}>
          {resultJob && resultJob.outputUrl ? (
            <>
              <FileRow
                flush
                className="border-b border-line"
                icon={<FileThumb src={resultJob.sourceUrl ?? resultJob.outputUrl} />}
                name={resultJob.sourceFileName}
                meta={`${resultJob.originalWidth || "?"} × ${resultJob.originalHeight || "?"} → ${
                  resultJob.width || "?"
                } × ${resultJob.height || "?"} px`}
                onRemove={dismissResult}
              >
                {resultJob.sourceUrl ? (
                  <ViewTabs mode={viewMode} onChange={setViewMode} afterLabel={`Upscaled ${resultJob.factor}×`} />
                ) : null}
              </FileRow>

              <ImageViewer
                title={resultJob.sourceFileName}
                before={{
                  src: resultJob.sourceUrl ?? resultJob.outputUrl,
                  width: resultJob.sourceUrl ? resultJob.originalWidth || resultJob.width : resultJob.width,
                  height: resultJob.sourceUrl ? resultJob.originalHeight || resultJob.height : resultJob.height,
                  label: resultJob.sourceUrl ? "Original" : "Upscaled",
                  note: resultJob.sourceUrl ? `${resultJob.originalWidth} × ${resultJob.originalHeight}` : undefined,
                }}
                after={
                  resultJob.sourceUrl
                    ? {
                        src: resultJob.outputUrl,
                        width: resultJob.width,
                        height: resultJob.height,
                        label: `Upscaled ${resultJob.factor}×`,
                        note: `${resultJob.width} × ${resultJob.height}`,
                      }
                    : null
                }
                mode={viewMode}
                onModeChange={setViewMode}
              />
            </>
          ) : !stagedSource ? (
            <StudioDropzone
              title="Drop an image to upscale"
              description="Make it 2× or 4× larger with sharper detail, then compare before and after."
              buttonLabel="Choose an image"
              limits={`JPG, PNG, WebP, AVIF or HEIC · up to ${effectiveMaxSizeMB} MB · max ~4K output`}
              note="Runs on our server. Results are kept for 24 hours."
              onChoose={() => queue.openPicker()}
              dragging={queue.dragging}
              onDragOver={queue.onDragOver}
              onDragLeave={queue.onDragLeave}
              onDrop={queue.onDrop}
            >
              <div className="flex flex-wrap items-center justify-center gap-1.5 text-[13px]">
                <span className="mr-1 text-faint max-sm:basis-full">Or try a sample</span>
                {SAMPLE_UPSCALE_IMAGES.map((sample) => (
                  <button
                    key={sample.id}
                    type="button"
                    onClick={() => void handleSelectSample(sample)}
                    title={sample.label}
                    aria-label={`Try the sample ${sample.label}`}
                    className="h-8 rounded-full border border-line-strong bg-raised px-3 font-medium text-muted transition-colors hover:border-faint/70 hover:text-ink active:bg-hover max-lg:h-10 max-lg:px-3.5"
                  >
                    {/* "Golden Portrait" -> "Portrait": enough to pick by. */}
                    {sample.label.split(" ").pop()}
                  </button>
                ))}
              </div>
            </StudioDropzone>
          ) : (
            <div
              className="flex min-h-0 flex-1 flex-col"
              onDragOver={queue.onDragOver}
              onDragLeave={queue.onDragLeave}
              onDrop={queue.onDrop}
            >
              <FileRow
                flush
                className="border-b border-line"
                icon={<FileThumb src={stagedSource.preview} />}
                name={stagedSource.file.name}
                meta={
                  stagedSource.width && stagedSource.height ? (
                    <>
                      {stagedSource.width} × {stagedSource.height}
                      {hasTarget ? ` → ${targetText}` : ""} px
                      <span className="max-sm:hidden"> · {formatBytes(stagedSource.file.size)}</span>
                    </>
                  ) : (
                    formatBytes(stagedSource.file.size)
                  )
                }
                onReplace={() => queue.openPicker()}
                onRemove={clearSource}
              />

              {failedJob ? (
                <Note tone="error" className="mx-3 mt-3 shrink-0">
                  {failedJob.error || "The upscale failed."} Change a setting or try again.
                </Note>
              ) : null}

              <ImageViewer
                title={stagedSource.file.name}
                before={{
                  src: stagedSource.preview,
                  width: stagedSource.width ?? 1,
                  height: stagedSource.height ?? 1,
                  label: "Original",
                  note: stagedSource.width ? `${stagedSource.width} × ${stagedSource.height}` : undefined,
                  alt: stagedSource.file.name,
                }}
                busy={submitting || Boolean(runningJob)}
                busyLabel={runningJob ? `${runningJob.progress}%` : "Uploading"}
                progress={runningJob ? runningJob.progress / 100 : undefined}
                dragging={queue.dragging}
                dropLabel="Drop to replace"
              />
            </div>
          )}

          <input
            ref={queue.inputRef}
            type="file"
            accept="image/*,.heic,.heif"
            tabIndex={-1}
            aria-label="Choose an image"
            className="sr-only"
            onChange={handleQueueFileChange}
          />

          {/* Drives the finished / problem sounds */}
          <span aria-hidden className="hidden" data-success={finishedFeatured?.id} data-error={errorMsg ?? runError ?? queue.error ?? undefined} />
          {queue.error ? <Note tone="error" className="m-3 shrink-0">{queue.error}</Note> : null}
          {errorMsg ? <Note tone="error" className="m-3 shrink-0">{errorMsg}</Note> : null}
        </StudioStage>

        {/* 2 · Action + settings (sticky on desktop, docked on phones) */}
        <StudioRail
          sticky
          label="Upscale settings"
          className="lg:col-start-2 lg:row-span-2 lg:row-start-1"
          action={
            resultJob?.downloadUrl ? (
              <>
                <DownloadAction
                  href={resultJob.downloadUrl}
                  filename={resultJob.fileName}
                  label={`Download ${resultJob.format.toUpperCase()}`}
                  hint={
                    <DoneLine>
                      {resultJob.width} × {resultJob.height} px
                      {resultJob.byteLength ? ` · ${formatBytes(resultJob.byteLength)}` : ""}
                    </DoneLine>
                  }
                />
                <ActionRow>
                  {/* Free: it only goes back to the image and its settings (running again is the run button's job). */}
                  {stagedSource ? (
                    <SecondaryAction onClick={dismissResult}>{compareJob ? "Back to image" : "Change settings"}</SecondaryAction>
                  ) : null}
                  <StartOverAction onClick={startOver} label="New image" />
                </ActionRow>
              </>
            ) : (
              <>
              <PrimaryAction
                label={blockLabel ?? runLabel}
                busyLabel={runningJob ? `${STATUS_LABELS[runningJob.status]}…` : "Uploading…"}
                icon={
                  stagedSource && needsSignIn ? (
                    <Lock size={15} aria-hidden />
                  ) : (
                    <AppIcon path="/image/upscaler" size={17} />
                  )
                }
                busy={submitting || Boolean(runningJob)}
                progress={runningJob ? runningJob.progress / 100 : undefined}
                disabled={!stagedSource || Boolean(upscaleValidation && !upscaleValidation.ok) || Boolean(blockLabel)}
                onClick={() => void handleSubmitJob()}
                hint={
                  !stagedSource
                    ? "Add an image to get started"
                    : upscaleValidation && !upscaleValidation.ok
                      ? upscaleValidation.notLarger
                        ? "Turn the size limit off, or pick a larger one"
                        : "Adjust scale or limit to 4K to continue"
                      : <RunCost cost={creditCost} tail="saved for 24 hours" />
                }
              />
              {runningJob ? (
                <p role="status" className="mt-1 text-[13px] leading-snug text-faint">
                  Safe to leave. Saved under Your upscales.
                </p>
              ) : null}
              {runCredits.notice && stagedSource && !runningJob && !submitting ? (
                <CreditShortNotice cost={creditCost} cheaper={cheaper} className="mt-2.5" />
              ) : null}
              {runError && !submitting ? (
                <Note tone="error" className="mt-2.5">
                  {runError}
                </Note>
              ) : null}
              </>
            )
          }
        >
          <UpscalerControls
            settings={settings}
            onPatch={handlePatch}
            onReset={() => setSettings(DEFAULT_UPSCALE_SETTINGS)}
            sourceWidth={stagedSource?.width ?? 0}
            sourceHeight={stagedSource?.height ?? 0}
            hasImage={Boolean(stagedSource)}
            proUpscalerReady={Boolean(gpuStatus?.proUpscalerReady)}
            disabled={submitting}
          />

          {needsSignIn ? (
            <EngineRow
              state="asleep"
              label={serverText}
              actionLabel="Sign in"
              onAction={() => setShowCreditGate(true)}
              icon={<Lock size={14} aria-hidden />}
            />
          ) : (
            <EngineRow
              state={serverState === "ready" ? "ready" : serverState === "booting" ? "booting" : serverState === "error" ? "error" : "asleep"}
              label={serverText}
              actionLabel={gpuStatus && gpuStatus.state !== "ready" ? "Wake now" : "Refresh"}
              onAction={gpuStatus && gpuStatus.state !== "ready" ? () => void handleWakeGpu() : () => void fetchStatus(true)}
              busy={wakingGpu}
              icon={
                gpuStatus && gpuStatus.state !== "ready" ? <Zap size={14} aria-hidden /> : <RefreshCw size={14} aria-hidden />
              }
            />
          )}
        </StudioRail>

        {/* 3 · Everything upscaled in the last 24 hours */}
        <div className={`min-w-0 border-t border-line lg:row-start-2 ${LEFT_COLUMN}`}>
          <HistorySection
            title="Your upscales"
            label="Your upscaled images"
            count={jobs.length}
            note="Kept for 24 hours. Older items may be cleared sooner when space is needed."
            pager={
              jobs.length > ITEMS_PER_PAGE ? (
                <HistoryPager page={safePage} pages={totalPages} onPage={setPage} />
              ) : null
            }
          >
            {!isLoaded ? (
              <HistorySkeleton rows={3} withThumb />
            ) : !isSignedIn ? (
              <HistoryEmpty>Sign in to upscale images and find them here from any device.</HistoryEmpty>
            ) : loadingJobs && jobs.length === 0 ? (
              <HistorySkeleton rows={3} withThumb />
            ) : jobs.length === 0 ? (
              <HistoryEmpty>Nothing here yet. Finished upscales show up in this list.</HistoryEmpty>
            ) : (
              <HistoryList>
                {pagedJobs.map((job) => {
                  const isRunning = ACTIVE_STATUSES.has(job.status);
                  const isFailed = job.status === "failed";

                  return (
                    <HistoryRow
                      key={job.id}
                      active={resultJob?.id === job.id}
                      thumb={
                        <HistoryThumb src={job.outputUrl}>
                          {isRunning ? (
                            <Loader2 size={18} className="animate-spin text-accent" aria-hidden />
                          ) : (
                            <ImageIcon size={18} aria-hidden />
                          )}
                        </HistoryThumb>
                      }
                      title={job.sourceFileName}
                      metaTitle={`${job.modelLabel} · ${job.precision}${isRunning ? "" : ` · took ${formatElapsedClock(job.elapsedMs)}`}`}
                      meta={
                        <>
                          {job.originalWidth || "?"} × {job.originalHeight || "?"} → {job.width || "?"} ×{" "}
                          {job.height || "?"}
                          {" · "}
                          {job.format.toUpperCase()}
                          {job.byteLength ? ` · ${formatBytes(job.byteLength)}` : ""}
                          {" · "}
                          {tierLabel(job.tier)}
                          {isRunning ? ` · ${formatElapsedClock(nowMs - job.createdAt)}` : ""}
                          {job.status === "completed" && job.expiresAt ? (
                            <>
                              {" · "}
                              <TimeLeft expiresAt={job.expiresAt} nowMs={nowMs} />
                            </>
                          ) : null}
                        </>
                      }
                      progress={isRunning ? job.progress : undefined}
                      progressLabel={`${STATUS_LABELS[job.status]}…`}
                      progressTitle={job.stageLabel}
                      error={isFailed ? job.error || "Upscale failed." : undefined}
                      actions={
                        <>
                          {job.status === "completed" && job.outputUrl ? (
                            <>
                              <HistoryButton
                                onClick={() => setCompareJobId(job.id)}
                                icon={<Columns2 size={14} aria-hidden />}
                              >
                                Compare
                              </HistoryButton>
                              {job.downloadUrl ? (
                                <HistoryButton
                                  href={job.downloadUrl}
                                  filename={job.fileName}
                                  label={`Download ${job.fileName}`}
                                  icon={<Download size={14} aria-hidden />}
                                >
                                  Download
                                </HistoryButton>
                              ) : null}
                            </>
                          ) : null}
                          {!isRunning ? (
                            <>
                              {/* A new paid run: it asks first, with its price. */}
                              <PaidAgainIcon
                                label={`Upscale ${job.sourceFileName} again`}
                                title={`Upscale ${job.sourceFileName} again?`}
                                cost={upscaleJobCredits(job)}
                                back={creditsBackFor(job)}
                                onRun={() => void handleRetryJob(job.id, ceilingFor(upscaleJobCredits(job)))}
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
                    />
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
        action="upscale this image"
        cost={creditCost}
        file={stagedSource?.file}
        settings={settings}
      />
    </>
  );
}
