"use client";

/**
 * The split song as a small mixer: one row of bars per track, each with its fader, playing together from the same clock.
 * The bars are as tall as the track is loud. The mix can be saved as a WAV, made in the browser.
 */

import { startTransition, useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Loader2 } from "lucide-react";
import { levelAt, type Head } from "@/components/tool/audio/bars";
import { formatTime } from "@/components/tool/audio/format";
import { PlayMark } from "@/components/tool/audio/AudioPlayer";
import { SoundBars } from "@/components/tool/audio/SoundBars";
import { bringToFront, registerDeck, type Deck } from "@/components/tool/viewer/decks";
import { Fader } from "./Fader";
import { MIXER_PRESETS, type MixerPreset, type VocalJobSnapshot } from "./model";
import { encodePcm16Wav } from "./wav";
import "./mixer.css";

type Side = "vocals" | "instrumental";
type Channel = { gain: number; muted: boolean; solo: boolean };
type Desk = Record<Side, Channel>;

const FULL: Channel = { gain: 1, muted: false, solo: false };
const NAME: Record<Side, string> = { vocals: "Vocals", instrumental: "Instrumental" };
const other = (side: Side): Side => (side === "vocals" ? "instrumental" : "vocals");

/** How loud a track really is, with mute and solo counted in. */
function loudness(desk: Desk, side: Side) {
  const { gain, muted, solo } = desk[side];
  return muted || (desk[other(side)].solo && !solo) ? 0 : gain;
}

export function Mixer({ job, onError }: { job: VocalJobSnapshot; onError: (message: string) => void }) {
  const [desk, setDesk] = useState<Desk>({ vocals: FULL, instrumental: FULL });
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [total, setTotal] = useState(job.durationSec || 0);
  /** In tenths of a second while it plays. */
  const [time, setTime] = useState(0);

  const context = useRef<AudioContext | null>(null);
  const buffers = useRef<Partial<Record<Side, AudioBuffer>> | null>(null);
  const gains = useRef<Partial<Record<Side, GainNode>>>({});
  const sources = useRef<AudioBufferSourceNode[]>([]);
  const clock = useRef({ started: 0, offset: 0, playing: false });
  const loadingJob = useRef<Promise<boolean> | null>(null);
  const now = useRef(desk);
  now.current = desk;

  const sides = (["vocals", "instrumental"] as const).filter((side) => (side === "vocals" ? job.vocalsUrl : job.instrumentalUrl));

  const position = useCallback(() => {
    const { started, offset, playing: on } = clock.current;
    return on && context.current ? offset + (context.current.currentTime - started) : offset;
  }, []);

  // The links are signed anew while the page asks for news; the song stays the same.
  const song = useRef(job);
  song.current = job;
  const say = useRef(onError);
  say.current = onError;
  const visit = useRef(0);

  /** Fetches and decodes both tracks, once, at the rate they were saved in. */
  const load = useCallback(() => {
    const mine = visit.current;
    loadingJob.current ??= (async () => {
      setLoading(true);
      try {
        const decoder = new OfflineAudioContext(2, 1, song.current.sampleRate || 44100);
        const read = async (url: string | null) => {
          if (!url) return undefined;
          const res = await fetch(url);
          if (!res.ok) throw new Error();
          return decoder.decodeAudioData(await res.arrayBuffer());
        };
        const [vocals, instrumental] = await Promise.all([read(song.current.vocalsUrl), read(song.current.instrumentalUrl)]);
        if (mine !== visit.current) return false;
        buffers.current = { vocals, instrumental };
        setTotal(Math.max(vocals?.duration ?? 0, instrumental?.duration ?? 0) || song.current.durationSec || 0);
        return true;
      } catch {
        if (mine !== visit.current) return false;
        loadingJob.current = null;
        say.current("The two tracks could not be loaded. Check your connection and try again.");
        return false;
      } finally {
        if (mine === visit.current) setLoading(false);
      }
    })();
    return loadingJob.current;
  }, []);

  const stop = useCallback((rewind = false) => {
    clock.current.offset = rewind ? 0 : position();
    clock.current.playing = false;
    sources.current.forEach((source) => {
      try {
        source.stop();
      } catch {
        // Already over.
      }
    });
    sources.current = [];
    setTime(clock.current.offset);
    setPlaying(false);
  }, [position]);

  const play = useCallback(async (from?: number) => {
    if (!(await load())) return;
    const tracks = buffers.current;
    if (!tracks) return;
    const ctx = (context.current ??= new AudioContext());
    if (ctx.state === "suspended") await ctx.resume();
    stop();
    const longest = Math.max(tracks.vocals?.duration ?? 0, tracks.instrumental?.duration ?? 0);
    const wanted = from ?? clock.current.offset;
    const offset = wanted >= longest - 0.02 ? 0 : Math.max(0, wanted);
    // Both start on the same tick of the same clock, so they never drift apart.
    const at = ctx.currentTime + 0.02;
    (["vocals", "instrumental"] as const).forEach((side) => {
      const buffer = tracks[side];
      if (!buffer) return;
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buffer;
      gain.gain.value = loudness(now.current, side);
      source.connect(gain).connect(ctx.destination);
      source.start(at, Math.min(offset, buffer.duration));
      gains.current[side] = gain;
      sources.current.push(source);
    });
    clock.current = { started: at, offset, playing: true };
    bringToFront(deck.current);
    setPlaying(true);
  }, [load, stop]);

  const deck = useRef<Deck>({ toggle: () => undefined, pause: () => undefined });
  deck.current.toggle = () => (clock.current.playing ? stop() : void play());
  deck.current.pause = () => clock.current.playing && stop();
  useEffect(() => registerDeck(deck.current), []);

  useEffect(() => {
    void load();
    return () => {
      visit.current += 1;
      clock.current.playing = false;
      sources.current.forEach((source) => {
        try {
          source.stop();
        } catch {
          // Already over.
        }
      });
      void context.current?.close();
      context.current = null;
      buffers.current = null;
      loadingJob.current = null;
    };
  }, [load]);

  // Faders are heard at once, without a click.
  useEffect(() => {
    const ctx = context.current;
    if (!ctx) return;
    (["vocals", "instrumental"] as const).forEach((side) => gains.current[side]?.gain.setTargetAtTime(loudness(desk, side), ctx.currentTime, 0.015));
  }, [desk]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let tenth = -1;
    const tick = () => {
      const at = position();
      if (total > 0 && at >= total) {
        stop(true);
        return;
      }
      const next = Math.floor(at * 10);
      if (next !== tenth) {
        tenth = next;
        // The figures may wait a moment for the bars.
        startTransition(() => setTime(Math.max(0, at)));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, position, stop, total]);

  function seek(seconds: number) {
    const next = Math.min(total, Math.max(0, seconds));
    clock.current.offset = next;
    setTime(next);
    if (clock.current.playing) void play(next);
  }

  function set(side: Side, change: Partial<Channel>) {
    setDesk((current) => ({ ...current, [side]: { ...current[side], ...change } }));
  }

  function applyPreset(preset: MixerPreset) {
    setDesk({
      vocals: { gain: preset.vocalsGain, muted: preset.vocalsMuted, solo: false },
      instrumental: { gain: preset.instrumentalGain, muted: preset.instrumentalMuted, solo: false },
    });
  }

  /** Mixes both tracks at the volumes on the desk and saves the result. */
  async function saveMix() {
    setExporting(true);
    try {
      if (!(await load())) return;
      const tracks = buffers.current ?? {};
      const present = (["vocals", "instrumental"] as const).flatMap((side) => (tracks[side] ? [{ side, buffer: tracks[side] }] : []));
      if (!present.length) throw new Error("The tracks could not be loaded. Try again.");
      const offline = new OfflineAudioContext(
        Math.max(...present.map(({ buffer }) => buffer.numberOfChannels)),
        Math.max(...present.map(({ buffer }) => buffer.length)),
        present[0].buffer.sampleRate,
      );
      for (const { side, buffer } of present) {
        const loud = loudness(now.current, side);
        if (loud === 0) continue;
        const source = offline.createBufferSource();
        const gain = offline.createGain();
        source.buffer = buffer;
        gain.gain.value = loud;
        source.connect(gain).connect(offline.destination);
        source.start(0);
      }
      const url = URL.createObjectURL(encodePcm16Wav(await offline.startRendering()));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${job.sourceFileName.replace(/\.[^/.]+$/, "")}_custom_mix.wav`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (error) {
      onError(error instanceof Error ? error.message : "The mix could not be saved. Try again.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <section aria-label="Mixer" className="mix">
      <div role="group" aria-label="Ready-made mixes" className="mix-sets">
        {MIXER_PRESETS.map((preset) => {
          const { vocals, instrumental } = desk;
          const on =
            !vocals.solo &&
            !instrumental.solo &&
            preset.vocalsGain === vocals.gain &&
            preset.instrumentalGain === instrumental.gain &&
            preset.vocalsMuted === vocals.muted &&
            preset.instrumentalMuted === instrumental.muted;
          return (
            <button key={preset.id} type="button" aria-pressed={on} onClick={() => applyPreset(preset)} className={`snd-key is-pill ${on ? "is-on" : ""}`}>
              {preset.label}
            </button>
          );
        })}
      </div>

      <div className="mix-tracks">
        {sides.map((side, index) => {
          const loud = loudness(desk, side);
          const { muted, solo, gain } = desk[side];
          return (
            <Track
              key={side}
              side={side}
              lead={index === 0}
              peaks={side === "vocals" ? job.vocalsPeaks : job.instrumentalPeaks}
              gain={gain}
              loud={loud}
              muted={muted}
              solo={solo}
              playing={playing}
              time={time}
              total={total}
              position={position}
              onSet={(change) => set(side, change)}
              onSeek={seek}
              onToggle={() => deck.current.toggle()}
            />
          );
        })}
      </div>

      <div className="snd-deck">
        <div className={`snd-clock ${total >= 3600 ? "is-long" : ""}`}>
          <span className="app-big">{formatTime(time, true)}</span>
          <span className="snd-of fb-num">of {formatTime(total, true)}</span>
        </div>
        <div className="snd-keys">
          <button
            type="button"
            data-sound="none"
            disabled={loading}
            data-playing={playing || undefined}
            onClick={() => deck.current.toggle()}
            aria-label={loading ? "Loading the tracks" : playing ? "Pause" : "Play both tracks"}
            className="snd-play"
          >
            <PlayMark playing={playing} loading={loading} />
          </button>
        </div>
        <div className="snd-loud">
          <button type="button" disabled={exporting || loading} onClick={() => void saveMix()} title="Saves both tracks at these volumes as one WAV" className="snd-key is-pill">
            {exporting ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
            Save this mix
          </button>
        </div>
      </div>
    </section>
  );
}

/** One track: its name and keys, its fader, its bars. */
function Track({
  side,
  lead,
  peaks,
  gain,
  loud,
  muted,
  solo,
  playing,
  time,
  total,
  position,
  onSet,
  onSeek,
  onToggle,
}: {
  side: Side;
  /** The row that takes the keyboard for moving through the song. */
  lead: boolean;
  peaks: number[];
  gain: number;
  loud: number;
  muted: boolean;
  solo: boolean;
  playing: boolean;
  time: number;
  total: number;
  position: () => number;
  onSet: (change: Partial<Channel>) => void;
  onSeek: (seconds: number) => void;
  onToggle: () => void;
}) {
  const wave = useRef<HTMLDivElement>(null);
  const label = NAME[side];
  const name = label.toLowerCase();

  const head = (): Head => {
    const at = total > 0 ? Math.min(1, Math.max(0, position() / total)) : 0;
    return { at, playing, level: playing ? Math.min(1, levelAt(peaks, at) * loud) : 0 };
  };

  function seekTo(event: PointerEvent<HTMLDivElement>) {
    const box = wave.current!.getBoundingClientRect();
    onSeek(((event.clientX - box.left) / box.width) * total);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 10 : 2;
    if (event.key === "ArrowLeft") onSeek(position() - step);
    else if (event.key === "ArrowRight") onSeek(position() + step);
    else if (event.key === "Home") onSeek(0);
    else if (event.key === "End") onSeek(total);
    else if (event.key === " " || event.key === "Enter") onToggle();
    else return;
    event.preventDefault();
  }

  return (
    <div className="mix-track" data-side={side}>
      <div className="mix-name">
        <p className="snd-name">{label}</p>
        <p className="mix-loud fb-num">{Math.round(loud * 100)}%</p>
        <div className="mix-keys">
          <button type="button" aria-pressed={muted} aria-label={`Mute ${name}`} onClick={() => onSet({ muted: !muted })} className={`snd-key is-pill ${muted ? "is-on" : ""}`}>
            Mute
          </button>
          <button
            type="button"
            aria-pressed={solo}
            aria-label={`Solo ${name}`}
            title={`Hear only the ${name}`}
            onClick={() => onSet({ solo: !solo })}
            className={`snd-key is-pill ${solo ? "is-on" : ""}`}
          >
            Solo
          </button>
        </div>
      </div>
      <Fader label={label} value={gain} dim={loud === 0} onChange={(value) => onSet({ gain: value })} />
      <div
        ref={wave}
        {...(lead
          ? {
              role: "slider",
              tabIndex: 0,
              "aria-label": "Mixer position",
              "aria-valuemin": 0,
              "aria-valuemax": Math.round(total),
              "aria-valuenow": Math.round(time),
              "aria-valuetext": `${formatTime(time, true)} of ${formatTime(total, true)}`,
              onKeyDown,
            }
          : { "aria-hidden": true })}
        data-sound="none"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          seekTo(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons === 1 && event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event);
        }}
        className="mix-wave"
      >
        <SoundBars peaks={peaks} size="track" gain={loud} head={head} playing={playing} position={time} />
      </div>
    </div>
  );
}
