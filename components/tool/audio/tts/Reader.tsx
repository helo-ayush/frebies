"use client";

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { usePathname } from "next/navigation";
import { Clay } from "@/components/clay/Clay";

/** Where the book is: big beside an empty page, in the corner while you write, in the middle at work, over the sound. */
export type ReaderPlace = "empty" | "corner" | "work" | "sound";

/** `left` moves it to the right of the middle. */
type Box = { top: number; base: number; left: number };

function boxFor(place: ReaderPlace, w: number, h: number): Box {
  const narrow = w < 560;
  // Below 1024px the chosen voice has its own row at the foot of the room: the book stands above it.
  const row = !narrow && window.innerWidth < 1024 ? 70 : 0;
  if (place === "work") return { top: 64, base: narrow ? 250 : 236, left: 0 };
  if (place === "sound") return { top: narrow ? 118 : 60, base: narrow ? 372 : Math.max(366, h * 0.54), left: 0 };
  if (place === "corner") return narrow ? { top: h - 178, base: 80, left: w / 2 - 58 } : { top: h - 178 - row, base: 10 + row, left: w / 2 - 122 };
  return narrow ? { top: h * 0.42, base: 146, left: 0 } : { top: h * 0.25 - row / 2, base: 78 + row, left: w * 0.13 };
}

/**
 * The clay book that reads the script. It walks to its next place on a spring, does as much of the reading as the real
 * job has done, and moves its mouth with the sound while a voiceover plays (`talk` is told the position and loudness).
 */
export function Reader({
  place,
  job,
  talk,
}: {
  place: ReaderPlace;
  job: number;
  talk: MutableRefObject<((share: number, level: number) => void) | null>;
}) {
  const pathname = usePathname();
  const spot = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [fit, setFit] = useState<Box | null>(null);
  const [said, setSaid] = useState<{ share: number; loud: boolean } | null>(null);
  const move = useRef<{ now: Box; speed: Box } | null>(null);

  useEffect(() => {
    const room = spot.current?.parentElement;
    if (!room) return;
    const observer = new ResizeObserver(() => setSize({ w: room.clientWidth, h: room.clientHeight }));
    observer.observe(room);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!size) return;
    const to = boxFor(place, size.w, size.h);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!move.current || calm) {
      move.current = { now: { ...to }, speed: { top: 0, base: 0, left: 0 } };
      setFit(to);
      return;
    }
    const { now, speed } = move.current;
    let frame = 0;
    let last = performance.now();
    const tick = (time: number) => {
      const dt = Math.min(0.032, (time - last) / 1000);
      last = time;
      let rest = true;
      for (const side of ["top", "base", "left"] as const) {
        speed[side] += ((to[side] - now[side]) * 150 - speed[side] * 21) * dt;
        now[side] += speed[side] * dt;
        if (Math.abs(to[side] - now[side]) > 0.4 || Math.abs(speed[side]) > 4) rest = false;
      }
      if (rest) Object.assign(now, to);
      setFit({ ...now });
      if (!rest) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [place, size]);

  // The mouth: open on the loud parts, and further through the page the more has been read.
  const quiet = useRef(0);
  talk.current = (share, level) => {
    window.clearTimeout(quiet.current);
    setSaid({ share, loud: level > 0.22 });
    quiet.current = window.setTimeout(() => setSaid((last) => (last ? { ...last, loud: false } : last)), 260);
  };
  useEffect(() => () => window.clearTimeout(quiet.current), []);
  useEffect(() => {
    if (place !== "sound") setSaid(null);
  }, [place]);

  return (
    <>
      <span ref={spot} hidden />
      {fit ? <Clay className={place === "corner" ? "say-tiny" : ""} name={pathname} job={said ? said.share : job} open={said?.loud ?? false} lively playable fit={fit} /> : null}
    </>
  );
}
