"use client";

/**
 * The audio player. Three looks from the same props:
 *  - default: the sound as chunky bars that fill the room, with the time in big thin figures and round keys;
 *  - `compact`: one strip, for results and lists (`quiet` where many are listed);
 *  - with `selection` + `onSelectionChange`: the big one with two coral handles to cut with.
 *
 * Space plays and pauses, arrows seek, and only one player sounds at a time.
 */

import { memo, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { Loader2, Volume2, VolumeX } from "lucide-react";
import { fadeAt, levelAt } from "./bars";
import { formatTime } from "./format";
import { SoundBars } from "./SoundBars";
import { usePlayer } from "./usePlayer";
import { clamp, useBox } from "./Waveform";
import "./sound.css";

export type AudioSelection = { start: number; end: number };

type DragMode = "seek" | "start" | "end";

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
  view,
  fades,
  job = null,
  cheer,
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
  /** Carry on from the same moment when `src` changes, for A/B listening. Give the file's id to start a new file from 0. */
  keepPosition?: boolean | string;
  /** The part of `peaks` that `src` holds, 0 to 1. The bars glide there when it changes. */
  view?: readonly [number, number];
  /** Fades at the ends of the selection, in seconds: seen in the bars and heard while playing. */
  fades?: { in: number; out: number };
  /** Work being done on this sound: the figures become its percentage and the bars light up as it goes. */
  job?: { value: number | null; label: string } | null;
  /** A new value sends one wave through the bars: the job is done. */
  cheer?: string | number | null;
  className?: string;
}) {
  const [trackRef, box] = useBox<HTMLDivElement>();
  const audioRef = useRef<HTMLAudioElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const dragRef = useRef<DragMode | null>(null);
  const help = useId();

  const editing = Boolean(selection && onSelectionChange);
  // Both fades share the kept part when they do not fit, exactly as the export does it.
  const kept = selection ? selection.end - selection.start : 0;
  const asked = (fades?.in ?? 0) + (fades?.out ?? 0);
  const squeeze = asked > kept && asked > 0 ? kept / asked : 1;
  const fadeIn = (fades?.in ?? 0) * squeeze;
  const fadeOut = (fades?.out ?? 0) * squeeze;

  const player = usePlayer({
    audioRef,
    src,
    duration,
    loop: selection && loopSelection ? selection : null,
    gainAt:
      selection && asked > 0
        ? (at) =>
            at < selection.start || at > selection.end
              ? 1
              : Math.min(
                  fadeIn > 0 ? fadeAt((at - selection.start) / fadeIn) : 1,
                  fadeOut > 0 ? fadeAt((selection.end - at) / fadeOut) : 1,
                )
        : undefined,
    keepPosition,
    seekRef,
    onTime,
  });
  const { playing, loading, time, total, volume, rate } = player;

  const from = view?.[0] ?? 0;
  const to = view?.[1] ?? 1;
  const head = () => {
    const at = total > 0 ? Math.min(1, player.now() / total) : 0;
    return { at, playing, level: playing ? levelAt(peaks, from + at * (to - from)) * volume : 0 };
  };

  // ---- Seeking and cutting ---------------------------------------------------------
  function timeAt(clientX: number) {
    const track = trackRef.current;
    if (!track || total <= 0) return 0;
    const rect = track.getBoundingClientRect();
    return clamp((clientX - rect.left) / rect.width, 0, 1) * total;
  }

  function beginSeek(event: ReactPointerEvent<HTMLDivElement>) {
    if (total <= 0 || event.button !== 0) return;
    trackRef.current?.setPointerCapture(event.pointerId);
    dragRef.current = "seek";
    player.seekTo(timeAt(event.clientX));
  }

  function beginSelection(event: ReactPointerEvent<HTMLElement>, mode: "start" | "end") {
    if (!selection || !onSelectionChange || total <= 0) return;
    event.stopPropagation();
    // Captured by the handle itself, so it also takes the focus and the arrow keys carry on from there.
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = mode;
    if (trackRef.current) trackRef.current.dataset.drag = mode;
  }

  /** Moves one edge of the selection, keeping the minimum gap between the two. */
  function moveSelectionEdge(mode: "start" | "end", next: number) {
    if (!selection || !onSelectionChange) return;
    const gap = Math.min(0.2, total / 20);
    if (mode === "start") {
      onSelectionChange({ start: clamp(next, 0, Math.max(0, selection.end - gap)), end: selection.end });
    } else {
      onSelectionChange({ start: selection.start, end: clamp(next, Math.min(total, selection.start + gap), total) });
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (tipRef.current && trackRef.current && total > 0) {
      const rect = trackRef.current.getBoundingClientRect();
      const x = clamp(event.clientX - rect.left, 0, rect.width);
      tipRef.current.style.transform = `translateX(${x}px)`;
      tipRef.current.dataset.time = formatTime((x / rect.width) * total, true);
    }
    const mode = dragRef.current;
    if (!mode) return;
    if (mode === "seek") {
      player.seekTo(timeAt(event.clientX));
      return;
    }
    // The handle leans into the pull.
    trackRef.current?.style.setProperty("--lean", `${clamp(event.movementX * 0.55, -7, 7)}deg`);
    moveSelectionEdge(mode, timeAt(event.clientX));
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    const track = trackRef.current;
    if (!track) return;
    delete track.dataset.drag;
    track.style.removeProperty("--lean");
    if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
  }

  function onTrackKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const step = event.shiftKey ? 10 : 2;
    if (event.key === "ArrowLeft") player.seekTo(player.now() - step);
    else if (event.key === "ArrowRight") player.seekTo(player.now() + step);
    else if (event.key === "Home") player.seekTo(0);
    else if (event.key === "End") player.seekTo(total);
    else if (event.key === " " || event.key === "Enter") void player.toggle();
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

  // ---- Pieces ----------------------------------------------------------------------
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
      aria-valuenow={Math.round(time)}
      aria-valuetext={`${formatTime(time, true)} of ${formatTime(total, true)}`}
      onPointerDown={beginSeek}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onTrackKeyDown}
      className={`snd-track ${compact ? "is-small" : ""}`}
      style={{ touchAction: editing ? "none" : "pan-y" }}
    >
      <span id={help} className="sr-only">
        Space plays and pauses, arrow keys move two seconds.
      </span>
      <SoundBars
        peaks={peaks}
        size={compact ? "small" : "big"}
        view={view}
        keep={
          selection && total > 0
            ? { from: selection.start / total, to: selection.end / total, fadeIn: fadeIn / total, fadeOut: fadeOut / total }
            : null
        }
        job={job ? job.value ?? 0 : null}
        head={head}
        playing={playing}
        position={time}
        quietRest={compact}
        cheer={cheer}
      />
      <span ref={tipRef} aria-hidden data-time="" className="snd-tip" />
      {selection && onSelectionChange && total > 0 ? (
        <>
          {(["start", "end"] as const).map((side) => (
            <button
              key={side}
              type="button"
              role="slider"
              aria-label={side === "start" ? "Start of the part to keep" : "End of the part to keep"}
              aria-valuemin={0}
              aria-valuemax={Math.round(total)}
              aria-valuenow={Math.round(selection[side])}
              aria-valuetext={formatTime(selection[side], true)}
              title="Drag, or use the arrow keys"
              onPointerDown={(event) => beginSelection(event, side)}
              onKeyDown={(event) => onHandleKeyDown(event, side)}
              className="snd-handle"
              data-side={side}
              style={{ left: `${(selection[side] / total) * 100}%` }}
            >
              <span aria-hidden className="snd-post" />
              <span aria-hidden className="snd-knob" />
            </button>
          ))}
          <HandleTimes selection={selection} total={total} width={box.w} />
        </>
      ) : null}
    </div>
  );

  const playKey = (size?: number) => (
    <button
      type="button"
      onClick={() => void player.toggle()}
      aria-label={loading ? "Loading audio" : playing ? "Pause" : "Play"}
      aria-busy={loading || undefined}
      data-playing={playing || undefined}
      className={`snd-play ${quiet ? "is-quiet" : ""}`}
      style={size ? { width: size, height: size } : undefined}
    >
      <PlayMark playing={playing} loading={loading} />
    </button>
  );

  const rateKey = (
    <button type="button" onClick={player.cycleRate} aria-label={`Playback speed ${rate}×`} title={`Playback speed ${rate}×`} className="snd-key fb-num">
      {rate}×
    </button>
  );
  const muteKey = (
    <button
      type="button"
      onClick={() => player.changeVolume(volume > 0 ? 0 : 1)}
      aria-label={volume > 0 ? "Mute" : "Unmute"}
      title={volume > 0 ? "Mute" : "Unmute"}
      className="snd-key"
    >
      {volume > 0 ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />}
    </button>
  );

  if (compact) {
    return (
      <div className={`snd-player snd-strip fb-deckrow ${flush ? "" : "is-framed"} ${className}`}>
        <audio {...player.element} />
        {playKey(quiet ? 38 : 42)}
        {track}
        <span className="fb-num shrink-0 text-[13.5px]">
          <span className="font-medium">{formatTime(time)}</span>
          <span className="snd-soft"> / {formatTime(total)}</span>
        </span>
        {formatLabel ? <span className="snd-soft max-w-[160px] shrink-0 truncate text-[13.5px] max-xl:hidden">{formatLabel}</span> : null}
        <span className="fb-deckrow-keys -mx-1.5 flex shrink-0">
          {rateKey}
          {muteKey}
        </span>
      </div>
    );
  }

  const skipKey = (seconds: number) => (
    <button
      type="button"
      onClick={() => player.seekTo(player.now() + seconds)}
      aria-label={seconds < 0 ? "Back 5 seconds" : "Forward 5 seconds"}
      title={seconds < 0 ? "Back 5 seconds" : "Forward 5 seconds"}
      className="snd-key fb-num"
    >
      {seconds < 0 ? "−5" : "+5"}
    </button>
  );

  return (
    <div className={`snd-player snd-big ${editing ? "is-cutting" : ""} ${className}`}>
      <audio {...player.element} />
      {track}
      <TimeLabels total={total} />
      <div className="snd-deck">
        {job ? (
          <div className="snd-clock" role="status">
            {job.value === null ? null : <span className="app-big">{Math.round(job.value * 100)}%</span>}
            <span className="snd-of">{job.label}</span>
          </div>
        ) : (
          <div className={`snd-clock ${total >= 3600 ? "is-long" : ""}`}>
            <span className="app-big">{formatTime(time, true)}</span>
            <span className="snd-of fb-num">of {formatTime(total, true)}</span>
          </div>
        )}
        <div className="snd-keys">
          {skipKey(-5)}
          {playKey()}
          {skipKey(5)}
        </div>
        <div className="snd-loud">
          {formatLabel ? <span className="snd-soft mr-2 text-[14px] max-xl:hidden">{formatLabel}</span> : null}
          {rateKey}
          {muteKey}
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            aria-label="Volume"
            onChange={(event) => player.changeVolume(Number(event.target.value))}
            className="snd-range"
            style={{ ["--fill" as string]: `${volume * 100}%` }}
          />
        </div>
      </div>
    </div>
  );
}

/** The sign on a play key, at a third of its size. */
export function PlayMark({ playing, loading = false }: { playing: boolean; loading?: boolean }) {
  if (loading) return <Loader2 className="animate-spin" aria-hidden />;
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="3" strokeLinejoin="round">
      {playing ? <path d="M6 4.5h2.6v15H6zM15.4 4.5H18v15h-2.6z" /> : <path d="M7.5 4.6 19 12 7.5 19.4z" />}
    </svg>
  );
}

/** A few times along the bottom of the waveform. */
const TimeLabels = memo(function TimeLabels({ total }: { total: number }) {
  const [ref, { w }] = useBox<HTMLDivElement>();
  const perSecond = total > 0 ? w / total : 0;
  const step = STEPS.find((value) => value * perSecond >= 120) ?? STEPS[STEPS.length - 1];
  const count = perSecond > 0 ? Math.floor(total / step + 1e-6) : 0;

  return (
    <div ref={ref} aria-hidden className="snd-times fb-num">
      {Array.from({ length: count + 1 }, (_, index) => {
        const x = index * step * perSecond;
        // A label that would run past the end is left out.
        if (x > w - 14) return null;
        return (
          <span key={index} className={index === 0 ? "" : "-translate-x-1/2"} style={{ left: x }}>
            {formatTime(index * step, step < 1)}
          </span>
        );
      })}
    </div>
  );
});

/** The two times over the handles. They move aside for each other and never leave the waveform. */
function HandleTimes({ selection, total, width }: { selection: AudioSelection; total: number; width: number }) {
  if (width === 0) return null;
  const gap = total >= 600 ? 98 : 84;
  let start = (selection.start / total) * width - 10;
  let end = (selection.end / total) * width + 10;
  const crowd = gap - (end - start);
  if (crowd > 0) {
    start -= crowd / 2;
    end += crowd / 2;
  }
  start = Math.max(gap / 2 - 24, start);
  end = Math.min(width - gap / 2 + 24, Math.max(end, start + gap));
  start = Math.min(start, end - gap);
  return (
    <>
      {[start, end].map((x, index) => (
        <span key={index} aria-hidden className="snd-when fb-num" style={{ transform: `translateX(calc(${x}px - 50%))` }}>
          {formatTime(index === 0 ? selection.start : selection.end, true)}
        </span>
      ))}
    </>
  );
}
