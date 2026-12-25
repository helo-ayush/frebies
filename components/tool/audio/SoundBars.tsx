"use client";

import { useEffect, useRef, type MutableRefObject } from "react";
import { Bars, type BarSize, type Head, type Keep } from "./bars";
import "./sound.css";

const STILL: Head = { at: 0, playing: false, level: 0 };

/**
 * The waveform as chunky bars (bars.ts). It fills its positioned parent, which is also where it feels the cursor.
 * Colours come from --snd-bar, --snd-low and --snd-head, so it fits a colour room and a plain panel alike.
 */
export function SoundBars({
  peaks,
  size = "big",
  view,
  keep = null,
  gain = 1,
  job = null,
  head,
  playing = false,
  position = 0,
  quietRest = false,
  cheer,
  barsRef,
}: {
  peaks: readonly number[];
  size?: BarSize;
  /** The part of the sound across the width, 0 to 1. */
  view?: readonly [number, number];
  keep?: Keep | null;
  gain?: number;
  /** How far a job on this sound is, 0 to 1. Bars light up as it goes. */
  job?: number | null;
  /** Asked on every frame while something moves. */
  head?: () => Head;
  playing?: boolean;
  /** Changes when the sound was moved by hand, so the bars wake up. */
  position?: number;
  /** Bars wait in the quiet colour until they have been played. */
  quietRest?: boolean;
  /** A new value sends one wave through the bars. */
  cheer?: string | number | null;
  barsRef?: MutableRefObject<Bars | null>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bars = useRef<Bars | null>(null);
  const ask = useRef(head);
  ask.current = head;

  useEffect(() => {
    const node = canvas.current!;
    const area = node.parentElement!;
    const made = new Bars(node, size, () => ask.current?.() ?? STILL, quietRest);
    bars.current = made;
    if (barsRef) barsRef.current = made;
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch" && event.buttons === 0) return;
      const box = area.getBoundingClientRect();
      made.point({ x: event.clientX - box.left, y: event.clientY - box.top });
    };
    const away = () => made.point(null);
    const press = (event: PointerEvent) => made.poke(event.clientX - area.getBoundingClientRect().left);
    area.addEventListener("pointermove", over);
    area.addEventListener("pointerleave", away);
    area.addEventListener("pointercancel", away);
    area.addEventListener("pointerdown", press);
    return () => {
      area.removeEventListener("pointermove", over);
      area.removeEventListener("pointerleave", away);
      area.removeEventListener("pointercancel", away);
      area.removeEventListener("pointerdown", press);
      made.free();
      bars.current = null;
      if (barsRef) barsRef.current = null;
    };
  }, [barsRef, quietRest, size]);

  useEffect(() => bars.current?.setPeaks(peaks), [peaks, quietRest, size]);
  const from = view?.[0] ?? 0;
  const to = view?.[1] ?? 1;
  useEffect(() => bars.current?.setView(from, to), [from, to, quietRest, size]);
  const { from: start = -1, to: end = -1, fadeIn = 0, fadeOut = 0 } = keep ?? {};
  useEffect(
    () => bars.current?.setKeep(start < 0 ? null : { from: start, to: end, fadeIn, fadeOut }),
    [start, end, fadeIn, fadeOut, quietRest, size],
  );
  useEffect(() => bars.current?.setGain(gain), [gain, quietRest, size]);
  useEffect(() => bars.current?.setJob(job), [job, quietRest, size]);
  useEffect(() => bars.current?.wake(), [playing, position]);
  useEffect(() => {
    if (cheer) bars.current?.cheer();
  }, [cheer]);

  return <canvas ref={canvas} aria-hidden className="snd-bars" />;
}
