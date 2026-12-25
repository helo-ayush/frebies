"use client";

/** One sound and its keys: play, move, volume and speed, on an <audio> element. The looks are in AudioPlayer.tsx. */

import { startTransition, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { bringToFront, registerDeck, type Deck } from "@/components/tool/viewer/decks";

const RATES = [1, 1.25, 1.5, 2, 0.75, 0.5];
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function usePlayer({
  audioRef,
  src,
  duration,
  loop,
  gainAt,
  keepPosition,
  seekRef,
  onTime,
}: {
  audioRef: RefObject<HTMLAudioElement>;
  src: string;
  duration: number;
  /** Plays only this part, round and round. */
  loop?: { start: number; end: number } | null;
  /** How loud a moment is played, for fades that are not in the file yet. */
  gainAt?: (seconds: number) => number;
  /** With a name (e.g. the file's id), only while that name stays the same. */
  keepPosition: boolean | string;
  seekRef?: MutableRefObject<((seconds: number) => void) | null>;
  onTime?: (seconds: number) => void;
}) {
  const resumeRef = useRef<{ time: number; play: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  /** To a tenth of a second while it plays; `now()` is exact. */
  const [time, setTime] = useState(0);
  const [measured, setMeasured] = useState(0);
  const [volume, setVolume] = useState(1);
  const [rate, setRate] = useState(1);
  const total = measured || duration || 0;

  const latest = useRef({ loop, gainAt, volume, time, playing });
  latest.current = { loop, gainAt, volume, time, playing };
  /** The exact moment; the state above follows it in tenths. */
  const exact = useRef(0);

  // A new sound: from the start, or from the same moment for A/B listening.
  const firstSrc = useRef(src);
  const keptFor = useRef(keepPosition);
  useEffect(() => {
    const changed = firstSrc.current !== src;
    const same = keepPosition && keptFor.current === keepPosition;
    firstSrc.current = src;
    keptFor.current = keepPosition;
    resumeRef.current = same && changed ? { time: exact.current, play: latest.current.playing } : null;
    if (!resumeRef.current) {
      exact.current = 0;
      setTime(0);
    }
    if (changed) setMeasured(0);
    setPlaying(false);
    setLoading(false);
    audioRef.current?.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let tenth = -1;
    const tick = () => {
      const audio = audioRef.current;
      // While a new file loads the element says 0; the moment to come back to is kept.
      if (audio && audio.readyState > 0) {
        const { loop: part, gainAt: gain, volume: loud } = latest.current;
        if (part && audio.currentTime >= part.end - 0.02) audio.currentTime = part.start;
        // Always set: a fade that was just switched off must not leave its low volume behind.
        audio.volume = clamp(loud * (gain ? gain(audio.currentTime) : 1), 0, 1);
        exact.current = audio.currentTime;
        const next = Math.floor(audio.currentTime * 10);
        if (next !== tenth) {
          tenth = next;
          const at = audio.currentTime;
          // The figures may wait a moment for the bars.
          startTransition(() => setTime(at));
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [audioRef, playing]);

  useEffect(() => {
    onTime?.(time);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time]);

  function seekTo(seconds: number) {
    const audio = audioRef.current;
    const next = clamp(seconds, 0, total);
    if (audio) audio.currentTime = next;
    exact.current = next;
    setTime(next);
  }
  if (seekRef) seekRef.current = seekTo;

  const deckRef = useRef<Deck>({ toggle: () => undefined, pause: () => undefined });

  async function toggle() {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing || loading) {
      audio.pause();
      setPlaying(false);
      setLoading(false);
      return;
    }
    if (loop && (audio.currentTime < loop.start || audio.currentTime >= loop.end - 0.02)) audio.currentTime = loop.start;
    if (audio.readyState < 3) setLoading(true);
    bringToFront(deckRef.current);
    try {
      await audio.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
    setLoading(false);
  }

  deckRef.current.toggle = () => void toggle();
  deckRef.current.pause = () => audioRef.current?.pause();
  useEffect(() => registerDeck(deckRef.current), []);

  function changeVolume(next: number) {
    const value = clamp(next, 0, 1);
    setVolume(value);
    if (audioRef.current) audioRef.current.volume = value;
  }

  function cycleRate() {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    setRate(next);
    const audio = audioRef.current;
    if (audio) audio.playbackRate = audio.defaultPlaybackRate = next;
  }

  const still = () => {
    setPlaying(false);
    setLoading(false);
  };

  return {
    playing,
    loading,
    time,
    total,
    volume,
    rate,
    toggle,
    seekTo,
    changeVolume,
    cycleRate,
    /** The exact moment, for drawing. */
    now: () => exact.current,
    /** Everything the <audio> element needs. */
    element: {
      ref: audioRef,
      src,
      preload: "metadata" as const,
      className: "hidden",
      onLoadedMetadata: () => {
        const audio = audioRef.current;
        if (!audio) return;
        if (Number.isFinite(audio.duration)) setMeasured(audio.duration);
        audio.volume = volume;
        audio.playbackRate = rate;
        const resume = resumeRef.current;
        resumeRef.current = null;
        if (!resume) return;
        audio.currentTime = exact.current = Math.min(resume.time, audio.duration || resume.time);
        setTime(audio.currentTime);
        if (resume.play) void audio.play().catch(() => undefined);
      },
      onPlay: () => {
        bringToFront(deckRef.current);
        setPlaying(true);
      },
      onPlaying: () => {
        setPlaying(true);
        setLoading(false);
      },
      onWaiting: () => setLoading(true),
      onCanPlay: () => setLoading(false),
      onPause: still,
      onError: still,
      onEnded: () => {
        const audio = audioRef.current;
        if (loop && audio) {
          audio.currentTime = loop.start;
          void audio.play();
        } else {
          still();
          exact.current = audio?.currentTime ?? 0;
          setTime(exact.current);
        }
      },
    },
  };
}
