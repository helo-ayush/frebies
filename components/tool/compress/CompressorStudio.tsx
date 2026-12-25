"use client";

import { useEffect, useRef, useState } from "react";
import { Download, ImagePlus, Minimize2, Square } from "lucide-react";
import {
  ActionRow,
  Note,
  PrimaryAction,
  QuickPick,
  SecondaryAction,
  StartOverAction,
  StudioFrame,
  StudioStage,
} from "@/components/tool/kit";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { Filmstrip } from "@/components/tool/viewer/Filmstrip";
import { ImageViewer, type ViewMode } from "@/components/tool/viewer/ImageViewer";
import { StudioDropzone } from "@/components/tool/studio/StudioDropzone";
import { stripSource, useImageQueue } from "@/components/tool/studio/useImageQueue";
import type { StudioImage } from "@/components/tool/studio/types";
import { SizeMeter } from "./SizeMeter";
import { Spread } from "./Spread";
import { PILL_ROOM, StageFile } from "./StageFile";
import {
  ImageCompressSettings,
  DEFAULT_COMPRESS_SETTINGS,
  type CompressSettings,
} from "./ImageCompressSettings";
import { compressFile, type CompressOutcome, type CompressRequest } from "@/lib/image/compress";
import {
  FORMAT_LABEL,
  downloadBlob,
  formatBytes,
  outputFilename,
} from "@/lib/image/encode";
import { LIVE_PREVIEW_MAX_PIXELS, breathe, readImageSize } from "@/lib/image/decode";
import { failureSummary, imageErrorMessage } from "@/lib/image/errors";
import { asFileList } from "@/lib/held-file";
import { zipFiles } from "@/lib/image/zip";
import {
  maxEdgeOf,
  reductionPercent,
  resolveOutputFormat,
  targetBytes,
  targetLabel,
} from "./model";

/** An image that could not be compressed with the settings in `settingsKey`. */
type CompressFailure = { message: string; settingsKey: string };

function sourceFormat(file: File | undefined): string {
  if (!file) return "IMAGE";
  const ext = file.name.split(".").pop()?.toUpperCase();
  if (ext) return ext;
  const mime = file.type.split("/")[1]?.toUpperCase();
  return mime || "IMAGE";
}

type CompressorStudioResult = CompressOutcome & {
  previewUrl: string;
  name: string;
  /** What the file is, as it is shown: "WebP". */
  kind: string;
  /** The settings this file was made with. See `settingsKey` in the studio. */
  settingsKey: string;
};

function revokePreview(result: { previewUrl: string }) {
  if (result.previewUrl.startsWith("blob:")) URL.revokeObjectURL(result.previewUrl);
}

export function CompressorStudio() {
  const {
    items,
    activeItem,
    setActiveId,
    openPicker,
    dragging,
    error,
    inputRef,
    onPick,
    onDragOver,
    onDragLeave,
    onDrop,
    removeItem,
    clearAll,
    acceptFiles,
  } = useImageQueue({
    // No limit on file size or count: everything runs on this device.
    formatHint: "JPG, PNG, WebP, AVIF, HEIC or BMP",
    thumbnails: true,
  });

  useHeldFile(activeItem?.file ?? null, (file, _settings, more) => acceptFiles(asFileList(file, more)));

  const [settings, setSettings] = useState<CompressSettings>(DEFAULT_COMPRESS_SETTINGS);
  const [viewMode, setViewMode] = useState<ViewMode>("compare");
  /** A batch opens as prints on a table; a click on one shows it large. */
  const [table, setTable] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"success" | "error" | "info">("success");
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number; name?: string } | null>(null);
  const [results, setResults] = useState<Record<string, CompressorStudioResult>>({});
  const [failures, setFailures] = useState<Record<string, CompressFailure>>({});
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
  /** The page was left: a run still going ends without saving anything. */
  const gone = useRef(false);
  /** A very large image that waits for the Compress key instead of compressing live. */
  const [heldForKey, setHeldForKey] = useState<string | null>(null);
  /** One compression at a time, previews and batch alike, so two big images never share memory. */
  const workRef = useRef<Promise<unknown>>(Promise.resolve());
  function exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = workRef.current.then(job, job);
    workRef.current = run.catch(() => undefined);
    return run;
  }

  const resultsRef = useRef<Record<string, CompressorStudioResult>>({});
  resultsRef.current = results;

  // Clean up object URLs on unmount
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stopRef.current = true;
      Object.values(resultsRef.current).forEach((res) => {
        if (res.previewUrl && res.previewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(res.previewUrl);
        }
      });
    };
  }, []);

  function patchSettings(patch: Partial<CompressSettings>) {
    setSettings((curr) => ({ ...curr, ...patch }));
    setNotice(null);
  }

  function resetSettings() {
    setSettings(DEFAULT_COMPRESS_SETTINGS);
    setNotice(null);
  }

  const dimensions =
    activeItem?.width && activeItem.height
      ? { width: activeItem.width, height: activeItem.height }
      : null;

  // The one place the options for a compress call are built: the live preview,
  // the batch run and the ZIP download all go through `compressItem` below.
  const sharedOptions = {
    goal: settings.goal,
    quality: settings.quality,
    targetBytes: targetBytes(settings),
    percent: settings.percent,
    maxEdge: settings.resizeMode === "maxEdge" ? settings.maxEdgePx : maxEdgeOf(settings),
    scalePercent: settings.resizeMode === "scale" ? settings.scalePercent : undefined,
    customWidth: settings.resizeMode === "custom" ? settings.customWidth : undefined,
    customHeight: settings.resizeMode === "custom" ? settings.customHeight : undefined,
    keepOriginalIfLarger: settings.keepSmaller,
    sharpen: settings.sharpenAmount > 0 ? settings.sharpenAmount : settings.sharpen ? 0.3 : 0,
    grayscale: settings.grayscale,
  };

  function compressOptions(file: File, size?: { width?: number; height?: number }): CompressRequest {
    const format = resolveOutputFormat(settings, file, size);
    return {
      ...sharedOptions,
      // Someone who asks for a JPG gets a JPG, even when the PNG was smaller: only a file that already is
      // the wanted format (or "Auto") may be handed back as it came.
      keepOriginalIfLarger: settings.keepSmaller && (settings.format === "auto" || file.type === `image/${format}`),
      sourceSize: size ? { width: size.width, height: size.height } : undefined,
      format,
      backgroundColor:
        !settings.preserveAlpha || format === "jpeg" ? settings.backgroundColor : null,
    };
  }

  // Everything a compress call reads, as one string. It is built from the same
  // object as the options, so the two cannot drift. A stored result only counts
  // while the key it was made with still matches, so nothing made with older
  // settings can be shown as ready or end up in a download.
  const settingsKey = JSON.stringify([
    sharedOptions,
    settings.format,
    settings.preserveAlpha,
    settings.backgroundColor,
  ]);
  const settingsKeyRef = useRef(settingsKey);
  settingsKeyRef.current = settingsKey;

  function currentResult(id: string): CompressorStudioResult | null {
    const res = results[id];
    return res && res.settingsKey === settingsKey ? res : null;
  }

  function currentFailure(id: string): CompressFailure | null {
    const failure = failures[id];
    return failure && failure.settingsKey === settingsKey ? failure : null;
  }

  function setFailure(id: string, failure: CompressFailure | null) {
    setFailures((prev) => {
      if (!failure && !prev[id]) return prev;
      const next = { ...prev };
      if (failure) next[id] = failure;
      else delete next[id];
      return next;
    });
  }

  /** Made with the current settings: safe to download. */
  const activeResult = activeItem ? currentResult(activeItem.id) : null;
  const activeFailure = activeItem && !activeResult ? currentFailure(activeItem.id) : null;
  /** What the preview draws: this image's last render, kept on screen while a new one is made. */
  const shownResult = activeItem ? (results[activeItem.id] ?? null) : null;

  // Settings changed (or another image came on screen): drop every result made
  // with other settings. Only the image on screen keeps its old render, purely
  // as a picture, until the live preview replaces it.
  useEffect(() => {
    const keepId = activeItem?.id;
    const staleIds = Object.entries(resultsRef.current)
      .filter(([id, res]) => res.settingsKey !== settingsKey && id !== keepId)
      .map(([id]) => id);
    if (staleIds.length === 0) return;
    staleIds.forEach((id) => revokePreview(resultsRef.current[id]));
    setResults((prev) =>
      Object.fromEntries(
        Object.entries(prev).filter(
          ([id, res]) => res.settingsKey === settingsKey || !staleIds.includes(id),
        ),
      ),
    );
  }, [settingsKey, activeItem?.id]);

  const origWidth = dimensions?.width || 1920;
  const origHeight = dimensions?.height || 1080;

  function handleCustomWidthChange(val: number) {
    const clamped = Math.max(16, val);
    patchSettings({ customWidth: clamped });
    if (settings.lockAspect && origWidth > 0) {
      const ratio = origHeight / origWidth;
      patchSettings({
        customWidth: clamped,
        customHeight: Math.max(16, Math.round(clamped * ratio)),
      });
    }
  }

  function handleCustomHeightChange(val: number) {
    const clamped = Math.max(16, val);
    patchSettings({ customHeight: clamped });
    if (settings.lockAspect && origHeight > 0) {
      const ratio = origWidth / origHeight;
      patchSettings({
        customHeight: clamped,
        customWidth: Math.max(16, Math.round(clamped * ratio)),
      });
    }
  }

  /** Compresses one image with the current settings. Every result is made here. */
  async function compressItem(item: StudioImage, signal?: AbortSignal): Promise<CompressorStudioResult> {
    const outcome = await compressFile(item.file, compressOptions(item.file, item), signal);
    return {
      ...outcome,
      previewUrl: URL.createObjectURL(outcome.blob),
      // The original kept as it is also keeps its own ending: its bytes are still a PNG, say.
      name: outcome.keptOriginal
        ? outputFilename(item.file.name, outcome.format, "-original").replace(/\.[^.]+$/, /\.[^./\\]+$/.exec(item.file.name)?.[0].toLowerCase() ?? "")
        : outputFilename(item.file.name, outcome.format, "-compressed"),
      kind: outcome.keptOriginal ? sourceFormat(item.file) : FORMAT_LABEL[outcome.format],
      settingsKey,
    };
  }

  /**
   * A result for every queued image, made with the settings in force when this
   * is called. Stored results are reused only if they match those settings;
   * anything missing or outdated is compressed again. An image that cannot be
   * done on this device is reported in `failed` and the rest carry on.
   */
  async function gatherResults(
    onStep?: (index: number, item: StudioImage) => void,
  ): Promise<{
    outputs: CompressorStudioResult[];
    failed: { id: string; name: string; message: string }[];
    stopped: boolean;
  }> {
    const runKey = settingsKey;
    const queue = items;
    const fresh: Record<string, CompressorStudioResult> = {};
    const outputs: CompressorStudioResult[] = [];
    const failed: { id: string; name: string; message: string }[] = [];
    let stopped = false;

    try {
      await exclusive(async () => {
        for (let i = 0; i < queue.length; i += 1) {
          if (stopRef.current) {
            stopped = true;
            break;
          }
          const item = queue[i];
          onStep?.(i, item);

          const existing: CompressorStudioResult | undefined = resultsRef.current[item.id];
          let entry = existing && existing.settingsKey === runKey ? existing : null;
          if (!entry) {
            try {
              entry = await compressItem(item);
              fresh[item.id] = entry;
            } catch (thrown) {
              failed.push({ id: item.id, name: item.file.name, message: imageErrorMessage(thrown) });
              continue;
            }
            await breathe();
          }
          outputs.push(entry);
        }
      });
    } catch (thrown) {
      Object.values(fresh).forEach(revokePreview);
      throw thrown;
    }

    if (gone.current) {
      Object.values(fresh).forEach(revokePreview);
      return { outputs: [], failed, stopped: true };
    }
    if (settingsKeyRef.current !== runKey) {
      // The settings moved on mid-run: hand the files back, but do not keep them.
      Object.values(fresh).forEach(revokePreview);
    } else {
      if (Object.keys(fresh).length > 0) {
        setResults((prev) => {
          for (const [id, entry] of Object.entries(fresh)) {
            const old = prev[id];
            if (old && old !== entry) revokePreview(old);
          }
          return { ...prev, ...fresh };
        });
      }
      setFailures((prev) => {
        const next = { ...prev };
        for (const id of Object.keys(fresh)) delete next[id];
        for (const entry of failed) next[entry.id] = { message: entry.message, settingsKey: runKey };
        return next;
      });
    }

    return { outputs, failed, stopped };
  }

  // Real-time live compression for active item
  const previewTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (previewTimerRef.current) {
      window.clearTimeout(previewTimerRef.current);
    }

    // Nothing to do without an image, or when it already has a result for these settings.
    if (!activeItem || resultsRef.current[activeItem.id]?.settingsKey === settingsKey) {
      setPreviewBusy(false);
      return;
    }

    let cancelled = false;
    const stop = new AbortController();
    setPreviewBusy(true);

    previewTimerRef.current = window.setTimeout(() => {
      void exclusive(async () => {
        // Superseded while it waited, or a batch run already made it.
        if (cancelled || resultsRef.current[activeItem.id]?.settingsKey === settingsKey) {
          if (!cancelled) setPreviewBusy(false);
          return;
        }
        // Very large pictures wait for the Compress key instead of compressing live.
        const size =
          activeItem.width && activeItem.height
            ? { width: activeItem.width, height: activeItem.height }
            : await readImageSize(activeItem.file);
        if (size && size.width * size.height > LIVE_PREVIEW_MAX_PIXELS) {
          if (!cancelled) {
            setPreviewBusy(false);
            setHeldForKey(activeItem.id);
          }
          return;
        }
        try {
          const entry = await compressItem(activeItem, stop.signal);
          // Superseded by newer settings or another image while it was encoding.
          if (cancelled) {
            revokePreview(entry);
            return;
          }
          setFailure(activeItem.id, null);
          setResults((prev) => {
            const old = prev[activeItem.id];
            if (old && old !== entry) revokePreview(old);
            return { ...prev, [activeItem.id]: entry };
          });
        } catch (err) {
          // No result could be made for these settings: stop showing the outdated one.
          if (!cancelled) {
            setFailure(activeItem.id, { message: imageErrorMessage(err), settingsKey });
            setResults((prev) => {
              const old = prev[activeItem.id];
              if (!old || old.settingsKey === settingsKey) return prev;
              revokePreview(old);
              const next = { ...prev };
              delete next[activeItem.id];
              return next;
            });
          }
        } finally {
          if (!cancelled) setPreviewBusy(false);
        }
      });
    }, 140);

    return () => {
      cancelled = true;
      stop.abort();
      if (previewTimerRef.current) {
        window.clearTimeout(previewTimerRef.current);
      }
    };
    // `settingsKey` covers every setting the compress call reads.
  }, [activeItem?.id, activeItem?.file, settingsKey]);

  async function saveZip(outputs: CompressorStudioResult[], failedNote = "") {
    const zip = await zipFiles(outputs.map((res) => ({ blob: res.blob, name: res.name })));
    if (gone.current) return;
    downloadBlob(zip, "frebies-compressed.zip");
    setNoticeTone(failedNote ? "error" : "success");
    setNotice(`Saved ZIP with ${outputs.length} compressed files.${failedNote ? ` ${failedNote}` : ""}`);
  }

  // Handle batch compression / download
  async function handleCompressAll() {
    if (items.length === 0 || busy) return;
    // One image, already compressed with these settings: just save it. Skipping the
    // busy state spares the page a redraw, which is slow next to a huge picture.
    const ready = items.length === 1 ? resultsRef.current[items[0].id] : undefined;
    if (ready && ready.settingsKey === settingsKey) {
      downloadBlob(ready.blob, ready.name);
      setNoticeTone("success");
      setNotice(`Saved ${ready.name} (${formatBytes(ready.bytes)}).`);
      return;
    }
    setBusy(true);
    setTable(true);
    setNotice(null);
    setProgress({ current: 0, total: items.length });
    stopRef.current = false;
    setStopping(false);

    try {
      const { outputs, failed, stopped } = await gatherResults((index, item) =>
        setProgress({ current: index + 1, total: items.length, name: item.file.name }),
      );
      const failedNote = failureSummary(failed, "compressed");

      if (stopped) {
        setNoticeTone("info");
        setNotice(
          `Stopped. ${outputs.length} of ${items.length} images are compressed; press Compress to do the rest.`,
        );
      } else if (outputs.length === 1) {
        downloadBlob(outputs[0].blob, outputs[0].name);
        setNoticeTone(failed.length ? "error" : "success");
        setNotice(
          failed.length
            ? `Saved ${outputs[0].name}. ${failedNote}`
            : `Saved ${outputs[0].name} (${formatBytes(outputs[0].bytes)}).`,
        );
      } else if (outputs.length > 1) {
        await saveZip(outputs, failedNote);
      } else if (failed.length) {
        setNoticeTone("error");
        setNotice(failedNote);
      }
    } catch (thrown) {
      setNoticeTone("error");
      setNotice(imageErrorMessage(thrown, "An error occurred during compression."));
    } finally {
      setBusy(false);
      setProgress(null);
      setStopping(false);
    }
  }

  function stopRun() {
    stopRef.current = true;
    setStopping(true);
  }

  async function handleDownloadZip() {
    if (items.length === 0) return;
    setBusy(true);
    stopRef.current = false;
    try {
      const { outputs, failed } = await gatherResults();
      if (outputs.length > 0) await saveZip(outputs, failureSummary(failed, "compressed"));
    } catch (err) {
      setNoticeTone("error");
      setNotice("Could not generate ZIP archive. Please download files individually.");
    } finally {
      setBusy(false);
    }
  }

  const totalInputBytes = items.reduce((sum, item) => sum + item.file.size, 0);
  const totalOutputBytes = items.reduce((sum, item) => {
    return sum + (currentResult(item.id)?.bytes ?? item.file.size);
  }, 0);

  const count = items.length;
  const isBatch = count > 1;
  const doneCount = items.filter((item) => currentResult(item.id)).length;
  const failedCount = items.filter((item) => !currentResult(item.id) && currentFailure(item.id)).length;
  /** Every image is compressed (or known not to fit on this device), with something to save. */
  const ready =
    count > 0 &&
    doneCount + failedCount === count &&
    (isBatch ? doneCount > 0 : Boolean(activeResult));
  /** A batch run is in flight (as opposed to a ZIP being packed for download). */
  const compressing = busy && progress !== null;
  const resized = Boolean(
    shownResult &&
      dimensions &&
      (shownResult.width !== dimensions.width || shownResult.height !== dimensions.height),
  );

  const goalPhrase =
    settings.goal === "target"
      ? targetBytes(settings) > 0
        ? ` to ${targetLabel(settings)}`
        : ""
      : settings.goal === "percent"
        ? ` by ${settings.percent}%`
        : ` at ${settings.quality}%`;

  function startOver() {
    clearAll();
    setTable(true);
    setFailures({});
    setNotice(null);
  }

  const heaviest = Math.max(1, ...items.map((item) => item.file.size));
  /** One to five sheets under a print: how heavy its file is next to the heaviest one. */
  const sheetsOf = (bytes: number) => Math.max(1, Math.round((bytes / heaviest) * 5));

  const fileButtons = (
    <>
      {/* A batch has its own add key at the end of the strip. */}
      {isBatch ? null : (
        <SecondaryAction onClick={() => openPicker()} icon={<ImagePlus size={16} strokeWidth={1.9} aria-hidden />}>
          Add images
        </SecondaryAction>
      )}
      <StartOverAction onClick={startOver} />
    </>
  );
  // On phones the dock keeps only the big button; these two sit under the file instead.
  // While a batch runs, the one key under it stops the run.
  const fileActions = compressing ? (
    <ActionRow>
      <SecondaryAction onClick={stopRun} disabled={stopping} icon={<Square size={12} aria-hidden />}>
        {stopping ? "Stopping…" : "Stop"}
      </SecondaryAction>
    </ActionRow>
  ) : count > 0 ? (
    <ActionRow className="max-lg:hidden">{fileButtons}</ActionRow>
  ) : null;

  const quick = (
    <QuickPick
      label="Maximum file size"
      value={settings.goal === "target" ? `${settings.targetValue} ${settings.targetUnit}` : null}
      options={["50 KB", "100 KB", "200 KB", "500 KB", "1 MB", "2 MB"].map((value) => ({ value, label: value }))}
      onChange={(value) => {
        const [targetValue, targetUnit] = value.split(" ");
        patchSettings({ goal: "target", targetValue, targetUnit: targetUnit as CompressSettings["targetUnit"] });
      }}
    />
  );

  const action =
    ready && (isBatch || activeResult) && !compressing ? (
      <>
        {quick}
        <PrimaryAction
          tone="success"
          label={
            isBatch || !activeResult
              ? `Download ${doneCount} images (ZIP)`
              : `Download ${activeResult.kind}`
          }
          busyLabel="Preparing ZIP…"
          icon={<Download size={16} aria-hidden />}
          busy={busy}
          onClick={isBatch ? handleDownloadZip : handleCompressAll}
          hint={
            isBatch || !activeResult ? (
              <SizeMeter
                before={totalInputBytes}
                after={totalOutputBytes}
                note={failedCount ? `${failedCount} could not be done` : undefined}
              />
            ) : activeResult.keptOriginal ? (
              "Already as small as it gets, so this is the original"
            ) : (
              <SizeMeter before={activeResult.originalBytes} after={activeResult.bytes} />
            )
          }
        />
        {fileActions}
      </>
    ) : (
      <>
        {quick}
        <PrimaryAction
          label={
            count === 0
              ? "Compress images"
              : isBatch
                ? `Compress ${count} images${goalPhrase}`
                : `Compress${goalPhrase}`
          }
          busyLabel={
            progress ? `Compressing ${progress.current} of ${progress.total}…` : "Compressing…"
          }
          icon={<Minimize2 size={16} aria-hidden />}
          busy={busy || (count === 1 && previewBusy)}
          progress={
            busy && progress ? Math.max(0, (progress.current - 0.5) / progress.total) : undefined
          }
          disabled={count === 0}
          onClick={handleCompressAll}
          hint={
            count === 0
              ? "Add images to get started"
              : isBatch
                ? "Saves everything as one ZIP"
                : heldForKey === activeItem?.id
                  ? "A very large image, so it compresses when you press the button"
                  : undefined
          }
        />
        {fileActions}
      </>
    );

  return (
    <StudioFrame id="compressor" className="max-lg:bg-panel" label="Image compression studio">
      <StudioStage flush>
        {count === 0 || !activeItem ? (
          <StudioDropzone
            title="Drop images to compress"
            description="Pick a file size, a quality or a percentage. One image or a whole batch."
            buttonLabel="Choose images"
            limits="JPG, PNG, WebP, AVIF, HEIC, BMP · No file size limit"
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          />
        ) : (
          <div
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {isBatch && table ? (
              <Spread
                label="Images in this batch"
                running={compressing}
                progress={progress ? Math.max(0, (progress.current - 0.5) / progress.total) : undefined}
                busyLabel={progress ? `${progress.current} of ${progress.total}` : undefined}
                dragging={dragging}
                onAdd={() => openPicker()}
                onRemove={removeItem}
                onOpen={(id) => {
                  setActiveId(id);
                  setTable(false);
                }}
                pieces={items.map((item, index) => {
                  const made = currentResult(item.id);
                  const failure = made ? null : currentFailure(item.id);
                  const saved = made ? reductionPercent(made.originalBytes, made.bytes) : 0;
                  return {
                    id: item.id,
                    name: item.file.name,
                    // On the table the compressed copy looks the same: show the small one.
                    src: stripSource(item),
                    width: item.width,
                    height: item.height,
                    sheets: made ? Math.round(sheetsOf(item.file.size) * Math.min(1, made.bytes / made.originalBytes)) : sheetsOf(item.file.size),
                    state: made ? "done" : failure ? "failed" : compressing && progress?.current === index + 1 ? "busy" : undefined,
                    figure: made ? formatBytes(made.bytes) : failure ? "Not done" : formatBytes(item.file.size),
                    line: made ? (saved > 0 ? `${saved}% smaller` : "Same size") : item.file.name,
                    title: `${item.file.name} · ${formatBytes(item.file.size)}${made ? ` → ${formatBytes(made.bytes)}` : failure ? ` · ${failure.message}` : ""}`,
                  };
                })}
              >
                <div className="ti-over">
                  <div className="ti-file">
                    <div className="vw-pill ti-name">
                      <p className="!px-4">
                        <span>{count} images</span>
                        <span>{formatBytes(totalInputBytes)}</span>
                      </p>
                    </div>
                  </div>
                </div>
              </Spread>
            ) : (
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                <ImageViewer
                  title={activeItem.file.name}
                  topRoom={PILL_ROOM}
                  lean={Boolean(shownResult)}
                  before={{
                    src: activeItem.preview,
                    width: dimensions?.width ?? shownResult?.width ?? 1,
                    height: dimensions?.height ?? shownResult?.height ?? 1,
                    label: "Original",
                    note: formatBytes(activeItem.file.size),
                    alt: `Original ${activeItem.file.name}`,
                  }}
                  after={
                    shownResult
                      ? {
                          src: shownResult.previewUrl,
                          width: shownResult.width,
                          height: shownResult.height,
                          label: shownResult.kind,
                          note: formatBytes(shownResult.bytes),
                          alt: `Compressed ${activeItem.file.name}`,
                        }
                      : null
                  }
                  mode={viewMode}
                  onModeChange={setViewMode}
                  busy={previewBusy || compressing}
                  busyLabel={compressing && progress ? `${progress.current} of ${progress.total}` : "Compressing"}
                  progress={compressing && progress && progress.total > 1 ? (progress.current - 0.5) / progress.total : undefined}
                  dragging={dragging}
                  dropLabel="Drop to add"
                />
                {dragging ? null : (
                  <StageFile
                    src={stripSource(activeItem)}
                    name={activeItem.file.name}
                    meta={
                      <>
                        {formatBytes(activeItem.file.size)}
                        {dimensions ? ` · ${dimensions.width} × ${dimensions.height}` : ""}
                        {shownResult && resized ? ` → ${shownResult.width} × ${shownResult.height}` : ""}
                      </>
                    }
                    count={count}
                    onAll={() => setTable(true)}
                    onAdd={isBatch ? undefined : () => openPicker()}
                    onReplace={() => openPicker(activeItem.id)}
                    onRemove={() => removeItem(activeItem.id)}
                    onSave={isBatch && activeResult ? () => downloadBlob(activeResult.blob, activeResult.name) : undefined}
                    saveLabel={activeResult ? `Save only ${activeResult.name}` : undefined}
                    tabs={shownResult ? { mode: viewMode, onChange: setViewMode, afterLabel: "Compressed" } : null}
                  />
                )}
              </div>
            )}

            {isBatch && !table ? (
              <Filmstrip
                label="Images in this batch"
                addLabel="Add more images"
                activeId={activeItem.id}
                onSelect={setActiveId}
                onRemove={removeItem}
                onAdd={() => openPicker()}
                items={items.map((item) => {
                  const made = currentResult(item.id);
                  const failure = made ? null : currentFailure(item.id);
                  return {
                    id: item.id,
                    name: item.file.name,
                    // At strip size the compressed copy looks the same: show the small one.
                    src: stripSource(item),
                    done: Boolean(made),
                    badge: made
                      ? reductionPercent(made.originalBytes, made.bytes) > 0
                        ? `−${reductionPercent(made.originalBytes, made.bytes)}%`
                        : "Same size"
                      : failure
                        ? "Not done"
                        : sourceFormat(item.file),
                    title: `${item.file.name} · ${formatBytes(item.file.size)}${made ? ` → ${formatBytes(made.bytes)}` : failure ? ` · ${failure.message}` : ""}`,
                  };
                })}
              />
            ) : null}

            <div className="flex shrink-0 gap-2 px-3 pb-3 pt-1 lg:hidden [&>*]:flex-1">{fileButtons}</div>
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/bmp,.jpg,.jpeg,.png,.webp,.avif,.heic,.bmp"
          multiple
          tabIndex={-1}
          aria-label="Choose images"
          className="sr-only"
          onChange={onPick}
        />

        <span
          aria-hidden
          className="hidden"
          data-success={noticeTone === "success" ? notice : undefined}
          data-error={error ?? (noticeTone === "error" ? notice : undefined)}
        />

        {error ? <Note tone="error" className="m-3 shrink-0 max-lg:-order-1">{error}</Note> : null}
        {activeFailure && !(notice && noticeTone === "error") ? (
          <Note tone="error" className="m-3 shrink-0 max-lg:-order-1">
            {activeItem?.file.name} could not be compressed. {activeFailure.message}
          </Note>
        ) : null}
        {notice && noticeTone !== "success" ? (
          <Note tone={noticeTone === "error" ? "error" : "info"} className="m-3 shrink-0 max-lg:-order-1">
            {notice}
          </Note>
        ) : null}
        <p role="status" className="sr-only">
          {noticeTone === "success" ? notice : ""}
        </p>
      </StudioStage>

      <ImageCompressSettings
        action={action}
        settings={settings}
        dimensions={dimensions}
        originalBytes={activeItem ? activeItem.file.size : null}
        hasImage={Boolean(activeItem)}
        onPatch={patchSettings}
        onCustomWidth={handleCustomWidthChange}
        onCustomHeight={handleCustomHeightChange}
        onReset={resetSettings}
      />
    </StudioFrame>
  );
}
