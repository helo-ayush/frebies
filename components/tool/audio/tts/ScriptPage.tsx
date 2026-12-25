"use client";

import { useMemo, useRef, type KeyboardEvent, type RefObject } from "react";
import { Play } from "lucide-react";
import { Roll } from "@/components/ui/Roll";
import { formatTime } from "@/components/tool/audio/format";
import { CREDITS_LIVE } from "@/lib/site/business";
import { DRAMA_EXPRESSION_TAGS, TTS_MAX_CHARS } from "./model";

const CUES = new Set<string>(DRAMA_EXPRESSION_TAGS.map((item) => item.tag));

/** A few words are set large. The type settles down as the script grows, a new line counting like a short sentence. */
function typeFor(text: string) {
  const weight = text.length + (text.match(/\n/g)?.length ?? 0) * 38;
  return weight <= 110 ? "xl" : weight <= 330 ? "l" : weight <= 900 ? "m" : "s";
}

/** The page to write on: the script itself, the cues that go into it, and how long and how much it will be. */
export function ScriptPage({
  text,
  onText,
  onKeyDown,
  onCue,
  onSample,
  inputRef,
  seconds,
  cost,
}: {
  text: string;
  onText: (next: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onCue: (tag: string) => void;
  onSample: () => void;
  inputRef: RefObject<HTMLTextAreaElement>;
  /** How long it takes to say, about. */
  seconds: number;
  /** What it costs, in credits. */
  cost: number;
}) {
  const marks = useRef<HTMLDivElement>(null);
  const empty = text.trim().length === 0;
  const over = text.length > TTS_MAX_CHARS;
  const pieces = useMemo(() => text.split(/(\[[a-z]+\])/g), [text]);
  const hasCues = pieces.some((piece) => CUES.has(piece));

  return (
    <div className="say-page" data-type={typeFor(text)}>
      <div className="say-sheet">
        {hasCues ? (
          <div ref={marks} aria-hidden className="say-text say-marks">
            {pieces.map((piece, index) => (CUES.has(piece) ? <mark key={index}>{piece}</mark> : piece))}
            {"\n"}
          </div>
        ) : null}
        <textarea
          id="tts-script-input"
          ref={inputRef}
          value={text}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKeyDown}
          onScroll={(event) => {
            if (marks.current) marks.current.scrollTop = event.currentTarget.scrollTop;
          }}
          placeholder="Type what you want to hear"
          spellCheck
          aria-label="Script to turn into speech"
          aria-describedby="tts-script-help"
          aria-invalid={over || undefined}
          className="say-text"
        />
        <span id="tts-script-help" className="sr-only">
          Up to {TTS_MAX_CHARS.toLocaleString()} characters. Control and Enter makes the voiceover.
        </span>
        {/* The next step sits under the empty line, where the eye already is. */}
        {empty && text.length === 0 ? (
          <div className="say-start">
            <button type="button" onClick={onSample} className="snd-key is-pill">
              <Play size={15} fill="currentColor" aria-hidden />
              Try a sample
            </button>
            <span className="max-sm:hidden">or paste a script</span>
          </div>
        ) : null}
      </div>

      <div className="say-foot" style={empty ? undefined : { ["--say-book" as string]: "clamp(0px, 100vw - 640px, 172px)" }}>
        <div role="group" aria-label="Add a cue to the script" className="say-cues">
          {DRAMA_EXPRESSION_TAGS.map((item) => (
            <button key={item.tag} type="button" title={`Put ${item.tag} at the cursor`} onClick={() => onCue(item.tag)} className="say-cue">
              {item.label}
            </button>
          ))}
        </div>
        {empty ? null : (
          <div className="say-figures">
            <span className="say-figure" title="About how long it takes to say">
              <span className="app-big">
                <Roll value={seconds} text={formatTime(seconds)} />
              </span>
              <span>of speech</span>
            </span>
            {CREDITS_LIVE ? (
              <span className="say-figure">
                <span className="app-big">
                  <Roll value={cost} text={cost.toLocaleString()} />
                </span>
                <span>{cost === 1 ? "credit" : "credits"}</span>
              </span>
            ) : null}
            <span className={`say-count fb-num ${over ? "is-over" : ""}`}>
              {over
                ? `${(text.length - TTS_MAX_CHARS).toLocaleString()} characters too long`
                : `${text.length.toLocaleString()} of ${TTS_MAX_CHARS.toLocaleString()}`}
              {over ? null : <span className="say-hot"> · Ctrl + Enter</span>}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
