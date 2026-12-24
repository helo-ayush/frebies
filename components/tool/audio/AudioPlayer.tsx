"use client";

/**
 * The audio player: a waveform that fills in as it plays, a round play key, small times. Three looks
 * from the same props:
 *  - default: a tall waveform with its keys underneath, for the middle of a card;
 *  - `compact`: one strip, for results and lists (`quiet` where many are listed);
 *  - with `selection` + `onSelectionChange`: a trim editor with two handles.
 *
 * Space plays and pauses, arrows seek, and only one player sounds at a time.
 */

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Loader2, Volume2, VolumeX } from "lucide-react";
import { bringToFront, registerDeck, type Deck } from "@/components/tool/viewer/decks";
import { formatTime } from "./format";
import { clamp, useBox, wavePath } from "./Waveform";

export type AudioSelection = { start: number; end: number };

type DragMode = "seek" | "start" | "end";

const PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75, 0.5];

// Steps over 10 minutes only come into play for files longer than about 40 minutes (the free tools take
// any length), so the times under the wave never crowd.
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

export function AudioPlayer({
  src,
  duration,
  peaks,
  fileName,
  formatLabel,
  selection,
  onSelectionChange,
  loopSelection = false,
  compact = false,
  flush = false,
  quiet = false,
  keepPosition = false,
  seekRef,
  onTime,
  className = "",
}: {
  src: string;
  duration: number;
  peaks: number[];
  fileName?: string;
  formatLabel?: string;
  selection?: AudioSelection;
  onSelectionChange?: (selection: AudioSelection) => void;
  loopSelection?: boolean;
  compact?: boolean;
  /** A compact strip without its frame, for a player that spans its container. */
  flush?: boolean;
  /** A soft play key instead of the filled one, for players that are not the main thing on the screen. */
  quiet?: boolean;
  /** Filled with a function that moves the player to a moment, for a transcript's times. */
  seekRef?: MutableRefObject<((seconds: number) => void) | null>;
  /** Told the position as it changes. */
  onTime?: (seconds: number) => void;
  /** No longer changes anything: the player follows the page's theme. */
  tone?: "ink" | "light";
  /** Carry on from the same moment when `src` changes, for A/B listening. */
  keepPosition?: boolean;
  className?: string;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [trackRef, box] = useBox<HTMLDivElement>();
  const hoverRef = useRef<HTMLSpanElement>(null);
  const dragRef = useRef<DragMode | null>(null);
  const resumeRef = useRef<{ time: number; play: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [rate, setRate] = useState(1);
  const help = useId();

  const total = audioDuration || duration || 0;
  const progress = total > 0 ? Math.min(1, currentTime / total) : 0;
  const selectionStart = selection && total ? selection.start / total : 0;
  const selectionEnd = selection && total ? selection.end / total : 0;
  const editing = Boolean(selection && onSelectionChange);

  // ---- Source changes -------------------------------------------------------------
  const positionRef = useRef({ time: 0, playing: false });
  positionRef.current = { time: currentTime, playing };
  const firstSrc = useRef(src);
  useEffect(() => {
    const changed = firstSrc.current !== src;
    firstSrc.current = src;
    resumeRef.current =
      keepPosition && changed ? { time: positionRef.current.time, play: positionRef.current.playing } : null;
    if (!resumeRef.current) setCurrentTime(0);
    setPlaying(false);
    setLoading(false);
    audioRef.current?.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio) {
        if (selection && loopSelection && audio.currentTime >= selection.end - 0.02) {
          audio.currentTime = selection.start;
        }
        setCurrentTime(audio.currentTime);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [loopSelection, playing, selection]);

  const wave = useMemo(() => wavePath(peaks, box.w, box.h, compact ? 4 : 5), [box.h, box.w, compact, peaks]);

  // ---- Seeking and trimming --------------------------------------------------------
  function timeAt(clientX: number) {
    const track = trackRef.current;
    if (!track || total <= 0) return 0;
    const rect = track.getBoundingClientRect();
    return clamp((clientX - rect.left) / rect.width, 0, 1) * total;
  }

  function seekTo(time: number) {
    const audio = audioRef.current;
    const next = clamp(time, 0, total);
    if (audio) audio.currentTime = next;
    setCurrentTime(next);
  }

  if (seekRef) seekRef.current = seekTo;
  useEffect(() => {
    onTime?.(currentTime);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTime]);

  function beginSeek(event: ReactPointerEvent<HTMLDivElement>) {
    if (total <= 0 || event.button !== 0) return;
    trackRef.current?.setPointerCapture(event.pointerId);
    dragRef.current = "seek";
    seekTo(timeAt(event.clientX));
  }

  function beginSelection(event: ReactPointerEvent<HTMLElement>, mode: "start" | "end") {
    if (!selection || !onSelectionChange || total <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).focus({ preventScroll: true });
    trackRef.current?.setPointerCapture(event.pointerId);
    dragRef.current = mode;
  }

  /** Moves one edge of the selection, keeping the minimum gap between the two. */
  function moveSelectionEdge(mode: "start" | "end", time: number) {
    if (!selection || !onSelectionChange) return;
    const gap = Math.min(0.2, total / 20);
    if (mode === "start") {
      onSelectionChange({
        start: clamp(time, 0, Math.max(0, selection.end - gap)),
        end: selection.end,
      });
    } else {
      onSelectionChange({
        start: selection.start,
        end: clamp(time, Math.min(total, selection.start + gap), total),
      });
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (hoverRef.current && trackRef.current && total > 0) {
      const rect = trackRef.current.getBoundingClientRect();
      const x = clamp(event.clientX - rect.left, 0, rect.width);
      hoverRef.current.style.transform = `translateX(${x}px)`;
      hoverRef.current.dataset.time = formatTime((x / rect.width) * total, true);
    }
    const mode = dragRef.current;
    if (!mode) return;
    if (mode === "seek") {
      seekTo(timeAt(event.clientX));
      return;
    }
    moveSelectionEdge(mode, timeAt(event.clientX));
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (trackRef.current?.hasPointerCapture(event.pointerId)) {
      trackRef.current.releasePointerCapture(event.pointerId);
    }
  }

  function onTrackKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const step = event.shiftKey ? 10 : 2;
    if (event.key === "ArrowLeft") seekTo(currentTime - step);
    else if (event.key === "ArrowRight") seekTo(currentTime + step);
    else if (event.key === "Home") seekTo(0);
    else if (event.key === "End") seekTo(total);
    else if (event.key === " " || event.key === "Enter") void togglePlayback();
    else return;
    event.preventDefault();
  }

  /** Arrow keys nudge a focused handle: 0.1 s, or 1 s with Shift. */
  function onHandleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, mode: "start" | "end") {
    if (!selection || total <= 0) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const step = (event.shiftKey ? 1 : 0.1) * (event.key === "ArrowLeft" ? -1 : 1);
    moveSelectionEdge(mode, (mode === "start" ? selection.start : selection.end) + step);
  }

  // ---- Playback --------------------------------------------------------------------
  const deckRef = useRef<Deck>({ toggle: () => undefined, pause: () => undefined });

  async function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing || loading) {
      audio.pause();
      setPlaying(false);
      setLoading(false);
      return;
    }
    if (selection && loopSelection) {
      if (audio.currentTime < selection.start || audio.currentTime >= selection.end) {
        audio.currentTime = selection.start;
      }
    }
    if (audio.readyState < 3) setLoading(true);
    bringToFront(deckRef.current);
    try {
      await audio.play();
      setPlaying(true);
      setLoading(false);
    } catch {
      setPlaying(false);
      setLoading(false);
    }
  }

  deckRef.current.toggle = () => void togglePlayback();
  deckRef.current.pause = () => audioRef.current?.pause();
  useEffect(() => registerDeck(deckRef.current), []);

  function changeVolume(next: number) {
    const audio = audioRef.current;
    const value = clamp(next, 0, 1);
    setVolume(value);
    if (audio) audio.volume = value;
  }

  function changeRate(next: number) {
    const audio = audioRef.current;
    setRate(next);
    if (audio) {
      audio.playbackRate = next;
      audio.defaultPlaybackRate = next;
    }
  }

  function cycleRate() {
    const index = PLAYBACK_RATES.indexOf(rate);
    changeRate(PLAYBACK_RATES[(index + 1) % PLAYBACK_RATES.length]);
  }

  // ---- Pieces ----------------------------------------------------------------------
  const audioTag = (
    <audio
      ref={audioRef}
      src={src}
      preload="metadata"
      onLoadedMetadata={(event) => {
        const audio = event.currentTarget;
        if (Number.isFinite(audio.duration)) setAudioDuration(audio.duration);
        audio.volume = volume;
        audio.playbackRate = rate;
        const resume = resumeRef.current;
        resumeRef.current = null;
        if (!resume) return;
        audio.currentTime = Math.min(resume.time, audio.duration || resume.time);
        setCurrentTime(audio.currentTime);
        if (resume.play) void audio.play().catch(() => undefined);
      }}
      onPlay={() => {
        bringToFront(deckRef.current);
        setPlaying(true);
      }}
      onPlaying={() => {
        setPlaying(true);
        setLoading(false);
      }}
      onWaiting={() => setLoading(true)}
      onCanPlay={() => setLoading(false)}
      onPause={() => {
        setPlaying(false);
        setLoading(false);
      }}
      onError={() => {
        setPlaying(false);
        setLoading(false);
      }}
      onEnded={() => {
        const audio = audioRef.current;
        if (selection && loopSelection && audio) {
          audio.currentTime = selection.start;
          void audio.play();
        } else {
          setPlaying(false);
        }
      }}
      className="hidden"
    />
  );

  const track = (
    <div
      ref={trackRef}
      role="slider"
      data-sound="none"
      tabIndex={0}
      aria-label={fileName ? `${fileName}, position` : "Audio position"}
      aria-describedby={help}
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={`${formatTime(currentTime, true)} of ${formatTime(total, true)}`}
      onPointerDown={beginSeek}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onTrackKeyDown}
      className={`group/track relative min-w-0 cursor-pointer select-none rounded-sm ${
        compact ? "h-9 flex-1" : "mx-6 h-[clamp(128px,20vh,232px)] lg:h-[clamp(128px,25vh,232px)] sm:mx-7"
      }`}
      style={{ touchAction: editing ? "none" : "pan-y" }}
    >
      <span id={help} className="sr-only">
        Space plays and pauses, arrow keys move two seconds.
      </span>

      {/* Kept part */}
      {editing && total > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-y-3 border-y-2 border-ink bg-ink/[0.05]"
          style={{ left: `${selectionStart * 100}%`, right: `${(1 - selectionEnd) * 100}%` }}
        />
      ) : null}

      <WaveLayer wave={wave} box={box} className="stroke-line-strong" />
      {editing && total > 0 ? (
        <WaveLayer
          wave={wave}
          box={box}
          className="stroke-ink/40"
          clip={`inset(0 ${(1 - selectionEnd) * 100}% 0 ${selectionStart * 100}%)`}
        />
      ) : null}
      <WaveLayer
        wave={wave}
        box={box}
        className="stroke-ink"
        clip={
          editing
            ? `inset(0 ${(1 - clamp(progress, selectionStart, selectionEnd)) * 100}% 0 ${selectionStart * 100}%)`
            : `inset(0 ${(1 - progress) * 100}% 0 0)`
        }
      />

      {/* Under the pointer */}
      <span
        ref={hoverRef}
        aria-hidden
        data-time=""
        className={`pointer-events-none absolute inset-y-0 left-0 z-10 w-px bg-ink/30 opacity-0 transition-opacity duration-150 after:absolute after:left-0 after:-translate-x-1/2 after:whitespace-nowrap after:rounded-sm after:bg-ink after:px-1.5 after:py-1 after:text-[12px] after:font-medium after:leading-none after:tabular-nums after:text-on-ink after:content-[attr(data-time)] [@media(hover:hover)]:group-hover/track:opacity-100 [[role=slider]:has(button:hover)>&]:!opacity-0 [[role=slider]:has(button:active)>&]:!opacity-0 ${
          // The trim handles carry their times on top, so there this one goes underneath.
          editing ? "after:top-full after:mt-5" : compact ? "after:bottom-full after:mb-0.5" : "after:bottom-full after:mb-2"
        }`}
      />

      {/* Playhead */}
      {progress > 0 ? (
        <span
          aria-hidden
          className={`pointer-events-none absolute z-10 -ml-px w-0.5 rounded-full bg-accent ${editing ? "-inset-y-2.5" : compact ? "inset-y-0" : "-inset-y-2"}`}
          style={{ left: `${progress * 100}%` }}
        />
      ) : null}

      {selection && onSelectionChange && total > 0 ? (
        <>
          <SelectionHandle
            side="start"
            label="Drag selection start"
            left={selectionStart}
            onPointerDown={(event) => beginSelection(event, "start")}
            onKeyDown={(event) => onHandleKeyDown(event, "start")}
          />
          <SelectionHandle
            side="end"
            label="Drag selection end"
            left={selectionEnd}
            onPointerDown={(event) => beginSelection(event, "end")}
            onKeyDown={(event) => onHandleKeyDown(event, "end")}
          />
          <HandleTimes selection={selection} total={total} width={box.w} />
        </>
      ) : null}
    </div>
  );

  const playKey = (size: number) => (
    <button
      type="button"
      onClick={() => void togglePlayback()}
      aria-label={loading ? "Loading audio" : playing ? "Pause" : "Play"}
      aria-busy={loading || undefined}
      data-playing={playing || undefined}
      className={
        quiet
          ? "grid shrink-0 place-items-center rounded-full bg-active text-ink transition-colors hover:bg-ink hover:text-on-ink data-[playing]:bg-ink data-[playing]:text-on-ink"
          : "fb-play shrink-0"
      }
      style={{ width: size, height: size }}
    >
      {loading ? (
        <Loader2 size={Math.round(size * 0.34)} className="animate-spin" aria-hidden />
      ) : playing ? (
        <svg aria-hidden width={size * 0.34} height={size * 0.34} viewBox="0 0 12 12" fill="currentColor">
          <path d="M2 1h3v10H2zM7 1h3v10H7z" />
        </svg>
      ) : (
        <svg aria-hidden width={size * 0.34} height={size * 0.34} viewBox="0 0 12 12" fill="currentColor">
          <path d="M3 .8 11 6l-8 5.2z" />
        </svg>
      )}
    </button>
  );

  const quietKey =
    "grid h-9 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink max-lg:h-10";

  const rateKey = (
    <button
      type="button"
      onClick={cycleRate}
      aria-label={`Playback speed ${rate}×`}
      title={`Playback speed ${rate}×`}
      className={`${quietKey} fb-num min-w-[40px] px-1 text-[13px] font-medium`}
    >
      {rate}×
    </button>
  );

  const muteKey = (
    <button
      type="button"
      onClick={() => changeVolume(volume > 0 ? 0 : 1)}
      aria-label={volume > 0 ? "Mute" : "Unmute"}
      title={volume > 0 ? "Mute" : "Unmute"}
      className={`${quietKey} w-9 max-lg:w-10`}
    >
      {volume > 0 ? <Volume2 size={17} aria-hidden /> : <VolumeX size={17} aria-hidden />}
    </button>
  );

  if (compact) {
    return (
      <div
        className={`fb-deckrow min-w-0 text-ink ${flush ? "" : "rounded-xl border border-line bg-panel"} ${className}`}
      >
        {audioTag}
        <div className="flex min-h-[56px] min-w-0 items-center gap-3 py-2 pl-2.5 pr-3.5">
          {playKey(quiet ? 36 : 40)}
          {track}
          <span className="fb-num shrink-0 text-[13px]">
            <span className="font-medium">{formatTime(currentTime)}</span>
            <span className="text-faint"> / {formatTime(total)}</span>
          </span>
          {formatLabel ? (
            <span className="max-w-[160px] shrink-0 truncate text-[13px] text-faint max-xl:hidden">{formatLabel}</span>
          ) : null}
          <span className="fb-deckrow-keys -ml-1 -mr-1.5 flex shrink-0">
            {rateKey}
            {muteKey}
          </span>
        </div>
      </div>
    );
  }

  const skipKey = (seconds: number) => (
    <button
      type="button"
      onClick={() => seekTo(currentTime + seconds)}
      aria-label={seconds < 0 ? "Back 5 seconds" : "Forward 5 seconds"}
      title={seconds < 0 ? "Back 5 seconds" : "Forward 5 seconds"}
      className={`${quietKey} fb-num min-w-[44px] px-1 text-[13px] font-medium`}
    >
      {seconds < 0 ? "−5 s" : "+5 s"}
    </button>
  );

  return (
    <div className={`min-w-0 text-ink ${className}`}>
      {audioTag}
      <div className={editing ? "pt-14" : "pt-10"}>
        {track}
        <TimeLabels total={total} className={`mx-6 sm:mx-7 ${editing ? "mt-6" : "mt-4"}`} />
      </div>

      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-x-2 px-4 pb-4 pt-4 sm:px-6 sm:pb-5">
        <span className="fb-num min-w-0 text-[14px] leading-snug max-sm:text-[13px]">
          <span className="font-semibold">{formatTime(currentTime, true)}</span>{" "}
          <span className="whitespace-nowrap text-faint">/ {formatTime(total, true)}</span>
          {formatLabel ? <span className="ml-3 text-[13px] text-faint max-xl:hidden">{formatLabel}</span> : null}
        </span>
        <span className="flex items-center gap-1.5">
          {skipKey(-5)}
          {playKey(48)}
          {skipKey(5)}
        </span>
        <span className="-mr-2 flex min-w-0 items-center justify-end">
          {rateKey}
          {muteKey}
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            aria-label="Volume"
            onChange={(event) => changeVolume(Number(event.target.value))}
            className="range fb-deck-range ml-1.5 mr-3 hidden !w-[84px] xl:block"
            style={{ ["--fill" as string]: `${volume * 100}%` }}
          />
        </span>
      </div>
    </div>
  );
}

/** One colour of the waveform, cut to the part it covers. */
function WaveLayer({
  wave,
  box,
  className,
  clip,
}: {
  wave: { d: string; width: number };
  box: { w: number; h: number };
  className: string;
  clip?: string;
}) {
  return (
    <svg
      aria-hidden
      width={box.w}
      height={box.h}
      className="pointer-events-none absolute inset-0"
      style={clip ? { clipPath: clip } : undefined}
    >
      <path d={wave.d} className={className} strokeWidth={wave.width} strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** A few times along the bottom of the waveform. */
function TimeLabels({ total, className }: { total: number; className: string }) {
  const [ref, { w }] = useBox<HTMLDivElement>();
  const perSecond = total > 0 ? w / total : 0;
  const step = STEPS.find((value) => value * perSecond >= 96) ?? STEPS[STEPS.length - 1];
  const count = perSecond > 0 ? Math.floor(total / step + 1e-6) : 0;

  return (
    <div ref={ref} aria-hidden className={`relative h-4 shrink-0 text-[12px] leading-4 text-faint ${className}`}>
      {Array.from({ length: count + 1 }, (_, index) => {
        const x = index * step * perSecond;
        // A label that would run past the end is left out.
        if (x > w - 14) return null;
        return (
          <span
            key={index}
            className={`fb-num absolute top-0 ${index === 0 ? "" : "-translate-x-1/2"}`}
            style={{ left: x }}
          >
            {formatTime(index * step, step < 1)}
          </span>
        );
      })}
    </div>
  );
}

/**
 * One edge of the trim selection. The hit area is 44px wide for touch; the bar sits just outside the selection
 * so it never covers kept audio.
 */
function SelectionHandle({
  side,
  label,
  left,
  onPointerDown,
  onKeyDown,
}: {
  side: "start" | "end";
  label: string;
  left: number;
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      className="group absolute -inset-y-3 z-20 w-11 -translate-x-1/2 cursor-ew-resize touch-none [--focus-outline:transparent]"
      style={{ left: `${left * 100}%` }}
    >
      <span
        aria-hidden
        className={`absolute inset-y-0 grid w-2.5 place-items-center bg-ink group-focus-visible:ring-2 group-focus-visible:ring-ink group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-panel ${
          side === "start" ? "right-1/2 rounded-l-md" : "left-1/2 rounded-r-md"
        }`}
      >
        <span className="h-5 w-0.5 rounded-full bg-on-ink/70 transition-[height] duration-150 group-hover:h-8 group-active:h-8 motion-reduce:transition-none" />
      </span>
    </button>
  );
}

const TIME_CHIP = 52;

/** The two times over the handles. They move aside for each other and never leave the waveform. */
function HandleTimes({ selection, total, width }: { selection: AudioSelection; total: number; width: number }) {
  if (width === 0) return null;
  const gap = total >= 600 ? TIME_CHIP + 14 : TIME_CHIP;
  const edge = gap / 2 - 16;
  let start = (selection.start / total) * width - 5;
  let end = (selection.end / total) * width + 5;
  const crowd = gap - (end - start);
  if (crowd > 0) {
    start -= crowd / 2;
    end += crowd / 2;
  }
  start = Math.max(edge, start);
  end = Math.min(width - edge, Math.max(end, start + gap));
  start = Math.min(start, end - gap);
  return (
    <>
      {[start, end].map((x, index) => (
        <span
          key={index}
          aria-hidden
          className="fb-num pointer-events-none absolute bottom-full z-20 mb-[18px] -translate-x-1/2 whitespace-nowrap rounded-sm bg-ink px-1.5 py-1 text-[12px] font-medium leading-none text-on-ink"
          style={{ left: x }}
        >
          {formatTime(index === 0 ? selection.start : selection.end, true)}
        </span>
      ))}
    </>
  );
}
