"use client";

import { VoiceFace } from "@/components/tool/audio/SoundStage";
import { formatTime } from "@/components/tool/audio/format";
import type { SttResult } from "./model";

/** The transcript as a page to read: who said it, when, and the words. A time plays from that line. */
export function TranscriptView({
  result,
  speakers,
  text,
  spoken,
  onSeek,
}: {
  result: SttResult;
  /** Show who is talking. */
  speakers: boolean;
  /** Plain text to show instead, once it was edited by hand (or has no lines). */
  text: string | null;
  /** The line playing now. */
  spoken: number;
  onSeek: (seconds: number) => void;
}) {
  if (text !== null) {
    return (
      <div tabIndex={0} aria-label="Transcript" role="region" className={PAGE}>
        <p className="fb-num mx-auto max-w-[680px] whitespace-pre-wrap break-words text-[15px] leading-[1.7]">{text}</p>
      </div>
    );
  }
  return (
    <div tabIndex={0} aria-label="Transcript" role="region" className={PAGE}>
      <ol className="mx-auto max-w-[720px]">
        {result.utterances.map((line, index) => {
          const first = index === 0 || result.utterances[index - 1].speaker !== line.speaker;
          const name = `Speaker ${line.speaker + 1}`;
          return (
            <li key={index} className={`grid grid-cols-[52px_minmax(0,1fr)] gap-x-2 ${speakers && first && index > 0 ? "mt-4" : ""}`}>
              {speakers && first ? (
                <p className="col-start-2 mb-0.5 flex items-center gap-2 px-2 text-[13px] font-semibold">
                  <VoiceFace name={name} className="h-5 w-5 text-[10.5px]">
                    {line.speaker + 1}
                  </VoiceFace>
                  {name}
                </p>
              ) : null}
              <button
                type="button"
                onClick={() => onSeek(line.start)}
                title="Go to this moment"
                aria-label={`Go to ${formatTime(line.start)}`}
                className="fb-num col-start-1 h-8 rounded-md text-center text-[13px] text-faint transition-colors hover:bg-hover hover:text-ink max-lg:h-10"
              >
                {formatTime(line.start)}
              </button>
              <p
                className={`col-start-2 break-words rounded-md px-2 py-1 text-[15px] leading-[1.6] transition-colors duration-200 max-lg:py-2 ${
                  spoken === index ? "bg-active" : ""
                }`}
              >
                {line.transcript}
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const PAGE =
  "studio-main min-h-0 flex-1 px-3 py-5 outline-none focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--c-line-strong))] sm:px-6 sm:py-6 lg:overflow-y-auto";
