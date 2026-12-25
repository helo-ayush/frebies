"use client";

import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { VoiceFace } from "@/components/tool/audio/SoundStage";
import { formatTime } from "@/components/tool/audio/format";
import type { SttResult } from "./model";

/** A pause this long (in seconds) starts a new paragraph, and so does a run of this many lines. */
const PAUSE = 1.4;
const LONG = 5;

type Turn = { speaker: number; fresh: boolean; from: number; to: number };

/** Lines put together into paragraphs: one voice, no long pause, not too much at once. */
function turnsOf(result: SttResult): Turn[] {
  const turns: Turn[] = [];
  result.utterances.forEach((line, index) => {
    const last = turns[turns.length - 1];
    const before = result.utterances[index - 1];
    if (last && last.speaker === line.speaker && line.start - before.end < PAUSE && index - last.from < LONG) last.to = index + 1;
    else turns.push({ speaker: line.speaker, fresh: !last || last.speaker !== line.speaker, from: index, to: index + 1 });
  });
  return turns;
}

/**
 * The transcript as a page to read. Press any words to hear them; while the sound plays, the words being said stand out
 * and the page follows along.
 */
export function TranscriptView({
  title,
  keys,
  result,
  speakers,
  text,
  spoken,
  playing,
  onSeek,
}: {
  title: string;
  /** Keys beside the title. */
  keys: ReactNode;
  result: SttResult;
  /** Show who is talking. */
  speakers: boolean;
  /** Plain text to show instead, once it was edited by hand (or has no lines). */
  text: string | null;
  /** The line playing now. */
  spoken: number;
  playing: boolean;
  onSeek: (seconds: number) => void;
}) {
  const turns = useMemo(() => turnsOf(result), [result]);
  const scroller = useRef<HTMLDivElement>(null);
  /** When the page was last scrolled by hand: it doesn't follow for a while after that. */
  const touched = useRef(0);

  useEffect(() => {
    if (!playing || spoken < 0 || Date.now() - touched.current < 5000) return;
    const box = scroller.current;
    const line = box?.querySelector<HTMLElement>(`[data-line="${spoken}"]`);
    if (!box || !line) return;
    // On a phone the whole screen scrolls and not the page in it.
    const inside = getComputedStyle(box).overflowY !== "visible";
    if (inside && box.scrollHeight <= box.clientHeight + 4) return;
    const tall = inside ? box.clientHeight : window.innerHeight;
    const at = line.getBoundingClientRect().top - (inside ? box.getBoundingClientRect().top : 0);
    if (at > tall * 0.2 && at < tall * (inside ? 0.66 : 0.5)) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    (inside ? box : window).scrollBy({ top: at - tall * 0.32, behavior: calm ? "auto" : "smooth" });
  }, [playing, spoken]);

  /** On a time, up and down go line by line. */
  function onTimeKey(event: KeyboardEvent<HTMLButtonElement>, turn: Turn) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const now = spoken >= turn.from && spoken < turn.to ? spoken : turn.from;
    const next = Math.min(result.utterances.length - 1, Math.max(0, now + (event.key === "ArrowDown" ? 1 : -1)));
    onSeek(result.utterances[next].start);
    const home = turns.findIndex((item) => next >= item.from && next < item.to);
    scroller.current?.querySelectorAll<HTMLElement>(".heard-time")[home]?.focus();
  }

  const byHand = () => (touched.current = Date.now());

  return (
    <div
      ref={scroller}
      tabIndex={0}
      aria-label="Transcript"
      role="region"
      onWheel={byHand}
      onTouchMove={byHand}
      className="heard-scroll studio-main"
    >
      <div className="heard-column">
        <div className="heard-top">
          <h2 className="app-h2">{title}</h2>
          {keys}
        </div>

        {text !== null ? (
          <p className="heard-plain fb-num">{text}</p>
        ) : (
          <ol className={spoken >= 0 ? "is-heard" : ""}>
            {turns.map((turn) => {
              const start = result.utterances[turn.from].start;
              const name = `Speaker ${turn.speaker + 1}`;
              const named = speakers && turn.fresh;
              return (
                <li key={turn.from} className={`heard-turn ${named ? "is-new" : ""}`}>
                  {named ? (
                    <>
                      <VoiceFace name={name} className="heard-face h-10 w-10 text-[15px]">
                        {turn.speaker + 1}
                      </VoiceFace>
                      <p className="heard-who">{name}</p>
                    </>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onSeek(start)}
                    onKeyDown={(event) => onTimeKey(event, turn)}
                    title="Hear it from here. Up and down go line by line."
                    aria-label={`Go to ${formatTime(start)}`}
                    className="heard-time fb-num"
                  >
                    {formatTime(start)}
                  </button>
                  <p className="heard-say">
                    {result.utterances.slice(turn.from, turn.to).map((line, step) => {
                      const index = turn.from + step;
                      return (
                        <span key={index}>
                          <span data-line={index} onClick={() => onSeek(line.start)} className={`heard-line ${spoken === index ? "is-now" : ""}`}>
                            {line.transcript}
                          </span>{" "}
                        </span>
                      );
                    })}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
