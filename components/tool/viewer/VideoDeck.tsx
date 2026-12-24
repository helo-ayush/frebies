"use client";

/**
 * The video player: the picture, a timeline that shows where the script's lines
 * fall, and one row of plain keys in the theme's colours. Audio files play
 * through it too, with their waveform where the picture would be.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Loader2, Maximize, Minimize, Volume2, VolumeX } from "lucide-react";
import { formatTime } from "@/components/tool/audio/format";
import { Waveform } from "@/components/tool/audio/Waveform";
import { bringToFront, registerDeck, type Deck } from "./decks";

const RATES = [1, 1.25, 1.5, 2, 0.75];
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export type VideoMark = { id: string; start: number; end: number; label?: string };

export function VideoDeck({
  videoRef,
  src,
  kind = "video",
  duration: knownDuration = 0,
  peaks,
  marks = [],
  captions,
  onTime,
  onVolume,
  title,
  ratio,
  controls,
  className = "",
  children,
}: {
  videoRef: RefObject<HTMLVideoElement>;
  src: string;
  kind?: "video" | "audio";
  duration?: number;
  /** Waveform for audio files. */
  peaks?: readonly number[];
  /** Spans drawn on the timeline, e.g. script lines. */
  marks?: readonly VideoMark[];
  /** Drawn over the bottom of the picture. */
  captions?: ReactNode;
  onTime?: (seconds: number) => void;
  /** The same level for anything played alongside, e.g. a dubbed track. */
  onVolume?: (volume: number) => void;
  title: string;
  /** Width over height of the picture, once known. */
  ratio?: number;
  /** What to hear and read: extra controls in the row of keys. */
  controls?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLSpanElement>(null);
  const dragging = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [volume, setVolume] = useState(1);
  const [rate, setRate] = useState(1);
  const [full, setFull] = useState(false);
  const [failed, setFailed] = useState(false);
  const help = useId();

  const total = length || knownDuration || 0;
  const progress = total > 0 ? clamp(time / total, 0, 1) : 0;

  useEffect(() => {
    setTime(0);
    setLength(0);
    setPlaying(false);
    setWaiting(false);
    setFailed(false);
  }, [src]);

  // Smooth playhead while it runs; timeupdate alone only fires four times a second.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) setTime(video.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, videoRef]);

  const deckRef = useRef<Deck>({ toggle: () => undefined, pause: () => undefined });
  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      bringToFront(deckRef.current);
      void video.play().catch(() => setPlaying(false));
    } else {
      video.pause();
    }
  }, [videoRef]);
  deckRef.current.toggle = toggle;
  deckRef.current.pause = () => videoRef.current?.pause();
  useEffect(() => registerDeck(deckRef.current), []);

  function seek(seconds: number) {
    const video = videoRef.current;
    const next = clamp(seconds, 0, total || 0);
    if (video) video.currentTime = next;
    setTime(next);
    onTime?.(next);
  }

  function at(clientX: number) {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return clamp((clientX - rect.left) / rect.width, 0, 1);
  }

  function onTrackDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || total <= 0) return;
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    seek(at(event.clientX) * total);
  }

  function onTrackMove(event: ReactPointerEvent<HTMLDivElement>) {
    const fraction = at(event.clientX);
    if (hoverRef.current && trackRef.current) {
      hoverRef.current.style.transform = `translateX(${fraction * trackRef.current.clientWidth}px)`;
      hoverRef.current.dataset.time = formatTime(fraction * total, total < 60);
    }
    if (dragging.current) seek(fraction * total);
  }

  function changeVolume(next: number) {
    const value = clamp(next, 0, 1);
    setVolume(value);
    if (videoRef.current) videoRef.current.volume = value;
    onVolume?.(value);
  }

  function cycleRate() {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    setRate(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  }

  async function toggleFull() {
    const root = rootRef.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (root?.requestFullscreen) await root.requestFullscreen();
      else video?.webkitEnterFullscreen?.();
    } catch {
      // Full screen was refused; the window stays as it is.
    }
  }

  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("input")) return;
    const onButton = Boolean((event.target as HTMLElement).closest("button"));
    if ((event.key === " " || event.key === "Enter") && onButton) return;
    if (event.key === " " || event.key.toLowerCase() === "k") toggle();
    else if (event.key === "ArrowLeft") seek(time - (event.shiftKey ? 10 : 3));
    else if (event.key === "ArrowRight") seek(time + (event.shiftKey ? 10 : 3));
    else if (event.key.toLowerCase() === "m") changeVolume(volume > 0 ? 0 : 1);
    else if (event.key.toLowerCase() === "f") void toggleFull();
    else return;
    event.preventDefault();
  }

  const key =
    "grid h-9 w-9 shrink-0 place-items-center rounded-md text-ink transition-colors hover:bg-hover max-lg:h-10 max-lg:w-10";

  return (
    <div
      ref={rootRef}
      onKeyDown={onKeyDown}
      role="group"
      aria-label={title}
      aria-describedby={help}
      data-slot="video-deck"
      className={`flex min-h-0 min-w-0 flex-col bg-panel text-ink ${className}`}
    >
      <p id={help} className="sr-only">
        Space plays and pauses, arrows move three seconds, M mutes, F is full screen.
      </p>

      <div
        className={`relative min-h-0 overflow-hidden ${kind === "audio" ? "bg-panel" : "bg-black text-white"} ${
          full ? "flex-1" : kind === "audio" ? "h-[clamp(140px,24vh,220px)]" : "max-h-[min(56vh,640px)] w-full"
        }`}
        style={kind === "video" && !full ? { aspectRatio: String(ratio || 16 / 9) } : undefined}
        onClick={toggle}
      >
        <video
          ref={videoRef}
          key={src}
          src={src}
          playsInline
          preload="metadata"
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            if (Number.isFinite(video.duration)) setLength(video.duration);
            video.volume = volume;
            video.playbackRate = rate;
          }}
          onTimeUpdate={(event) => {
            setTime(event.currentTarget.currentTime);
            onTime?.(event.currentTarget.currentTime);
          }}
          onPlay={() => {
            bringToFront(deckRef.current);
            setPlaying(true);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onWaiting={() => setWaiting(true)}
          onPlaying={() => setWaiting(false)}
          onCanPlay={() => setWaiting(false)}
          onError={() => setFailed(true)}
          className={kind === "audio" ? "hidden" : "absolute inset-0 h-full w-full object-contain"}
        />
        {kind === "audio" ? (
          <div className="absolute inset-0 flex items-center px-6" onClick={(event) => event.stopPropagation()}>
            <Waveform
              peaks={peaks ?? []}
              progress={progress}
              played="rgb(var(--c-ink))"
              idle="rgb(var(--c-line-strong))"
              pitch={5}
              onSeek={(fraction) => seek(fraction * total)}
              className="h-[72%]"
            />
          </div>
        ) : null}
        {waiting && playing ? (
          <span className="pointer-events-none absolute inset-0 grid place-items-center">
            <Loader2 size={30} className="animate-spin" aria-hidden />
          </span>
        ) : null}
        {failed ? (
          <p className="absolute inset-0 grid place-items-center p-6 text-center text-[14px] text-white/80">
            This browser cannot play this file, but it can still be dubbed.
          </p>
        ) : null}
        {captions ? (
          <div className="pointer-events-none absolute inset-x-4 bottom-5 flex justify-center">{captions}</div>
        ) : null}
        {children}
      </div>

      {/* Timeline */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        data-sound="none"
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={Math.round(time)}
        aria-valuetext={`${formatTime(time)} of ${formatTime(total)}`}
        onPointerDown={onTrackDown}
        onPointerMove={onTrackMove}
        onPointerUp={() => {
          dragging.current = false;
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
        className="group/track relative mx-4 mt-1.5 h-6 shrink-0 cursor-pointer select-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ink sm:mx-5"
        style={{ touchAction: "none" }}
      >
        <span aria-hidden className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-active" />
        {total > 0
          ? marks.map((mark) => {
              const from = clamp(mark.start / total, 0, 1);
              const to = clamp(mark.end / total, from, 1);
              const on = time >= mark.start && time <= mark.end;
              return (
                <span
                  key={mark.id}
                  aria-hidden
                  title={mark.label}
                  className={`absolute top-1/2 h-1 -translate-y-1/2 rounded-full ${on ? "bg-muted" : "bg-faint/50"}`}
                  style={{ left: `calc(${from * 100}% + 1px)`, width: `max(3px, calc(${(to - from) * 100}% - 2px))` }}
                />
              );
            })
          : null}
        <span
          aria-hidden
          className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-accent"
          style={{ width: `${progress * 100}%` }}
        />
        <span
          aria-hidden
          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-[3px] ring-panel transition-transform duration-150 group-hover/track:scale-125 motion-reduce:transition-none"
          style={{ left: `${progress * 100}%` }}
        />
        <span
          ref={hoverRef}
          aria-hidden
          data-time=""
          className="pointer-events-none absolute inset-y-0 left-0 w-0 opacity-0 transition-opacity after:absolute after:bottom-full after:left-0 after:-translate-x-1/2 after:rounded-md after:bg-ink after:px-2 after:py-1 after:text-[12px] after:tabular-nums after:leading-none after:text-on-ink after:content-[attr(data-time)] group-hover/track:opacity-100"
        />
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 px-2 pb-2.5 pt-0.5 sm:px-3">
        <button
          type="button"
          onClick={toggle}
          data-playing={playing || undefined}
          data-sound="none"
          aria-label={playing ? "Pause" : "Play"}
          className={key}
        >
          {playing ? (
            <svg aria-hidden width="16" height="16" viewBox="0 0 12 12" fill="currentColor">
              <rect x="2" y="1" width="3" height="10" rx="0.8" />
              <rect x="7" y="1" width="3" height="10" rx="0.8" />
            </svg>
          ) : (
            <svg aria-hidden width="16" height="16" viewBox="0 0 12 12" fill="currentColor">
              <path d="M3 1.6c0-.6.7-1 1.2-.7l6 4.4c.5.3.5 1 0 1.4l-6 4.4c-.5.3-1.2 0-1.2-.7z" />
            </svg>
          )}
        </button>
        <span className="fb-num whitespace-nowrap px-1 text-[13px] text-muted">
          <span className="text-ink">{formatTime(time)}</span> / {formatTime(total)}
        </span>
        {controls ? (
          // Beside the keys where there is room for all of them, else on a row of their own.
          <span className="ml-auto mr-1 flex min-w-0 flex-wrap items-center justify-end gap-2 max-[1399px]:order-last max-[1399px]:mx-0 max-[1399px]:w-full max-[1399px]:justify-start max-[1399px]:px-1 max-[1399px]:pt-1">
            {controls}
          </span>
        ) : null}
        <span className={`flex items-center gap-0.5 ${controls ? "max-[1399px]:ml-auto" : "ml-auto"}`}>
          <button
            type="button"
            onClick={() => changeVolume(volume > 0 ? 0 : 1)}
            aria-label={volume > 0 ? "Mute" : "Unmute"}
            className={key}
          >
            {volume > 0 ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            aria-label="Volume"
            onChange={(event) => changeVolume(Number(event.target.value))}
            className={`range fb-deck-range mr-2 hidden !w-[76px] ${controls ? "min-[1600px]:block" : "xl:block"}`}
            style={{ ["--fill" as string]: `${volume * 100}%` }}
          />
          {kind === "video" ? (
            <button
              type="button"
              onClick={() => void toggleFull()}
              aria-label={full ? "Leave full screen" : "Full screen"}
              title={full ? "Leave full screen" : "Full screen"}
              className={key}
            >
              {full ? <Minimize size={18} aria-hidden /> : <Maximize size={18} aria-hidden />}
            </button>
          ) : null}
        </span>
      </div>
    </div>
  );
}
