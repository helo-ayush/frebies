"use client";

import { useEffect, useRef, type KeyboardEvent, type MutableRefObject, type PointerEvent } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { PlayMark } from "@/components/tool/audio/AudioPlayer";
import { SoundBars } from "@/components/tool/audio/SoundBars";
import { levelAt } from "@/components/tool/audio/bars";
import { formatTime } from "@/components/tool/audio/format";
import { usePlayer } from "@/components/tool/audio/usePlayer";
import "./heard.css";

/**
 * The recording's player. It is one element in both of its shapes, tall while there is only the sound and a single row
 * under the finished page (`row`), so listening carries on when the transcript arrives.
 */
export function HeardPlayer({
  src,
  duration,
  peaks,
  fileName,
  row,
  busy,
  seekRef,
  onHear,
}: {
  src: string;
  duration: number;
  peaks: number[];
  fileName: string;
  row: boolean;
  /** The words are being written: the bars wait in the quiet colour. */
  busy: boolean;
  seekRef: MutableRefObject<((seconds: number, play?: boolean) => void) | null>;
  /** Told where the sound is, if it is playing, and how loud it is there. */
  onHear: (seconds: number, playing: boolean, level: number) => void;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const moving = useRef(false);
  const playingRef = useRef(false);

  const player = usePlayer({
    audioRef,
    src,
    duration,
    keepPosition: false,
    onTime: (seconds) => onHear(seconds, playingRef.current, duration > 0 ? levelAt(peaks, seconds / duration) : 0),
  });
  const { playing, loading, time, total, volume, rate } = player;
  playingRef.current = playing;
  seekRef.current = (seconds, play) => {
    player.seekTo(seconds);
    if (play && !playing) void player.toggle();
  };

  // Stopping doesn't move the time, so it is told here.
  useEffect(() => {
    onHear(player.now(), playing, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const at = (clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    return box && total > 0 ? Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * total : 0;
  };

  function press(event: PointerEvent<HTMLDivElement>) {
    if (total <= 0 || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    moving.current = true;
    player.seekTo(at(event.clientX));
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (tip.current && track.current && total > 0) {
      const box = track.current.getBoundingClientRect();
      const x = Math.min(box.width, Math.max(0, event.clientX - box.left));
      tip.current.style.transform = `translateX(${x}px)`;
      tip.current.dataset.time = formatTime((x / box.width) * total, true);
    }
    if (moving.current) player.seekTo(at(event.clientX));
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 10 : 2;
    if (event.key === "ArrowLeft") player.seekTo(player.now() - step);
    else if (event.key === "ArrowRight") player.seekTo(player.now() + step);
    else if (event.key === "Home") player.seekTo(0);
    else if (event.key === "End") player.seekTo(total);
    else if (event.key === " " || event.key === "Enter") void player.toggle();
    else return;
    event.preventDefault();
  }

  const skip = (seconds: number) => (
    <button
      type="button"
      onClick={() => player.seekTo(player.now() + seconds)}
      aria-label={seconds < 0 ? "Back 5 seconds" : "Forward 5 seconds"}
      title={seconds < 0 ? "Back 5 seconds" : "Forward 5 seconds"}
      className="snd-key fb-num max-sm:[.is-row_&]:hidden"
    >
      {seconds < 0 ? "−5" : "+5"}
    </button>
  );

  return (
    <div className={`snd-player heard-player ${row ? "is-row" : ""}`}>
      <audio {...player.element} />
      <div
        ref={track}
        role="slider"
        data-sound="none"
        tabIndex={0}
        aria-label={`${fileName}, position`}
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={Math.round(time)}
        aria-valuetext={`${formatTime(time, true)} of ${formatTime(total, true)}`}
        title="Space plays and pauses, arrow keys move two seconds"
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={() => (moving.current = false)}
        onPointerCancel={() => (moving.current = false)}
        onKeyDown={onKeyDown}
        className="snd-track"
        style={{ touchAction: "pan-y" }}
      >
        <SoundBars
          peaks={peaks}
          size={row ? "track" : "big"}
          job={busy ? 0 : null}
          head={() => {
            const share = total > 0 ? Math.min(1, player.now() / total) : 0;
            return { at: share, playing, level: playing ? levelAt(peaks, share) * volume : 0 };
          }}
          playing={playing}
          position={time}
        />
        <span ref={tip} aria-hidden data-time="" className="snd-tip" />
      </div>

      <div className="snd-clock">
        <span className="app-big">{formatTime(time, !row)}</span>
        <span className={`snd-of fb-num ${row ? "hidden" : ""}`}>of {formatTime(total, true)}</span>
      </div>

      <div className="snd-keys">
        {skip(-5)}
        <button
          type="button"
          onClick={() => void player.toggle()}
          aria-label={loading ? "Loading audio" : playing ? "Pause" : "Play"}
          aria-busy={loading || undefined}
          data-playing={playing || undefined}
          className="snd-play"
        >
          <PlayMark playing={playing} loading={loading} />
        </button>
        {skip(5)}
      </div>

      <div className="snd-loud">
        <button type="button" onClick={player.cycleRate} aria-label={`Playback speed ${rate}×`} title={`Playback speed ${rate}×`} className="snd-key fb-num">
          {rate}×
        </button>
        <button
          type="button"
          onClick={() => player.changeVolume(volume > 0 ? 0 : 1)}
          aria-label={volume > 0 ? "Mute" : "Unmute"}
          title={volume > 0 ? "Mute" : "Unmute"}
          className="snd-key"
        >
          {volume > 0 ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />}
        </button>
        {row ? null : (
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            aria-label="Volume"
            onChange={(event) => player.changeVolume(Number(event.target.value))}
            className="snd-range fb-bare"
            style={{ ["--fill" as string]: `${volume * 100}%` }}
          />
        )}
      </div>
    </div>
  );
}
