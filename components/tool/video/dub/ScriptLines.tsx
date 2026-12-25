"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { SampleKey } from "@/components/tool/audio/tts/VoiceRow";
import { formatTime } from "@/components/tool/audio/format";
import { DUB_EXPRESSION_TAGS, type DubSegment } from "@/lib/video/dub-types";
import "./dub.css";

/**
 * The script as lines to change: the new words large, what was said under them. Press a face to play from that line.
 * The cues for how a line is said open under the line being written.
 */
export function ScriptLines({
  segments,
  now,
  language,
  languageCode,
  fresh,
  onPlay,
  onChange,
  onRemove,
  onFocusLine,
  onCue,
}: {
  segments: DubSegment[];
  /** Where the video is, in seconds. */
  now: number;
  language: string;
  languageCode: string;
  /** A line that was just added: it takes the cursor. */
  fresh: string | null;
  onPlay: (seconds: number) => void;
  onChange: (id: string, patch: Partial<Pick<DubSegment, "sourceText" | "translatedText">>) => void;
  onRemove: (id: string) => void;
  onFocusLine: (id: string) => void;
  onCue: (tag: string) => void;
}) {
  const [writing, setWriting] = useState<string | null>(null);
  const box = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (!fresh) return;
    box.current?.querySelector<HTMLTextAreaElement>(`[data-line="${fresh}"] textarea`)?.focus();
  }, [fresh]);

  return (
    <ol ref={box} className="dub-lines">
      {segments.map((seg, index) => {
        const live = now >= seg.startSec && now <= seg.endSec;
        const speaker = typeof seg.speaker === "number" ? `Speaker ${seg.speaker + 1}` : null;
        const open = writing === seg.id;
        return (
          <li key={seg.id} data-line={seg.id} data-now={live || undefined} className="dub-line">
            <SampleKey
              voice={speaker ?? "Speaker 1"}
              label={`Play from line ${index + 1}, ${formatTime(seg.startSec)}`}
              title="Play from this line"
              playing={false}
              size={44}
              onToggle={() => onPlay(seg.startSec)}
            />
            <div className="min-w-0">
              <p className="dub-when fb-num">
                {speaker ? <b>{speaker}</b> : null}
                <span>
                  {formatTime(seg.startSec, true)} to {formatTime(seg.endSec, true)}
                </span>
              </p>
              <textarea
                rows={1}
                lang={languageCode}
                dir="auto"
                value={seg.translatedText}
                aria-label={`${language} translation, line ${index + 1}`}
                placeholder={`In ${language}`}
                onFocus={() => {
                  onFocusLine(seg.id);
                  setWriting(seg.id);
                }}
                onChange={(event) => onChange(seg.id, { translatedText: event.target.value })}
                className="fb-bare dub-write"
              />
              <textarea
                rows={1}
                dir="auto"
                value={seg.sourceText}
                aria-label={`Original text, line ${index + 1}`}
                placeholder="What was said"
                onChange={(event) => onChange(seg.id, { sourceText: event.target.value })}
                className="fb-bare dub-write is-first"
              />
              {open ? (
                <div role="group" aria-label={`How line ${index + 1} is said`} className="dub-cues">
                  {DUB_EXPRESSION_TAGS.map((cue) => (
                    <button
                      key={cue.tag}
                      type="button"
                      // The cursor stays in the line.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        onFocusLine(seg.id);
                        onCue(cue.tag);
                      }}
                      title={`Say this line ${cue.tag}. Cues never show in subtitles.`}
                      className="dub-cue"
                    >
                      {cue.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button type="button" aria-label={`Remove line ${index + 1}`} title="Remove this line" data-slot="line-remove" onClick={() => onRemove(seg.id)} className="dub-off">
              <X size={17} aria-hidden />
            </button>
          </li>
        );
      })}
    </ol>
  );
}
