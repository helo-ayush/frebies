"use client";

/**
 * The video player: the picture lying on the stage, a thick way through it that shows where the script's lines fall,
 * and a big time with one round key. Recordings play through it too: their bars stand where the picture would be.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Loader2, Maximize, Minimize, Volume2, VolumeX } from "lucide-react";
import { PlayMark } from "@/components/tool/audio/AudioPlayer";
import { SoundBars } from "@/components/tool/audio/SoundBars";
import { levelAt } from "@/components/tool/audio/bars";
import { formatTime } from "@/components/tool/audio/format";
import { bringToFront, registerDeck, type Deck } from "./decks";
import "@/components/tool/video/dub/dub.css";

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
  badge,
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
  /** What to read and hear: extra choices in the row of keys. */
  controls?: ReactNode;
  /** A word beside the time, e.g. that the voice is made by AI. */
  badge?: ReactNode;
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

  const lines =
    total > 0
      ? marks.map((mark) => {
          const from = clamp(mark.start / total, 0, 1);
          const to = clamp(mark.end / total, from, 1);
          return (
            <span
              key={mark.id}
              className={`dub-line-mark ${time >= mark.start && time <= mark.end ? "is-now" : ""}`}
              style={{ left: `calc(${from * 100}% + 1px)`, width: `max(4px, calc(${(to - from) * 100}% - 3px))` }}
            />
          );
        })
      : null;

  /** The way through the file: a thick bar under a picture, or the sound's own bars. */
  const way = {
    ref: trackRef,
    role: "slider",
    tabIndex: 0,
    "data-sound": "none",
    "aria-label": "Position",
    "aria-valuemin": 0,
    "aria-valuemax": Math.round(total),
    "aria-valuenow": Math.round(time),
    "aria-valuetext": `${formatTime(time)} of ${formatTime(total)}`,
    onPointerDown: onTrackDown,
    onPointerMove: onTrackMove,
    onPointerUp: () => {
      dragging.current = false;
    },
    onPointerCancel: () => {
      dragging.current = false;
    },
  } as const;

  return (
    <div
      ref={rootRef}
      onKeyDown={onKeyDown}
      role="group"
      aria-label={title}
      aria-describedby={help}
      data-slot="video-deck"
      className={`dub-deck ${full ? "is-full" : ""} ${className}`}
    >
      <p id={help} className="sr-only">
        Space plays and pauses, arrows move three seconds, M mutes, F is full screen.
      </p>

      {kind === "audio" ? (
        <div {...way} data-room="video" className="dub-sound in-room snd-track">
          <div className="dub-bars">
            <SoundBars
              peaks={peaks ?? []}
              head={() => {
                const share = total > 0 ? clamp((videoRef.current?.currentTime ?? 0) / total, 0, 1) : 0;
                return { at: share, playing, level: playing ? levelAt(peaks ?? [], share) * volume : 0 };
              }}
              playing={playing}
              position={time}
            />
          </div>
          <div aria-hidden className="dub-rail">{lines}</div>
          <span ref={hoverRef} aria-hidden data-time="" className="snd-tip" />
        </div>
      ) : null}
      <div
        className={kind === "audio" ? "hidden" : "dub-picture"}
        style={{ "--ratio": String(ratio || 16 / 9) } as CSSProperties}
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
        />
        {waiting && playing ? (
          <span className="pointer-events-none absolute inset-0 grid place-items-center">
            <Loader2 size={30} className="animate-spin" aria-hidden />
          </span>
        ) : null}
        {failed ? (
          <p className="absolute inset-0 grid place-items-center p-6 text-center text-[16px] text-white">
            This browser can&rsquo;t play this file, but it can still be dubbed.
          </p>
        ) : null}
        {captions ? <div className="dub-caption">{captions}</div> : null}
        {children}
      </div>
      {kind === "audio" && captions ? <div className="mt-4 flex justify-center text-center">{captions}</div> : null}

      {kind === "video" ? (
        <div {...way} className="dub-way">
          <div aria-hidden className="dub-rail">
            <span className="dub-layer">{lines}</span>
            <span className={`dub-layer is-gone ${marks.length ? "" : "is-plain"}`} style={{ clipPath: `inset(0 ${100 - progress * 100}% 0 0)` }}>
              {lines}
            </span>
          </div>
          <span aria-hidden className="dub-knob" style={{ left: `${progress * 100}%` }} />
          <span ref={hoverRef} aria-hidden data-time="" className="snd-tip" />
        </div>
      ) : null}

      <div className="dub-keys">
        <div className="dub-clock">
          <span className="app-big">{formatTime(time, true)}</span>
          <span className="snd-of fb-num">of {formatTime(total, true)}</span>
          {badge}
        </div>
        <button type="button" onClick={toggle} data-playing={playing || undefined} data-sound="none" aria-label={playing ? "Pause" : "Play"} className="snd-play">
          <PlayMark playing={playing} />
        </button>
        <div className="dub-more">
          {controls}
          <span className="dub-end flex items-center">
            <button type="button" onClick={cycleRate} aria-label={`Playback speed ${rate}×`} title={`Playback speed ${rate}×`} className="snd-key fb-num">
              {rate}×
            </button>
            <button type="button" onClick={() => changeVolume(volume > 0 ? 0 : 1)} aria-label={volume > 0 ? "Mute" : "Unmute"} title={volume > 0 ? "Mute" : "Unmute"} className="snd-key">
              {volume > 0 ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />}
            </button>
            {controls ? null : (
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                aria-label="Volume"
                onChange={(event) => changeVolume(Number(event.target.value))}
                className="snd-range fb-bare"
                style={{ ["--fill" as string]: `${volume * 100}%` }}
              />
            )}
            {kind === "video" ? (
              <button type="button" onClick={() => void toggleFull()} aria-label={full ? "Leave full screen" : "Full screen"} title={full ? "Leave full screen" : "Full screen"} className="snd-key">
                {full ? <Minimize size={18} aria-hidden /> : <Maximize size={18} aria-hidden />}
              </button>
            ) : null}
          </span>
        </div>
      </div>
    </div>
  );
}
